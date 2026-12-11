import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { assignTask, claimTask, createEvent, createTask, getEvent, listEvents, PlannerError, reviewTask, updateTask } from './planner.mjs'
import { getCalendar, setParticipation } from './calendar.mjs'
import { actorFor, signIn, signOut } from './auth.mjs'
import { analyzeNotes } from './notes.mjs'

const types = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] }
const staticFiles = new Map(Object.entries(types).map(([path, [file, type]]) => [
  path, [readFileSync(new URL('../public/' + file, import.meta.url)), type]
]))

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, {
    'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
  })
  response.end(type === 'application/json' ? JSON.stringify(body) : body)
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new PlannerError(415, 'Use application/json.')
  }
  let body = ''
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk
    if (body.length > 8192) {
      request.resume()
      throw new PlannerError(413, 'Request too large.')
    }
  }
  try {
    const value = JSON.parse(body)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch {
    throw new PlannerError(400, 'A valid JSON object is required.')
  }
}

createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, 'http://localhost')
    const { method } = request
    const file = staticFiles.get(pathname)
    if (method === 'GET' && file) return send(response, 200, ...file)
    if (method === 'POST' && request.headers.origin && request.headers.origin !== 'http://' + request.headers.host) {
      throw new PlannerError(403, 'Open the app directly to make changes.')
    }
    if (method === 'POST' && pathname === '/api/login') {
      return send(response, 200, signIn(request, response, await readJson(request)))
    }
    if (!pathname.startsWith('/api/')) return send(response, 404, { error: 'Route not found.' })
    const actor = actorFor(request)
    if (method === 'GET' && pathname === '/api/session') return send(response, 200, actor)
    if (method === 'POST' && pathname === '/api/logout') {
      await readJson(request)
      signOut(request, response)
      return send(response, 200, { signedOut: true })
    }
    if (method === 'POST' && pathname === '/api/notes/analyze') {
      return send(response, 200, analyzeNotes(actor, (await readJson(request)).text))
    }
    if (method === 'GET' && pathname === '/api/events') return send(response, 200, listEvents())
    if (method === 'POST' && pathname === '/api/events') {
      return send(response, 201, createEvent(actor, await readJson(request)))
    }
    // Calendar: month view data and "I am taking part"
    if (method === 'GET' && pathname === '/api/calendar') return send(response, 200, getCalendar(actor))
    const goingPath = pathname.match(/^\/api\/events\/([\w-]+)\/participation$/)
    if (goingPath && method === 'POST') {
      const { going } = await readJson(request)
      return send(response, 200, setParticipation(goingPath[1], actor, going === true))
    }
    const eventPath = pathname.match(/^\/api\/events\/([\w-]+)(\/tasks)?$/)
    if (eventPath && method === 'GET' && !eventPath[2]) return send(response, 200, getEvent(eventPath[1]))
    if (eventPath && method === 'POST' && eventPath[2]) {
      return send(response, 201, createTask(eventPath[1], actor, await readJson(request)))
    }
    const taskPath = pathname.match(/^\/api\/tasks\/([\w-]+)(?:\/(submission|claim|assign|review))?$/)
    if (taskPath && method === 'POST') {
      const [, id, step] = taskPath
      const payload = await readJson(request)
      if (step === 'claim') return send(response, 200, claimTask(id, actor))
      if (step === 'assign') return send(response, 200, assignTask(id, actor, payload))
      if (step === 'review') return send(response, 200, reviewTask(id, actor, payload))
      if (step === 'submission') payload.action = 'submitted'
      return send(response, 200, updateTask(id, actor, payload))
    }
    return send(response, 404, { error: 'Route not found.' })
  } catch (error) {
    if (error instanceof PlannerError) return send(response, error.status, { error: error.message })
    console.error(error)
    return send(response, 500, { error: 'Something went wrong.' })
  }
}).listen(Number(process.env.PORT || 3000), '127.0.0.1', function () {
  console.log('Club Event Planner at http://127.0.0.1:' + this.address().port)
})