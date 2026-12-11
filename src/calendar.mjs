import { db } from './store.mjs'
import { getEvent, listEvents } from './planner.mjs'

db.exec(`
  CREATE TABLE IF NOT EXISTS participation (
    event_id TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id),
    PRIMARY KEY (event_id, person_id)
  );
`)

const attendeesOf = db.prepare(`
  SELECT people.id, people.name FROM participation
  JOIN people ON people.id = participation.person_id
  WHERE participation.event_id = ? ORDER BY people.name
`)

export function getCalendar(actor) {
  const events = []
  const tasks = []
  for (const { id } of listEvents()) {
    const { event, tasks: list, status } = getEvent(id)
    const attendees = attendeesOf.all(id).map(person => ({ id: person.id, name: person.name }))
    events.push({
      id, title: event.title, day: event.day, goal: event.goal, status,
      attendees, going: attendees.some(person => person.id === actor.id)
    })
    for (const task of list) {
      tasks.push({ id: task.id, event_id: id, title: task.title, due: task.due, status: task.status })
    }
  }
  events.sort((a, b) => a.day.localeCompare(b.day))
  return { events, tasks }
}

export function setParticipation(eventId, actor, going) {
  getEvent(eventId) // throws a 404 PlannerError if the event doesn't exist
  if (going) {
    db.prepare('INSERT OR IGNORE INTO participation VALUES (?, ?)').run(eventId, actor.id)
  } else {
    db.prepare('DELETE FROM participation WHERE event_id = ? AND person_id = ?').run(eventId, actor.id)
  }
  return getCalendar(actor)
}