const byId = id => document.getElementById(id)
const editor = byId('editor')
const fields = byId('editor-fields')
const actions = byId('editor-actions')
const labels = { open: 'Open', blocked: 'Blocked', submitted: 'Awaiting review', approved: 'Approved' }
const dayFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const displayDay = day => dayFormat.format(new Date(day))
// Event status -> existing pill colours (no CSS changes needed)
const statusPill = { Ready: 'approved', Blocked: 'blocked', 'At risk': 'submitted' }
let actor
let eventId
let snapshot
let view = 'board'
let save
let calendar
let calendarStarted = false
let month = new Date().toLocaleDateString('en-CA').slice(0, 7)

function node(tag, text, className) {
  const item = document.createElement(tag)
  if (text !== undefined) item.textContent = text
  if (className) item.className = className
  return item
}

function button(text, handler, className) {
  const item = node('button', text, className)
  item.type = 'button'
  item.addEventListener('click', handler)
  return item
}

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  })
  const payload = await response.json()
  if (!response.ok) {
    const error = new Error(payload.error)
    error.status = response.status
    if (error.status === 401 && path !== 'login' && path !== 'session') showLogin()
    throw error
  }
  return payload
}

const canManage = () => ['Secretary', 'Event lead'].includes(actor?.role)

function showLogin() {
  actor = undefined
  eventId = undefined
  snapshot = undefined
  calendar = undefined
  calendarStarted = false
  if (editor.open) editor.close()
  byId('workspace').hidden = true
  byId('login').hidden = false
  byId('login-form').reset()
  byId('login-error').textContent = ''
}

async function openWorkspace(person) {
  actor = person
  byId('login').hidden = true
  byId('workspace').hidden = false
  byId('event-board').hidden = true
  byId('notice').textContent = ''
  byId('account-name').textContent = actor.name
  byId('account-role').textContent = actor.role
  byId('avatar').textContent = actor.name[0]
  byId('new-event').hidden = !canManage()
  byId('new-task').hidden = !canManage()
  importButton.hidden = !canManage()
  const events = await api('events')
  await selectEvent(events[0].id, events)
}

function renderNavigation(events) {
  byId('event-list').replaceChildren(...events.map(event => {
    const item = button(event.title, () => selectEvent(event.id, events).catch(report))
    if (event.id === eventId) item.setAttribute('aria-current', 'true')
    item.append(node('small', displayDay(event.day)))
    return item
  }))
}

async function selectEvent(id, events, data) {
  eventId = id
  renderNavigation(events)
  byId('notice').textContent = ''
  byId('task-search').value = ''
  byId('task-filter').value = ''
  byId('event-board').hidden = true
  showView('board')
  const next = data || await api('events/' + id)
  if (eventId !== id) return
  render(next)
  byId('event-board').hidden = false
}

function showView(next) {
  view = next
  for (const tab of byId('views').querySelectorAll('button')) {
    const active = tab.dataset.view === view
    tab.setAttribute('aria-pressed', String(active))
    byId(tab.dataset.view).hidden = !active
  }
  if (view === 'calendar') loadCalendar().catch(report)
}

function render(data) {
  snapshot = data
  const { event, tasks, people, activity, progress, status, reasons } = data
  byId('event-title').textContent = event.title
  byId('event-date').textContent = displayDay(event.day)
  byId('goal').textContent = event.goal
  byId('event-status').textContent = status
  byId('event-status').className = 'pill ' + (statusPill[status] || 'open')
  byId('progress').textContent = progress + '%'
  byId('progress-bar').value = progress
  byId('progress-bar').setAttribute('aria-label', 'Event readiness')
  // Why the event has this status (created on first use, so index.html needs no change)
  let why = byId('progress-notes')
  if (!why) {
    why = node('p')
    why.id = 'progress-notes'
    byId('progress-bar').before(why)
  }
  why.className = 'task-meta'
  why.textContent = (reasons || []).join(' · ')
  const counts = Object.fromEntries(Object.keys(labels).map(status => [status, tasks.filter(task => task.status === status).length]))
  byId('approved').textContent = counts.approved + ' / ' + tasks.length
  byId('review').textContent = counts.submitted
  byId('blocked').textContent = counts.blocked
  byId('people').replaceChildren(...people.map(person => {
    const item = node('li')
    item.append(node('strong', person.name + ' · ' + person.role), node('p', person.responsibility))
    return item
  }))
  byId('activity').replaceChildren(...activity.map(entry => {
    const item = node('li')
    item.append(node('strong', entry.name + ' · ' + entry.action + ' · ' + entry.title))
    if (entry.note) item.append(node('p', entry.note))
    // entry.day is the club's calendar day (computed on the server), not the UTC day
    const time = node('time', displayDay(entry.day || entry.created_at))
    time.dateTime = entry.created_at
    item.append(time)
    return item
  }))
  if (!activity.length) byId('activity').append(node('li', 'Event activity will appear here.'))
  renderTasks()
}

function renderTasks() {
  if (!snapshot) return
  const { tasks, people } = snapshot
  const filter = byId('task-filter').value
  const query = byId('task-search').value.trim().toLowerCase()
  const ownerNames = new Map(people.map(person => [person.id, person.name]))
  const matches = tasks.filter(task => {
    const statusMatch = !filter || (filter === 'mine' ? task.owner_id === actor.id : task.status === filter)
    return statusMatch && (task.title + ' ' + (ownerNames.get(task.owner_id) || '')).toLowerCase().includes(query)
  })
  byId('tasks').replaceChildren(...matches.map(task => {
    const row = node('tr')
    const title = node('td')
    title.append(node('strong', task.title))
    if (task.essential) title.append(node('small', 'Essential'))
    const owner = node('td', ownerNames.get(task.owner_id) || 'Unassigned')
    const due = node('td', displayDay(task.due))
    const status = node('td')
    status.append(node('span', labels[task.status], 'pill ' + task.status))
    const details = node('td')
    const open = button('Open', () => showTask(task), 'quiet')
    open.setAttribute('aria-label', 'Open task ' + task.title)
    details.append(open)
    row.append(title, owner, due, status, details)
    return row
  }))
  byId('empty').hidden = matches.length > 0
  byId('empty').textContent = tasks.length ? 'No tasks match these filters.' : 'This event has no tasks yet.'
}

function field(label, name, options = {}) {
  const { type = 'text', value = '', max, required = true } = options
  const wrapper = node('label', label)
  const input = node(type === 'textarea' ? 'textarea' : 'input')
  if (type !== 'textarea') input.type = type
  input.name = name
  input.value = value
  input.required = required
  if (max) input.maxLength = max
  wrapper.append(input)
  return wrapper
}

// Drop-down of club members, used when a lead assigns a task
function personField(task) {
  const wrapper = node('label', 'Assign to')
  const select = node('select')
  select.name = 'ownerId'
  select.required = true
  for (const person of snapshot.people) {
    const option = node('option', person.name + ' · ' + person.role)
    option.value = person.id
    option.selected = person.id === task.owner_id
    select.append(option)
  }
  wrapper.append(select)
  return wrapper
}

function setupEditor(title, contents, submitLabel, onSave) {
  byId('editor-title').textContent = title
  byId('editor-error').textContent = ''
  fields.replaceChildren(...contents)
  actions.replaceChildren(button(onSave ? 'Cancel' : 'Close', () => editor.close()))
  save = onSave
  if (onSave) {
    const submit = node('button', submitLabel, 'primary')
    submit.type = 'submit'
    actions.append(submit)
  }
  if (!editor.open) editor.showModal()
}

function showTask(task) {
  const person = snapshot.people.find(person => person.id === task.owner_id)
  const summary = [
    node('p', [labels[task.status], person?.name || 'Unassigned', 'Due ' + displayDay(task.due)].join(' · '), 'task-meta'),
    node('p', task.note || 'No update yet.', 'task-note')
  ]
  setupEditor(task.title, summary)
  if (task.status === 'approved') return
  const edit = (label, action, controls = [], ready = label) => {
    fields.append(button(label, () => setupEditor(task.title, [...summary, ...controls], ready, async values => {
      return api('tasks/' + task.id, { ...values, action })
    }), 'task-action'))
  }
  // One-click actions (no form): call the API, redraw the board, close the dialog
  const run = async (step, data) => {
    byId('editor-error').textContent = ''
    try {
      render(await api('tasks/' + task.id + '/' + step, data))
      editor.close()
    } catch (error) { byId('editor-error').textContent = error.message }
  }
  // Actions that need a form (assign, send back): reuse the editor's save flow
  const form = (label, controls, ready, onSave) => {
    fields.append(button(label, () => setupEditor(task.title, [...summary, ...controls], ready, onSave), 'task-action'))
  }

  if (task.owner_id === actor.id && task.status !== 'submitted') {
    edit('Submit work', 'submitted', [field('Evidence link or note', 'note', { type: 'textarea', max: 1000 })], 'Submit for review')
    edit(task.status === 'blocked' ? 'Update blocker' : 'Mark blocked', 'blocked', [
      field('What is blocking this task?', 'note', { type: 'textarea', max: 1000, value: task.status === 'blocked' ? task.note : '' })
    ], 'Save blocker')
  }
  // Anyone can volunteer for a task nobody owns
  if (!task.owner_id) {
    fields.append(button('Claim this task', () => run('claim', {}), 'task-action'))
  }
  // Leads and secretaries assign or reassign
  if (canManage()) {
    form(task.owner_id ? 'Reassign' : 'Assign owner', [personField(task)], 'Assign',
      values => api('tasks/' + task.id + '/assign', values))
  }
  // Sign-off: leads review work submitted by someone else
  if (canManage() && task.status === 'submitted' && task.owner_id !== actor.id) {
    fields.append(button('Approve', () => run('review', { decision: 'approved' }), 'task-action'))
    form('Send back', [field('Why is it being sent back?', 'note', { type: 'textarea', max: 1000 })], 'Send back',
      values => api('tasks/' + task.id + '/review', { decision: 'returned', note: values.note }))
  }
}

// "Ask AI": a rule-based briefing built from this event's real task data.
// It is deterministic (no API key, no network), so it works offline at a demo.
function briefing() {
  const { event, tasks, people, status, reasons } = snapshot
  const names = new Map(people.map(person => [person.id, person.name]))
  const today = new Date().toLocaleDateString('en-CA')
  const owner = task => names.get(task.owner_id) || 'unassigned'
  const lines = []
  if (canManage()) {
    lines.push(event.title + ' is ' + status + (reasons?.length ? ' (' + reasons.join(', ') + ').' : '.'))
    const take = (list, make) => list.forEach(task => lines.push(make(task)))
    take(tasks.filter(task => task.status === 'blocked'),
      task => '1. Unblock "' + task.title + '" (' + owner(task) + '): ' + task.note)
    take(tasks.filter(task => task.status === 'submitted' && task.owner_id && task.owner_id !== actor.id),
      task => '2. Review "' + task.title + '" from ' + owner(task) + '.')
    take(tasks.filter(task => task.status === 'submitted' && task.owner_id === actor.id),
      task => '2. "' + task.title + '" is yours, so ask another lead to review it.')
    take(tasks.filter(task => !task.owner_id && task.status !== 'approved'),
      task => '3. Find an owner for "' + task.title + '"' +
        (task.status === 'submitted' ? ' (submitted with no owner, so assign one before reviewing)' : '') +
        (task.essential ? ' (essential).' : '.'))
    take(tasks.filter(task => task.due < today && !['approved', 'submitted'].includes(task.status)),
      task => '4. Overdue: "' + task.title + '" was due ' + displayDay(task.due) + ' (' + owner(task) + ').')
    if (lines.length === 1) lines.push('Nothing needs attention right now.')
  } else {
    const mine = tasks.filter(task => task.owner_id === actor.id && task.status !== 'approved')
      .sort((a, b) => a.due.localeCompare(b.due))
    const next = mine[0]
    if (!next) return 'You have no open tasks in ' + event.title + '. Open the board and claim an unassigned one.'
    lines.push('Your next task: "' + next.title + '", due ' + displayDay(next.due) + '.')
    if (next.status === 'blocked') {
      lines.push('It is marked blocked: ' + next.note, 'Ask a lead for help, then update the blocker once it clears.')
    } else if (next.status === 'submitted') {
      lines.push('It is already submitted and waiting for a lead to review it.')
    } else {
      lines.push('1. Decide what "done" looks like and what evidence proves it.',
        '2. Do the work.',
        '3. Open the task and choose Submit work with a link or note.',
        '4. If something stops you, choose Mark blocked and say what you need.')
    }
  }
  return lines.join('\n')
}

function report(error) {
  byId('notice').textContent = error.message
}

byId('login-form').addEventListener('submit', async event => {
  event.preventDefault()
  const submit = event.currentTarget.querySelector('button')
  const details = Object.fromEntries(new FormData(event.currentTarget))
  byId('login-error').textContent = ''
  submit.disabled = true
  try { await openWorkspace(await api('login', details)) }
  catch (error) { byId('login-error').textContent = error.message; report(error) }
  finally { submit.disabled = false }
})
byId('demo-accounts').addEventListener('click', event => {
  const id = event.target.dataset.account
  if (!id) return
  const form = byId('login-form')
  form.elements.email.value = id + '@club.test'
  form.elements.password.value = 'clubdesk-demo'
  form.requestSubmit()
})
byId('sign-out').addEventListener('click', async () => {
  try { await api('logout', {}); showLogin() } catch (error) { report(error) }
})
byId('views').addEventListener('click', event => {
  if (event.target.dataset.view) showView(event.target.dataset.view)
})
byId('task-search').addEventListener('input', renderTasks)
byId('task-filter').addEventListener('change', renderTasks)
byId('close-editor').addEventListener('click', () => editor.close())
const assistant = byId('assistant')
byId('ask-ai').addEventListener('click', () => {
  const manager = canManage()
  byId('assistant-context').textContent = snapshot.event.title + (manager ? ' · Event planning' : ' · My tasks')
  byId('assistant-question').value = manager
    ? 'What should we do first to get this event ready?'
    : 'Break down my next task into simple steps.'
  byId('assistant-status').textContent = ''
  assistant.showModal()
})
byId('close-assistant').addEventListener('click', () => assistant.close())
byId('assistant-form').addEventListener('submit', event => {
  event.preventDefault()
  const out = byId('assistant-status')
  out.style.whiteSpace = 'pre-line'
  out.style.color = 'inherit'
  out.textContent = 'Suggested next steps, generated from this event\u2019s live task data:\n\n' + briefing()
})
// Meeting notes -> reviewable drafts. The server finds what is new, what is already on
// the board (and where the notes disagree with it), and what is not a task at all.
function ownerSelect(name, selected) {
  const wrapper = node('label', 'Owner')
  const select = node('select')
  select.name = name
  select.append(Object.assign(node('option', 'Unassigned'), { value: '' }))
  for (const person of snapshot.people) {
    select.append(Object.assign(node('option', person.name + ' · ' + person.role), { value: person.id, selected: person.id === selected }))
  }
  wrapper.append(select)
  return wrapper
}

function draftBlock(item, index) {
  const box = node('div')
  const pick = node('input')
  pick.type = 'checkbox'
  pick.name = 'pick-' + index
  pick.checked = Boolean(item.due) && item.confidence !== 'low'
  const head = node('label', ' Add to ' + item.eventTitle)
  head.prepend(pick)
  box.append(head, field('Title', 'title-' + index, { value: item.title, max: 120 }), ownerSelect('owner-' + index, item.ownerId),
    field('Due date (the notes do not always give one)', 'due-' + index, { type: 'date', value: item.due || '', required: false }),
    field('Essential for event day', 'essential-' + index, { type: 'checkbox', required: false }),
    node('p', 'From the notes: "' + item.source + '"', 'task-meta'))
  for (const line of item.notes) box.append(node('p', line, 'task-meta'))
  box.append(node('hr'))
  return box
}

function showDrafts(items) {
  const fresh = items.filter(item => item.kind === 'new')
  const known = items.filter(item => item.kind === 'existing')
  const skipped = items.filter(item => item.kind === 'skipped')
  const parts = [node('p', fresh.length + ' new, ' + known.length + ' already on the board, ' + skipped.length + ' not tasks. Nothing is created until you confirm.', 'task-meta')]
  if (fresh.length) parts.push(node('strong', 'New tasks'), ...fresh.map(draftBlock))
  if (known.length) {
    parts.push(node('strong', 'Already on the board'))
    for (const item of known) {
      const line = item.eventTitle + ' · ' + item.match.title + ' (' + (item.match.ownerName || 'no owner') + ', ' + labels[item.match.status] + ')'
      parts.push(node('p', (item.conflict ? 'Needs a look: ' : 'Consistent: ') + line, 'task-meta'),
        ...item.notes.map(note => node('p', note, 'task-meta')))
    }
  }
  if (skipped.length) {
    const details = node('details')
    details.append(node('summary', 'Not tasks (' + skipped.length + ')'),
      ...skipped.map(item => node('p', '"' + item.source + '" ' + item.reason, 'task-meta')))
    parts.push(details)
  }
  setupEditor('Review drafts from notes', parts, fresh.length ? 'Add ticked tasks' : undefined, fresh.length ? async values => {
    let data
    for (const [index, item] of fresh.entries()) {
      if (!('pick-' + index in values)) continue
      if (!values['due-' + index]) throw new Error('Choose a due date for "' + values['title-' + index] + '".')
      data = await api('events/' + item.eventId + '/tasks', {
        title: values['title-' + index], due: values['due-' + index],
        essential: 'essential-' + index in values, ownerId: values['owner-' + index] || undefined
      })
    }
    if (!data) throw new Error('Tick at least one draft, or close this window.')
    return data
  } : undefined)
}

function importNotes() {
  setupEditor('Import meeting notes', [
    node('p', 'Paste raw notes. Use a ## heading per event, named like the event.', 'task-meta'),
    field('Meeting notes', 'text', { type: 'textarea', max: 6000 })
  ])
  const find = button('Find tasks', async () => {
    find.disabled = true
    byId('editor-error').textContent = ''
    try { showDrafts((await api('notes/analyze', { text: fields.querySelector('textarea').value })).items) }
    catch (error) { byId('editor-error').textContent = error.message; find.disabled = false }
  }, 'primary')
  actions.append(find)
}

const importButton = button('Import notes', importNotes)
importButton.className = byId('ask-ai').className
byId('new-task').before(importButton)

// ---- Calendar: every event and task deadline in one month view, with "I am taking part" ----
const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })

async function goToEvent(id) {
  await selectEvent(id, await api('events'))
}

async function loadCalendar() {
  calendar = await api('calendar')
  if (!calendarStarted) {
    // open on the month of the next upcoming event
    const today = new Date().toLocaleDateString('en-CA')
    const next = calendar.events.find(event => event.day >= today)
    if (next) month = next.day.slice(0, 7)
    calendarStarted = true
  }
  renderCalendar()
}

function shiftMonth(delta) {
  const [year, number] = month.split('-').map(Number)
  month = new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7)
  renderCalendar()
}

function renderCalendar() {
  if (!calendar) return
  const [year, number] = month.split('-').map(Number)
  byId('calendar-heading').textContent = 'Calendar · ' + monthFormat.format(new Date(Date.UTC(year, number - 1, 1)))
  const cells = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(name => node('strong', name))
  const offset = (new Date(Date.UTC(year, number - 1, 1)).getUTCDay() + 6) % 7
  for (let blank = 0; blank < offset; blank++) cells.push(node('div'))
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate()
  for (let day = 1; day <= days; day++) {
    const iso = month + '-' + String(day).padStart(2, '0')
    const cell = node('div', undefined, 'day')
    cell.append(node('small', String(day)))
    for (const event of calendar.events.filter(event => event.day === iso)) {
      cell.append(button((event.going ? '✓ ' : '') + event.title, () => showEventDay(event), 'cal-event'))
    }
    const due = calendar.tasks.filter(task => task.due === iso && task.status !== 'approved')
    for (const task of due.slice(0, 3)) {
      cell.append(button(task.title, () => goToEvent(task.event_id).catch(report), 'cal-task'))
    }
    if (due.length > 3) cell.append(node('small', '+' + (due.length - 3) + ' more due'))
    cells.push(cell)
  }
  byId('calendar-grid').replaceChildren(...cells)
  const mine = calendar.events.filter(event => event.going)
  byId('calendar-mine').replaceChildren(...(mine.length
    ? mine.map(event => {
        const item = node('li')
        item.append(node('strong', event.title), node('p', displayDay(event.day) + ' · ' + event.status))
        return item
      })
    : [node('li', 'You have not marked any events yet. Open an event on the calendar and choose "I am taking part".')]))
}

function showEventDay(event) {
  setupEditor(event.title, [
    node('p', [displayDay(event.day), event.status].join(' · '), 'task-meta'),
    node('p', event.goal),
    node('p', event.attendees.length
      ? 'Taking part: ' + event.attendees.map(person => person.name).join(', ')
      : 'Nobody has marked that they are taking part yet.', 'task-meta')
  ])
  fields.append(
    button(event.going ? 'I am not taking part' : 'I am taking part', async () => {
      try {
        calendar = await api('events/' + event.id + '/participation', { going: !event.going })
        renderCalendar()
        editor.close()
      } catch (error) { byId('editor-error').textContent = error.message }
    }, 'primary'),
    button('Open event board', () => { editor.close(); goToEvent(event.id).catch(report) })
  )
}

// Download events as an .ics file (opens in Google Calendar, Apple Calendar, Outlook).
function icsFor(list) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const text = value => value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
  const compact = iso => iso.replaceAll('-', '')
  const after = iso => {
    const date = new Date(iso + 'T00:00:00Z')
    date.setUTCDate(date.getUTCDate() + 1)
    return date.toISOString().slice(0, 10)
  }
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Club Desk//EN', 'CALSCALE:GREGORIAN',
    ...list.flatMap(event => ['BEGIN:VEVENT', 'UID:' + event.id + '@clubdesk', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + compact(event.day), 'DTEND;VALUE=DATE:' + compact(after(event.day)),
      'SUMMARY:' + text(event.title), 'DESCRIPTION:' + text(event.goal), 'END:VEVENT']),
    'END:VCALENDAR'].join('\r\n') + '\r\n'
}

function downloadIcs(list, name) {
  if (!list.length) return report(new Error('No events to export yet. Mark an event as "I am taking part" first.'))
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([icsFor(list)], { type: 'text/calendar' }))
  link.download = name + '.ics'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// Uses the Calendar tab and panel already in index.html (builds them only if they are missing).
function addCalendarView() {
  let pane = byId('calendar')
  if (!pane) {
    const anchor = byId('board')
    if (!anchor) return
    pane = node('section', undefined, 'panel')
    pane.id = 'calendar'
    pane.hidden = true
    const top = node('div', undefined, 'panel-top')
    const title = node('h2', 'Calendar')
    title.id = 'calendar-heading'
    const filters = node('div', undefined, 'filters')
    const previous = button('Previous', () => {})
    previous.id = 'prev-month'
    const next = button('Next', () => {})
    next.id = 'next-month'
    filters.append(previous, next)
    top.append(title, filters)
    const grid = node('div', undefined, 'calendar-grid')
    grid.id = 'calendar-grid'
    pane.append(top, grid)
    anchor.after(pane)
    const tab = node('button', 'Calendar')
    tab.type = 'button'
    tab.dataset.view = 'calendar'
    tab.setAttribute('aria-pressed', 'false')
    byId('views').append(tab)
  }
  byId('prev-month').addEventListener('click', () => shiftMonth(-1))
  byId('next-month').addEventListener('click', () => shiftMonth(1))
  byId('prev-month').parentElement.append(
    button('My events (.ics)', () => downloadIcs(calendar?.events.filter(event => event.going) || [], 'my-events')),
    button('All events (.ics)', () => downloadIcs(calendar?.events || [], 'club-events')))
  const hint = node('p', 'Dark blocks are events, yellow blocks are task deadlines. A tick marks events you are taking part in.', 'task-meta')
  hint.style.padding = '0 1rem'
  const heading = node('h2', 'Events I am taking part in')
  heading.style.cssText = 'padding: 1rem 1rem .4rem; font-size: 1.08rem'
  const mine = node('ul', undefined, 'records')
  mine.id = 'calendar-mine'
  byId('calendar-grid').before(hint)
  byId('calendar-grid').after(heading, mine)
}
addCalendarView()

byId('new-event').addEventListener('click', () => setupEditor('New event', [
  field('Event name', 'title', { max: 90 }), field('Event date', 'day', { type: 'date' }),
  field('Event goal', 'goal', { type: 'textarea', max: 280 })
], 'Create event', values => api('events', values)))
byId('new-task').addEventListener('click', () => {
  const id = eventId
  setupEditor('Add task', [
    field('Task name', 'title', { max: 120 }), field('Due date', 'due', { type: 'date', value: snapshot.event.day }),
    field('Essential for event day', 'essential', { type: 'checkbox', required: false })
  ], 'Create task', values => api('events/' + id + '/tasks', { ...values, essential: Boolean(values.essential) }))
})
byId('editor-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!save) return
  const submit = actions.querySelector('[type=submit]')
  byId('editor-error').textContent = ''
  submit.disabled = true
  byId('close-editor').disabled = true
  actions.firstElementChild.disabled = true
  try {
    const data = await save(Object.fromEntries(new FormData(event.currentTarget)))
    if (data.event.id === eventId) render(data)
    else await selectEvent(data.event.id, await api('events'), data)
    editor.close()
  } catch (error) { byId('editor-error').textContent = error.message }
  finally {
    submit.disabled = false
    byId('close-editor').disabled = false
    actions.firstElementChild.disabled = false
  }
})
editor.addEventListener('cancel', event => {
  if (byId('close-editor').disabled) event.preventDefault()
})

try { await openWorkspace(await api('session')) }
catch (error) {
  if (error.status === 401) showLogin()
  else if (actor) report(error)
  else { showLogin(); byId('login-error').textContent = error.message }
}