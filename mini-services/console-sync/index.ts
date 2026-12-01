/**
 * console-sync — Socket.io console-state synchronization mini-service
 * for the Universal Digital Audio Console.
 *
 * Purpose:
 *   • keep the shared console state synchronized between every connected
 *     browser console (multiple tabs == multiple synchronized consoles)
 *   • relay engine logs
 *   • track console presence
 *
 * Transport setup follows the Caddy-compatible pattern of
 * `examples/websocket/server.ts`: socket.io path '/', CORS '*', fixed port.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { Server } from 'socket.io'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PORT = Number(process.env.CONSOLE_SYNC_PORT) || 3030
const HOST = process.env.CONSOLE_SYNC_HOST || '127.0.0.1'
const ENGINE_LOG_CAPACITY = 200
const DEFAULT_WORKSPACE = 'default'
const MAX_REVISION_JUMP = 10_000

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Envelope exchanged whenever the shared console state changes. */
interface ConsoleStateEnvelope {
  /** monotonic revision */
  revision: number
  /** sender's client id */
  clientId: string
  /** optional workspace name that produced the change */
  origin?: string
  /** the full console state object */
  state: unknown
}

/** Payload of `state:current` when no state has ever been stored. */
type EmptyStateEnvelope = { revision: 0; state: null }

/** Presence entry kept per connected socket. */
interface PresenceEntry {
  id: string
  workspace: string
  connectedAt: number
}

/** One item of the `presence:update` list. */
interface PresenceInfo {
  socketId: string
  workspace: string
  connectedAt: number
}

interface EngineLogEntry {
  level: 'info' | 'warn' | 'error'
  source: string
  message: string
  ts: number
}

type HttpRequestHandler = (req: IncomingMessage, res: ServerResponse) => void

// ---------------------------------------------------------------------------
// Graceful logging
// ---------------------------------------------------------------------------

const log = (...parts: unknown[]): void => {
  console.log(`[console-sync ${new Date().toISOString()}]`, ...parts)
}

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------

/** Only the latest envelope is ever kept. */
let latestEnvelope: ConsoleStateEnvelope | null = null

/** socketId -> presence entry */
const presence = new Map<string, PresenceEntry>()

/** Fixed-capacity ring buffer for relayed engine logs. */
class RingBuffer<T> {
  private readonly slots: Array<T | undefined>
  private head = 0
  private count = 0

  constructor(private readonly capacity: number) {
    this.slots = new Array<T | undefined>(capacity)
  }

  push(item: T): void {
    this.slots[this.head] = item
    this.head = (this.head + 1) % this.capacity
    this.count = Math.min(this.count + 1, this.capacity)
  }

  toArray(): T[] {
    const out: T[] = []
    const start = (this.head - this.count + this.capacity) % this.capacity
    for (let i = 0; i < this.count; i++) {
      out.push(this.slots[(start + i) % this.capacity] as T)
    }
    return out
  }

  get length(): number {
    return this.count
  }
}

const engineLogBuffer = new RingBuffer<EngineLogEntry>(ENGINE_LOG_CAPACITY)

// ---------------------------------------------------------------------------
// Type guards (no `any` anywhere)
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isConsoleStateEnvelope = (value: unknown): value is ConsoleStateEnvelope =>
  isRecord(value) &&
  typeof value.revision === 'number' &&
  Number.isSafeInteger(value.revision) &&
  value.revision > 0 &&
  typeof value.clientId === 'string' &&
  value.clientId.length > 0 &&
  value.clientId.length <= 64 &&
  (value.origin === undefined || (typeof value.origin === 'string' && value.origin.length <= 64)) &&
  typeof value.state === 'object' &&
  value.state !== null &&
  !Array.isArray(value.state)

const isWorkspaceFocusPayload = (value: unknown): value is { workspace: string } =>
  isRecord(value) && typeof value.workspace === 'string' && value.workspace.length > 0 && value.workspace.length <= 64

const ENGINE_LOG_LEVELS: ReadonlySet<string> = new Set<string>(['info', 'warn', 'error'])

const isEngineLogEntry = (value: unknown): value is EngineLogEntry =>
  isRecord(value) &&
  typeof value.level === 'string' &&
  ENGINE_LOG_LEVELS.has(value.level) &&
  typeof value.source === 'string' &&
  value.source.length <= 64 &&
  typeof value.message === 'string' &&
  value.message.length <= 512 &&
  typeof value.ts === 'number' &&
  Number.isFinite(value.ts)

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const storedRevision = (): number => (latestEnvelope !== null ? latestEnvelope.revision : 0)

const currentEnvelope = (): ConsoleStateEnvelope | EmptyStateEnvelope =>
  latestEnvelope !== null ? latestEnvelope : { revision: 0, state: null }

const presenceList = (): PresenceInfo[] =>
  Array.from(presence.entries(), ([socketId, entry]) => ({
    socketId,
    workspace: entry.workspace,
    connectedAt: entry.connectedAt,
  }))

// ---------------------------------------------------------------------------
// HTTP server + socket.io server (Caddy-compatible: path '/', cors *)
// ---------------------------------------------------------------------------

const httpServer = createServer()

const isAllowedOrigin = (origin: string | undefined): boolean => {
  if (!origin) return true // native/CLI clients (e.g. smoke tests)
  const extra = process.env.CONSOLE_SYNC_ALLOWED_ORIGIN
  if (extra && origin === extra) return true
  try {
    const u = new URL(origin)
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]'
  } catch {
    return false
  }
}

const io = new Server(httpServer, {
  // DO NOT change the path, it is used by Caddy to forward the request to the correct port
  path: '/',
  maxHttpBufferSize: 512_000,
  cors: {
    origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
    methods: ['GET', 'POST'],
  },
  pingTimeout: 60000,
  pingInterval: 25000,
})

// Health route.
//
// engine.io (socket.io's transport layer) registers its own `request`
// listener and claims every URL that starts with its path — with path '/'
// that is every URL, and it removes/caches any listener registered before
// it. Re-ordering the listeners keeps socket.io fully in charge of the
// socket traffic while letting this httpServer request handler answer
// `GET /health` first; anything else falls through to socket.io untouched.
const socketIoRequestListeners = httpServer.listeners('request') as HttpRequestHandler[]

httpServer.removeAllListeners('request')

httpServer.on('request', (req: IncomingMessage, res: ServerResponse): void => {
  const url = (req.url ?? '/').split('?')[0] ?? '/'
  if (req.method === 'GET' && (url === '/health' || url === '/health/')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(
      JSON.stringify({
        ok: true,
        clients: presence.size,
        revision: storedRevision(),
      }),
    )
    return
  }
  // default: socket.io handles it
  for (const listener of socketIoRequestListeners) {
    listener.call(httpServer, req, res)
  }
})

// ---------------------------------------------------------------------------
// Socket.io events
// ---------------------------------------------------------------------------

io.on('connection', (socket) => {
  log(`console connected ${socket.id}`)

  presence.set(socket.id, {
    id: socket.id,
    workspace: DEFAULT_WORKSPACE,
    connectedAt: Date.now(),
  })

  // tell everyone — including the newcomer — who is connected
  io.emit('presence:update', presenceList())

  // seed the newcomer with the latest shared state
  socket.emit('state:current', currentEnvelope())

  socket.on('state:update', (payload: unknown) => {
    if (!isConsoleStateEnvelope(payload)) {
      log(`state:update from ${socket.id} rejected — malformed payload`)
      return
    }
    if (payload.revision <= storedRevision()) {
      log(
        `state:update r${payload.revision} from ${payload.clientId} is stale ` +
          `(stored revision ${storedRevision()}) — ignored`,
      )
      return
    }
    if (payload.revision > storedRevision() + MAX_REVISION_JUMP) {
      log(
        `state:update r${payload.revision} from ${payload.clientId} rejected — ` +
          `revision jump exceeds cap (${MAX_REVISION_JUMP})`,
      )
      return
    }
    // keep only the latest envelope
    latestEnvelope = payload
    // everyone except the sender — the sender is the source of truth for its own edit
    socket.broadcast.emit('state:remote', payload)
    log(
      `state:update r${payload.revision} from ${payload.clientId}` +
        `${payload.origin !== undefined ? ` (workspace '${payload.origin}')` : ''} ` +
        `→ broadcast to ${Math.max(presence.size - 1, 0)} peer console(s)`,
    )
  })

  socket.on('state:request', () => {
    socket.emit('state:current', currentEnvelope())
  })

  socket.on('workspace:focus', (payload: unknown) => {
    if (!isWorkspaceFocusPayload(payload)) {
      log(`workspace:focus from ${socket.id} rejected — malformed payload`)
      return
    }
    const entry = presence.get(socket.id)
    if (entry === undefined) return
    entry.workspace = payload.workspace
    io.emit('presence:update', presenceList())
    log(`console ${socket.id} focused workspace '${payload.workspace}'`)
  })

  socket.on('engine:log', (payload: unknown) => {
    if (!isEngineLogEntry(payload)) {
      log(`engine:log from ${socket.id} rejected — malformed payload`)
      return
    }
    engineLogBuffer.push(payload)
    io.emit('engine:log', payload) // everyone, including the sender
  })

  // supplementary: snapshot of the in-memory log ring buffer
  socket.on('engine:logs:request', () => {
    socket.emit('engine:logs', { logs: engineLogBuffer.toArray() })
  })

  socket.on('activity:ping', () => {
    socket.emit('activity:pong', { t: Date.now() })
  })

  socket.on('disconnect', (reason) => {
    presence.delete(socket.id)
    io.emit('presence:update', presenceList())
    log(
      `console disconnected ${socket.id} (reason: ${reason}) — ` +
        `${presence.size} console(s) still connected`,
    )
  })
})

// ---------------------------------------------------------------------------
// Bootstrap + graceful shutdown
// ---------------------------------------------------------------------------

httpServer.listen(PORT, HOST, () => {
  log(
    `listening on http://${HOST}:${PORT} — socket.io at path '/', ` +
      `health at http://${HOST}:${PORT}/health`,
  )
})

const shutdown = (signal: string): void => {
  log(`received ${signal} — shutting down`)
  io.close()
  httpServer.close(() => {
    log('server closed — bye')
    process.exit(0)
  })
  // hard fallback in case a lingering socket keeps the server open
  const killer = setTimeout(() => process.exit(0), 2000)
  killer.unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
