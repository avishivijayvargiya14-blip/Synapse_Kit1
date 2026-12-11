import { randomUUID } from 'node:crypto'
import { db, transaction } from './store.mjs'

export class PlannerError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export const manages = actor => ['Secretary', 'Event lead'].includes(actor.role)
const taskById = db.prepare('SELECT * FROM tasks WHERE id = ?')
const eventById = db.prepare('SELECT * FROM events WHERE id = ?')
const personById = db.prepare('SELECT * FROM people WHERE id = ?')

// FIX 3 (date boundary): the club's calendar day, not the UTC day.
// Set CLUB_TZ to change it; defaults to India time.
const CLUB_TZ = process.env.CLUB_TZ || 'Asia/Kolkata'
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: CLUB_TZ }) // YYYY-MM-DD
export const clubDay = iso => dayFormat.format(new Date(iso))

export function listEvents() {
  return db.prepare(`
    SELECT events.*, count(tasks.id) AS task_count FROM events
    LEFT JOIN tasks ON events.id = tasks.event_id GROUP BY events.id ORDER BY events.day, events.title
  `).all()
}

// FIX 1 (inflated percentage): only signed-off (approved) tasks count.
// Previously 'submitted' counted too, so unreviewed evidence looked like progress.
export function buildProgress(tasks) {
  const done = tasks.filter(task => task.status === 'approved').length
  return tasks.length ? Math.round(done / tasks.length * 100) : 0
}

// FIX 2 (false "Ready"): readiness now looks at blockers, essential tasks and sign-off,
// and explains itself with a list of reasons.
export function buildReadiness(tasks) {
  const progress = buildProgress(tasks)
  const blocked = tasks.filter(task => task.status === 'blocked')
  const blockedEssential = blocked.filter(task => task.essential)
  const awaiting = tasks.filter(task => task.status === 'submitted')
  const essentialNotDone = tasks.filter(task => task.essential && task.status !== 'approved')
  const unassigned = tasks.filter(task => !task.owner_id && task.status !== 'approved')
  const approved = tasks.filter(task => task.status === 'approved').length

  const reasons = [approved + ' of ' + tasks.length + ' tasks signed off']
  if (blocked.length) reasons.push(blocked.length + ' open blocker' + (blocked.length > 1 ? 's' : ''))
  if (awaiting.length) reasons.push(awaiting.length + ' awaiting review')
  if (unassigned.length) reasons.push(unassigned.length + ' unassigned')
  if (essentialNotDone.length) reasons.push(essentialNotDone.length + ' essential task' + (essentialNotDone.length > 1 ? 's' : '') + ' not signed off')

  let status = 'In planning'
  if (blockedEssential.length) status = 'Blocked'
  else if (blocked.length) status = 'At risk'
  else if (tasks.length && !essentialNotDone.length && progress >= 90) status = 'Ready'

  return { progress, status, reasons }
}

export function getEvent(id) {
  const event = eventById.get(id)
  if (!event) throw new PlannerError(404, 'Event not found.')
  const people = db.prepare('SELECT * FROM people ORDER BY name').all()
  const tasks = db.prepare('SELECT * FROM tasks WHERE event_id = ? ORDER BY due, title').all(id)
  const activity = db.prepare(`
    SELECT activity.*, people.name, tasks.title FROM activity
    JOIN people ON people.id = activity.member_id JOIN tasks ON tasks.id = activity.task_id
    WHERE tasks.event_id = ? ORDER BY activity.id DESC
  `).all(id).map(entry => ({ ...entry, day: clubDay(entry.created_at) })) // group by `day` in the UI
  const { progress, status, reasons } = buildReadiness(tasks)
  return { event, people, tasks, activity, progress, status, reasons }
}

function requireManager(actor) {
  if (!manages(actor)) throw new PlannerError(403, 'This action requires a secretary or event lead.')
}

function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new PlannerError(400, label + ' must be 1–' + max + ' characters.')
  }
  return value.trim()
}

function dayValue(day) {
  const date = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day)
  if (!date || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== day) {
    throw new PlannerError(400, 'Enter a valid date.')
  }
  return day
}

function log(taskId, actor, action, note) {
  db.prepare('INSERT INTO activity (task_id, member_id, action, note, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(taskId, actor.id, action, note, new Date().toISOString())
}

export function createEvent(actor, { title, goal, day } = {}) {
  requireManager(actor)
  const id = randomUUID()
  db.prepare('INSERT INTO events VALUES (?, ?, ?, ?)').run(
    id, requiredText(title, 'Event name', 90), requiredText(goal, 'Event goal', 280), dayValue(day)
  )
  return getEvent(id)
}

export function createTask(eventId, actor, { title, due, essential, ownerId } = {}) {
  requireManager(actor)
  if (!eventById.get(eventId)) throw new PlannerError(404, 'Event not found.')
  if (typeof essential !== 'boolean') throw new PlannerError(400, 'Specify whether the task is essential.')
  // Optional owner (used when a lead accepts a draft from the meeting notes).
  const owner = ownerId ? personById.get(ownerId) : null
  if (ownerId && !owner) throw new PlannerError(400, 'Choose a valid person.')
  const id = randomUUID()
  return transaction(() => {
    db.prepare("INSERT INTO tasks (id, event_id, title, owner_id, due, status, essential, note) VALUES (?, ?, ?, ?, ?, 'open', ?, '')").run(
      id, eventId, requiredText(title, 'Task name', 120), owner ? owner.id : null, dayValue(due), Number(essential)
    )
    log(id, actor, 'created', owner ? 'for ' + owner.name : '')
    return getEvent(eventId)
  })
}

export function updateTask(id, actor, { action, note } = {}) {
  if (!['submitted', 'blocked'].includes(action)) {
    throw new PlannerError(400, 'Choose a valid task action.')
  }
  return transaction(() => {
    const task = taskById.get(id)
    if (!task) throw new PlannerError(404, 'Task not found.')
    if (task.owner_id !== actor.id) throw new PlannerError(403, 'Only the assigned owner can update this task.')
    if (task.status === 'approved') throw new PlannerError(409, 'This task is already approved.')
    if (task.status === 'submitted') throw new PlannerError(409, 'This task is already submitted.')
    const detail = requiredText(note, action === 'blocked' ? 'Blocker' : 'Evidence', 1000)
    db.prepare('UPDATE tasks SET status = ?, note = ? WHERE id = ?').run(action, detail, id)
    log(id, actor, action, detail)
    return getEvent(task.event_id)
  })
}

// NEW: any member can volunteer for an unassigned task.
export function claimTask(id, actor) {
  return transaction(() => {
    const task = taskById.get(id)
    if (!task) throw new PlannerError(404, 'Task not found.')
    if (task.owner_id) throw new PlannerError(409, 'This task already has an owner.')
    if (task.status === 'approved') throw new PlannerError(409, 'This task is already approved.')
    db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run(actor.id, id)
    log(id, actor, 'claimed', '')
    return getEvent(task.event_id)
  })
}

// NEW: secretaries and leads can assign or reassign an owner.
export function assignTask(id, actor, { ownerId } = {}) {
  requireManager(actor)
  return transaction(() => {
    const task = taskById.get(id)
    if (!task) throw new PlannerError(404, 'Task not found.')
    if (task.status === 'approved') throw new PlannerError(409, 'This task is already approved.')
    const person = personById.get(ownerId)
    if (!person) throw new PlannerError(400, 'Choose a valid person.')
    db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run(person.id, id)
    log(id, actor, 'assigned', person.name)
    return getEvent(task.event_id)
  })
}

// NEW: the sign-off screen's backend. Leads approve, or send back with a reason.
export function reviewTask(id, actor, { decision, note } = {}) {
  requireManager(actor)
  if (!['approved', 'returned'].includes(decision)) {
    throw new PlannerError(400, 'Choose approve or return.')
  }
  return transaction(() => {
    const task = taskById.get(id)
    if (!task) throw new PlannerError(404, 'Task not found.')
    if (task.status !== 'submitted') throw new PlannerError(409, 'Only submitted tasks can be reviewed.')
    if (!task.owner_id) throw new PlannerError(409, 'Assign an owner before reviewing this task.')
    if (task.owner_id === actor.id) throw new PlannerError(403, 'You cannot review your own task.')
    if (decision === 'approved') {
      db.prepare("UPDATE tasks SET status = 'approved' WHERE id = ?").run(id)
      log(id, actor, 'approved', '')
    } else {
      const reason = requiredText(note, 'Reason', 1000)
      db.prepare("UPDATE tasks SET status = 'open', note = ? WHERE id = ?").run(reason, id)
      log(id, actor, 'returned', reason)
    }
    return getEvent(task.event_id)
  })
}