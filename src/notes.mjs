import { db } from './store.mjs'
import { manages, PlannerError } from './planner.mjs'

// Turns raw meeting notes into reviewable drafts. Rule-based and deterministic:
// no API key, no network. It never invents an owner or a due date.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DATE_RE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i
const STOP = new Set(['the', 'and', 'for', 'that', 'with', 'from', 'this', 'each', 'some', 'someone', 'are', 'was', 'will', 'can', 'our', 'their'])
const IMPERATIVE = /^(ask|send|book|confirm|collect|prepare|check|draft|reserve|print|share|recruit|test|design|email|call|find|follow up)\b/i
const STATUS = /\b(is|are)\s+(?:\w+ly\s+)?(?:drafting|working|preparing|writing)\b|\bsent\b|\bagreed\b|\btentative|\bstill needs\b|\bsays\b/i

const cap = text => text.charAt(0).toUpperCase() + text.slice(1)
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const stem = word => word.replace(/(ation|ing|ed|es|s)$/, '')
const tokens = text => [...new Set((text.toLowerCase().match(/[a-z]+/g) || [])
  .filter(word => word.length > 2 && !STOP.has(word)).map(stem))]
const shortDate = iso => new Date(iso + 'T00:00:00Z')
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

function findDate(text, eventDay) {
  const found = text.match(DATE_RE)
  if (!found) return null
  const eventDate = new Date(eventDay + 'T00:00:00Z')
  const month = MONTHS.indexOf(found[1].toLowerCase())
  let date = new Date(Date.UTC(eventDate.getUTCFullYear(), month, Number(found[2])))
  if (date.getUTCDate() !== Number(found[2])) return null
  if (date > eventDate) date = new Date(Date.UTC(eventDate.getUTCFullYear() - 1, month, Number(found[2])))
  return date.toISOString().slice(0, 10)
}

const stripDate = text => text.replace(new RegExp('\\s*(?:by\\s+)?' + DATE_RE.source, 'i'), '').trim()

function similarity(a, b) {
  const left = tokens(a)
  const right = tokens(b)
  const shared = left.filter(word => right.includes(word)).length
  return shared < 2 ? 0 : shared / Math.min(left.length, right.length)
}

function bestMatch(text, tasks) {
  return tasks.map(task => ({ task, score: similarity(text, task.title) }))
    .filter(hit => hit.score >= 0.6).sort((a, b) => b.score - a.score)[0]
}

function personIn(text, people) {
  return people.map(person => ({ person, at: text.search(new RegExp('\\b' + escape(person.name) + '\\b', 'i')) }))
    .filter(hit => hit.at >= 0).sort((a, b) => a.at - b.at)[0]?.person
}

function sections(text) {
  const found = []
  let current
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.*)$/)
    if (heading) { current = { heading: heading[1].trim(), lines: [] }; found.push(current) }
    else if (current && line.trim() && !line.trim().startsWith('```')) current.lines.push(line.trim())
  }
  return found
}

const sentences = text => text.split(/(?<=[.!?]["”]?)\s+(?=["“A-Z])/).map(part => part.trim()).filter(Boolean)

// If the notes match a task already on the board, report that instead of a duplicate.
function checkBoard(item, eventTasks, people) {
  const hit = bestMatch(item.title, eventTasks)
  if (!hit) return item
  const { task } = hit
  const name = id => people.find(person => person.id === id)?.name
  const flags = []
  if (!task.owner_id && !item.ownerId) flags.push('The board task has no owner. Assign one.')
  else if (!task.owner_id) flags.push('The board task has no owner; the notes name ' + name(item.ownerId) + '.')
  else if (item.ownerId && item.ownerId !== task.owner_id) {
    flags.push('The notes name ' + name(item.ownerId) + '; the board has ' + name(task.owner_id) + '.')
  }
  if (item.due && item.due !== task.due) {
    flags.push('The notes say due ' + shortDate(item.due) + '; the board has ' + shortDate(task.due) + '.')
  }
  return {
    ...item, kind: 'existing', conflict: flags.length > 0, notes: [...item.notes, ...flags],
    match: { id: task.id, title: task.title, ownerName: name(task.owner_id) || null, due: task.due, status: task.status }
  }
}

function readSentence(sentence, { event, eventTasks, people, last }) {
  const [main, ...rest] = sentence.split(/,\s+but\s+/i)
  const notes = rest.length ? ['But: ' + rest.join(', but ').replace(/\.$/, '')] : []
  const person = personIn(main, people)
  const base = { kind: 'new', ownerId: person?.id || null, due: findDate(main, event.day), notes, confidence: 'medium' }
  const board = item => checkBoard(item, eventTasks, people)
  let found

  if (/no deadline/i.test(main)) {
    last?.notes.push('The notes say no deadline was agreed.')
    return null
  }
  if ((found = main.match(/^nobody (?:has )?(?:volunteered to )?own(?:s)? (?:the )?(.+?)\.?$/i))) {
    return board({ ...base, ownerId: null, title: cap(found[1]), notes: [...notes, 'The notes say nobody volunteered to own this.'] })
  }
  if (person && (found = main.match(/^(.+?)\s+belongs to\s+\w+\.?$/i))) {
    return board({ ...base, title: cap(found[1]), confidence: 'high', notes: [...notes, 'The notes assign this to ' + person.name + '.'] })
  }
  if (person && /\b(can|could|will)\b[^.]*\bif\b/i.test(main)) {
    return { kind: 'skipped', reason: 'Conditional offer, not a commitment (' + person.name + ' helps only if the condition is met). Add a task for the condition if you need one.' }
  }
  if (person && (found = main.match(/\b(will|can)\s+(.+?)\.?$/i))) {
    const firm = found[1].toLowerCase() === 'will'
    return board({
      ...base, title: cap(stripDate(found[2])), confidence: firm ? 'high' : 'medium',
      notes: [...notes, ...(firm ? [] : ['Offered ("can"), not a firm commitment.'])]
    })
  }
  if ((found = main.match(/\b(?:might|may|could)\s+need\s+(.+?)\.?$/i))) {
    return board({ ...base, ownerId: null, title: 'Decide on ' + found[1], confidence: 'low', notes: [...notes, 'Hedged ("might"), so not a firm requirement.'] })
  }
  if (STATUS.test(main)) {
    const hit = bestMatch(main, eventTasks)
    if (!hit) return { kind: 'skipped', reason: 'Status update or decision, not an action.' }
    return board({ ...base, ownerId: null, due: null, title: hit.task.title, notes: [...notes, 'Already on the board.'] })
  }
  if (IMPERATIVE.test(main)) {
    return board({ ...base, ownerId: null, title: cap(stripDate(main).replace(/\.$/, '')) })
  }
  return { kind: 'skipped', reason: 'No clear action found.' }
}

export function findItems(text, { events, tasks, people }) {
  const items = []
  for (const section of sections(text)) {
    const event = events.find(candidate => section.heading.toLowerCase().includes(candidate.title.toLowerCase()))
    if (!event) continue
    const eventTasks = tasks.filter(task => task.event_id === event.id)
    let last
    for (const sentence of sentences(section.lines.join(' '))) {
      const item = readSentence(sentence, { event, eventTasks, people, last })
      if (!item) continue
      items.push({ ...item, eventId: event.id, eventTitle: event.title, source: sentence })
      last = item.kind === 'new' ? items.at(-1) : undefined
    }
  }
  return items
}

export function analyzeNotes(actor, text) {
  if (!manages(actor)) throw new PlannerError(403, 'This action requires a secretary or event lead.')
  if (typeof text !== 'string' || !text.trim()) throw new PlannerError(400, 'Paste some meeting notes first.')
  return {
    items: findItems(text, {
      events: db.prepare('SELECT * FROM events').all(),
      tasks: db.prepare('SELECT * FROM tasks').all(),
      people: db.prepare('SELECT * FROM people').all()
    })
  }
}