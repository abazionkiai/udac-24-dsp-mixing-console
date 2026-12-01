/**
 * remote-hub — the SECURE phone ↔ PC control broker.
 * ---------------------------------------------------------------------------
 *
 * ROLE (see src/lib/remote/protocol.ts for the full model):
 *   · ONE host room per network — the PC console that owns the audio engine.
 *   · Phones pair with a 6-digit code the host displays, then send typed
 *     commands which this hub VALIDATES and RELAYS to the host only.
 *   · The hub never interprets audio state and never lets a phone push state.
 *
 * SECURITY LAYERS (all enforced here, re-enforced at the host):
 *   1. Pairing     — 6-digit crypto code, 10-min TTL, 5 failed attempts →
 *                    60 s source lockout. Codes rotate on host request.
 *   2. Sessions    — paired phones get a random token; reconnects resume
 *                    without the code (token invalid after host-lost).
 *   3. Whitelist   — only the 24 typed commands pass; 3 malformed → kick.
 *   4. Rate limit  — token bucket: 20 cmd/s sustained, 60 burst per phone.
 *   5. Policy      — host can flip every remote to READ-ONLY (commands
 *                    rejected here, before they ever reach the console).
 *   6. Membership  — max 8 remotes; host may kick any remote at any time;
 *                    host disconnect closes the room after a 6 s grace
 *                    (socket.io reconnect window) and deactivates all tokens.
 *   7. Size caps   — command ≤ 512 B · snapshot ≤ 256 KB · meters ≤ 64 ch.
 *
 * Transport follows the Caddy gateway pattern: socket.io path '/', fixed
 * port 3035, reached from pages as io("/?XTransformPort=3035").
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { Server, type Socket } from 'socket.io'

// ---------------------------------------------------------------------------
// Constants (mirror of src/lib/remote/protocol.ts REMOTE_LIMITS)
// ---------------------------------------------------------------------------

// HUB_PORT override: a second hub instance can run for isolated testing /
// parallel deployments (the default stays the documented 3035)
const PORT = Number(process.env.HUB_PORT ?? 3035)

const CMD_PER_SEC = 20          // sustained commands per remote
const CMD_BURST = 60            // burst bucket
const MAX_REMOTES = 8
const CODE_TTL_MS = 10 * 60_000 // pairing code lifetime
const MAX_FAILS = 5             // failed pair attempts before lockout
const LOCKOUT_MS = 60_000       // lockout duration
const HOST_GRACE_MS = 6_000     // host-lost grace (reconnect window)
const REMOTE_TOMBSTONE_MS = 30_000 // resume window — a phone survives reloads/WiFi blips
const MAX_CMD_BYTES = 512
const MAX_SNAPSHOT_BYTES = 256 * 1024
const MAX_METER_CH = 64
const METERS_MIN_INTERVAL_MS = 1000 / 14
const SNAPSHOT_MIN_INTERVAL_MS = 200

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface RemoteEntry {
  id: string
  socketId: string | null // null while tombstoned
  name: string
  token: string
  joinedAt: number
  /** token bucket */
  tokens: number
  lastRefill: number
  malformed: number
  tombstoneTimer?: ReturnType<typeof setTimeout> | null
}

interface Room {
  hostId: string
  hostSocketId: string
  hostName: string
  code: string
  codeExp: number
  readOnly: boolean
  remotes: Map<string, RemoteEntry>
  /** source key → failed pair attempts + lockout expiry */
  fails: Map<string, { count: number; lockedUntil: number }>
  createdAt: number
}

type RemoteCommandType =
  | 'ch.fader' | 'ch.pan' | 'ch.mute' | 'ch.solo' | 'ch.cue' | 'ch.main'
  | 'ch.gain' | 'ch.pad' | 'ch.phantom' | 'ch.class' | 'ch.hpf' | 'ch.drive'
  | 'ch.di' | 'ch.diType' | 'ch.diLift' | 'ch.diPad'
  | 'ch.send' | 'ch.sendOn'
  | 'bus.fader' | 'bus.mute'
  | 'engine.start' | 'engine.stop' | 'muteAll' | 'clearSolo'

const COMMAND_TYPES: ReadonlySet<string> = new Set<string>([
  'ch.fader', 'ch.pan', 'ch.mute', 'ch.solo', 'ch.cue', 'ch.main',
  'ch.gain', 'ch.pad', 'ch.phantom', 'ch.class', 'ch.hpf', 'ch.drive',
  'ch.di', 'ch.diType', 'ch.diLift', 'ch.diPad',
  'ch.send', 'ch.sendOn',
  'bus.fader', 'bus.mute',
  'engine.start', 'engine.stop', 'muteAll', 'clearSolo',
])

const log = (...parts: unknown[]): void => {
  console.log(`[remote-hub ${new Date().toISOString()}]`, ...parts)
}

// ---------------------------------------------------------------------------
// In-memory state — ONE room (the single hosting console)
// ---------------------------------------------------------------------------

let room: Room | null = null
let hostGraceTimer: ReturnType<typeof setTimeout> | null = null
let lastMeterAt = 0
let lastSnapshotAt = 0

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isBool = (v: unknown): v is boolean => typeof v === 'boolean'

const clampNum = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))

/** digit code, crypto-random via Bun's webcrypto */
const makeCode = (): string => {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return String(100000 + (buf[0] % 900000))
}

const makeId = (prefix: string): string => {
  const buf = new Uint32Array(2)
  crypto.getRandomValues(buf)
  return `${prefix}-${buf[0].toString(36)}${buf[1].toString(36)}`
}

/** constant-time-ish code comparison (no early exit on mismatch) */
const codeMatches = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

const sanitizeName = (raw: unknown): string => {
  const s = typeof raw === 'string' ? raw.replace(/[^\w \-.]/g, '').trim().slice(0, 24) : ''
  return s || 'REMOTE'
}

/** source identity for lockout accounting — only trust X-Real-IP from loopback proxy (Caddy). */
const sourceOf = (socket: Socket): string => {
  const peer = socket.handshake.address ?? 'unknown'
  const isLoopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'
  if (isLoopback) {
    const ip = socket.handshake.headers['x-real-ip']
    if (typeof ip === 'string' && ip.trim().length > 0) return ip.trim()
  }
  return peer
}

const refreshCode = (r: Room): { code: string; codeExp: number } => {
  r.code = makeCode()
  r.codeExp = Date.now() + CODE_TTL_MS
  return { code: r.code, codeExp: r.codeExp }
}

const remoteList = (r: Room) =>
  Array.from(r.remotes.values(), (e) => ({
    id: e.id,
    name: e.name,
    joinedAt: e.joinedAt,
    connected: e.socketId !== null,
  }))

/** token-bucket consume — true when the action is allowed */
const allowCommand = (e: RemoteEntry): boolean => {
  const now = Date.now()
  const elapsed = (now - e.lastRefill) / 1000
  e.tokens = Math.min(CMD_BURST, e.tokens + elapsed * CMD_PER_SEC)
  e.lastRefill = now
  if (e.tokens >= 1) {
    e.tokens -= 1
    return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Command validation (hub-side mirror of protocol.normalizeRemoteCommand —
// clamped + shaped; the host re-validates before applying)
// ---------------------------------------------------------------------------

const normalizeCommand = (raw: unknown): { ok: true; cmd: Record<string, unknown> } | { ok: false } => {
  if (!isRecord(raw)) return { ok: false }
  const type = raw.type
  if (typeof type !== 'string' || !COMMAND_TYPES.has(type)) return { ok: false }
  const cmd: Record<string, unknown> = { type: type as RemoteCommandType }

  switch (type) {
    case 'ch.fader':
      if (!isStr(raw.ch) || !isNum(raw.v)) return { ok: false }
      cmd.ch = raw.ch
      cmd.v = clampNum(raw.v, -60, 10)
      break
    case 'ch.pan':
      if (!isStr(raw.ch) || !isNum(raw.v)) return { ok: false }
      cmd.ch = raw.ch
      cmd.v = clampNum(raw.v, -1, 1)
      break
    case 'ch.mute':
    case 'ch.solo':
    case 'ch.main':
    case 'ch.pad':
    case 'ch.phantom':
    case 'ch.hpf':
    case 'ch.di':
    case 'ch.diLift':
      if (!isStr(raw.ch) || !isBool(raw.on)) return { ok: false }
      cmd.ch = raw.ch
      cmd.on = raw.on
      break
    case 'ch.cue':
      if (raw.ch !== null && !isStr(raw.ch)) return { ok: false }
      cmd.ch = raw.ch === null ? null : raw.ch
      break
    case 'ch.gain':
      if (!isStr(raw.ch) || !isNum(raw.db)) return { ok: false }
      cmd.ch = raw.ch
      cmd.db = clampNum(raw.db, -60, 0)
      break
    case 'ch.drive':
      if (!isStr(raw.ch) || !isNum(raw.db)) return { ok: false }
      cmd.ch = raw.ch
      cmd.db = clampNum(raw.db, 0, 12)
      break
    case 'ch.class':
      if (!isStr(raw.ch) || (raw.cls !== 'mic' && raw.cls !== 'line' && raw.cls !== 'di')) return { ok: false }
      cmd.ch = raw.ch
      cmd.cls = raw.cls
      break
    case 'ch.diType':
      if (!isStr(raw.ch) || (raw.kind !== 'passive' && raw.kind !== 'active')) return { ok: false }
      cmd.ch = raw.ch
      cmd.kind = raw.kind
      break
    case 'ch.diPad':
      if (!isStr(raw.ch) || (raw.db !== 0 && raw.db !== 15 && raw.db !== 30)) return { ok: false }
      cmd.ch = raw.ch
      cmd.db = raw.db
      break
    case 'ch.send':
      if (!isStr(raw.ch) || !isStr(raw.bus) || !isNum(raw.v)) return { ok: false }
      cmd.ch = raw.ch
      cmd.bus = raw.bus
      cmd.v = clampNum(raw.v, -60, 6)
      break
    case 'ch.sendOn':
      if (!isStr(raw.ch) || !isStr(raw.bus) || !isBool(raw.on)) return { ok: false }
      cmd.ch = raw.ch
      cmd.bus = raw.bus
      cmd.on = raw.on
      break
    case 'bus.fader':
      if (!isStr(raw.bus) || !isNum(raw.v)) return { ok: false }
      cmd.bus = raw.bus
      cmd.v = clampNum(raw.v, -60, 10)
      break
    case 'bus.mute':
      if (!isStr(raw.bus) || !isBool(raw.on)) return { ok: false }
      cmd.bus = raw.bus
      cmd.on = raw.on
      break
    case 'engine.start':
    case 'engine.stop':
    case 'clearSolo':
      break
    case 'muteAll':
      if (!isBool(raw.on)) return { ok: false }
      cmd.on = raw.on
      break
    default:
      return { ok: false }
  }
  return { ok: true, cmd }
}

// ---------------------------------------------------------------------------
// HTTP server + socket.io (Caddy-compatible: path '/', cors *)
// ---------------------------------------------------------------------------

const httpServer = createServer()

const io = new Server(httpServer, {
  // DO NOT change the path, it is used by Caddy to forward the request to the correct port
  path: '/',
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingTimeout: 60000,
  pingInterval: 25000,
  maxHttpBufferSize: 300_000, // snapshots pass through here (256 KB cap + envelope)
})

const socketIoRequestListeners = httpServer.listeners('request') as Array<
  (req: IncomingMessage, res: ServerResponse) => void
>
httpServer.removeAllListeners('request')
httpServer.on('request', (req: IncomingMessage, res: ServerResponse): void => {
  const url = (req.url ?? '/').split('?')[0] ?? '/'
  if (req.method === 'GET' && (url === '/health' || url === '/health/')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(
      JSON.stringify({
        ok: true,
        roomOpen: room !== null,
        hostName: room?.hostName ?? null,
        remotes: room ? Array.from(room.remotes.values()).filter((e) => e.socketId !== null).length : 0,
      }),
    )
    return
  }
  for (const listener of socketIoRequestListeners) {
    listener.call(httpServer, req, res)
  }
})

// ---------------------------------------------------------------------------
// Room lifecycle
// ---------------------------------------------------------------------------

const closeRoom = (reason: string): void => {
  if (room === null) return
  for (const e of room.remotes.values()) {
    const sock = e.socketId !== null ? io.sockets.sockets.get(e.socketId) : undefined
    if (sock) {
      sock.emit('remote:host-lost', { reason })
      sock.disconnect(true)
    }
  }
  log(`room closed (${reason}) — ${room.remotes.size} remote(s) released`)
  room = null
  if (hostGraceTimer !== null) {
    clearTimeout(hostGraceTimer)
    hostGraceTimer = null
  }
}

const requestSnapshot = (): void => {
  if (room === null) return
  const host = io.sockets.sockets.get(room.hostSocketId)
  if (host) host.emit('host:snapshot-request')
}

// ---------------------------------------------------------------------------
// Socket wiring
// ---------------------------------------------------------------------------

io.on('connection', (socket) => {
  const src = sourceOf(socket)

  socket.on('host:register', (payload: unknown) => {
    if (!isRecord(payload)) return
    const hostName = sanitizeName(payload.hostName)
    const hostId = typeof payload.hostId === 'string' && payload.hostId.length <= 64 ? payload.hostId : null

    // rebind: the same console reloaded its page (hostId survives in its
    // sessionStorage) — remotes and tokens stay valid
    if (hostId !== null && room !== null && room.hostId === hostId) {
      if (hostGraceTimer !== null) {
        clearTimeout(hostGraceTimer)
        hostGraceTimer = null
      }
      room.hostSocketId = socket.id
      socket.emit('host:ready', {
        hostId: room.hostId,
        code: room.code,
        codeExp: room.codeExp,
        readOnly: room.readOnly,
        remotes: remoteList(room),
      })
      for (const e of room.remotes.values()) {
        const rsock = e.socketId !== null ? io.sockets.sockets.get(e.socketId) : undefined
        if (rsock) rsock.emit('remote:host-back')
      }
      requestSnapshot()
      log(`host REBOUND ${socket.id} (id ${hostId}) — room preserved, ${room.remotes.size} remote(s)`)
      return
    }

    // a different live console is already hosting (or within its reconnect grace window) — rejected
    if (room !== null) {
      const live = io.sockets.sockets.get(room.hostSocketId)
      if (hostGraceTimer !== null || (live && live.connected)) {
        socket.emit('host:error', { code: 'HOST_EXISTS', message: 'Another console is already hosting on this network.' })
        log(`host register from ${src} REJECTED — room already hosted by ${room.hostId}`)
        return
      }
      closeRoom('stale host replaced')
    }

    // Always generate fresh host IDs server-side for new rooms.
    const id = makeId('host')
    room = {
      hostId: id,
      hostSocketId: socket.id,
      hostName,
      code: makeCode(),
      codeExp: Date.now() + CODE_TTL_MS,
      readOnly: false,
      remotes: new Map(),
      fails: new Map(),
      createdAt: Date.now(),
    }
    socket.emit('host:ready', {
      hostId: id,
      code: room.code,
      codeExp: room.codeExp,
      readOnly: false,
      remotes: [],
    })
    log(`host REGISTERED ${socket.id} (id ${id}, "${hostName}") — pairing code active`)
  })

  socket.on('host:rotate-code', () => {
    if (room === null || room.hostSocketId !== socket.id) return
    const { code, codeExp } = refreshCode(room)
    socket.emit('host:code', { code, codeExp })
    log(`host ${room.hostId} rotated pairing code`)
  })

  socket.on('host:policy', (payload: unknown) => {
    if (room === null || room.hostSocketId !== socket.id || !isRecord(payload) || !isBool(payload.readOnly)) return
    room.readOnly = payload.readOnly
    for (const e of room.remotes.values()) {
      const rsock = e.socketId !== null ? io.sockets.sockets.get(e.socketId) : undefined
      if (rsock) rsock.emit('remote:policy', { readOnly: room.readOnly })
    }
    log(`host ${room.hostId} set remotes READ-ONLY=${room.readOnly}`)
  })

  socket.on('host:kick', (payload: unknown) => {
    if (room === null || room.hostSocketId !== socket.id || !isRecord(payload) || !isStr(payload.id)) return
    const e = room.remotes.get(payload.id)
    if (!e) return
    const rsock = e.socketId !== null ? io.sockets.sockets.get(e.socketId) : undefined
    if (rsock) {
      rsock.emit('remote:kicked', { reason: 'Disconnected by the console operator' })
      rsock.disconnect(true)
    }
    room.remotes.delete(e.id)
    socket.emit('host:remotes', { remotes: remoteList(room) })
    log(`host ${room.hostId} KICKED remote ${e.id} ("${e.name}")`)
  })

  socket.on('host:close-room', () => {
    if (room === null || room.hostSocketId !== socket.id) return
    closeRoom('host request')
  })

  // snapshot relay — validated, size-capped, rate-capped
  socket.on('state:snapshot', (payload: unknown) => {
    if (room === null || room.hostSocketId !== socket.id || !isRecord(payload)) return
    const size = JSON.stringify(payload).length
    if (size > MAX_SNAPSHOT_BYTES) {
      log(`snapshot from host REJECTED — ${size} B exceeds cap`)
      return
    }
    const now = Date.now()
    if (now - lastSnapshotAt < SNAPSHOT_MIN_INTERVAL_MS) return
    lastSnapshotAt = now
    for (const e of room.remotes.values()) {
      const rsock = e.socketId !== null ? io.sockets.sockets.get(e.socketId) : undefined
      if (rsock) rsock.emit('remote:snapshot', payload)
    }
  })

  // meter relay — array-capped, rate-capped (12–14 Hz stream)
  socket.on('host:meters', (payload: unknown) => {
    if (room === null || room.hostSocketId !== socket.id || !isRecord(payload)) return
    const ch = payload.ch
    const m = payload.m
    if (!Array.isArray(ch) || ch.length > MAX_METER_CH) return
    if (!Array.isArray(m) || m.length !== 2) return
    for (const v of ch) if (!isNum(v)) return
    for (const v of m) if (!isNum(v)) return
    const now = Date.now()
    if (now - lastMeterAt < METERS_MIN_INTERVAL_MS) return
    lastMeterAt = now
    for (const e of room.remotes.values()) {
      const rsock = e.socketId !== null ? io.sockets.sockets.get(e.socketId) : undefined
      if (rsock) rsock.emit('remote:meters', payload)
    }
  })

  // ------------------------------------------------------------- remote side
  socket.on('remote:probe', () => {
    socket.emit('remote:probe:reply', {
      roomOpen: room !== null,
      hostName: room?.hostName ?? null,
      remotes: room ? Array.from(room.remotes.values()).filter((e) => e.socketId !== null).length : 0,
    })
  })

  socket.on('remote:resume', (payload: unknown) => {
    if (!isRecord(payload) || !isStr(payload.remoteId) || !isStr(payload.token)) return
    if (room === null) {
      socket.emit('remote:error', { code: 'NO_HOST', message: 'No console is hosting right now.' })
      return
    }
    const e = room.remotes.get(payload.remoteId)
    if (!e || !codeMatches(e.token, payload.token)) {
      socket.emit('remote:error', { code: 'BAD_SESSION', message: 'Pairing session expired — enter the code again.' })
      return
    }
    const active = Array.from(room.remotes.values()).filter((r) => r.socketId !== null && r.id !== e.id).length
    if (active >= MAX_REMOTES) {
      socket.emit('remote:error', { code: 'ROOM_FULL', message: `Console already has ${MAX_REMOTES} remotes connected.` })
      return
    }
    if (e.tombstoneTimer) {
      clearTimeout(e.tombstoneTimer)
      e.tombstoneTimer = null
    }
    if (e.socketId !== null && e.socketId !== socket.id) {
      const prevSock = io.sockets.sockets.get(e.socketId)
      if (prevSock) prevSock.disconnect(true)
    }
    e.socketId = socket.id
    socket.emit('remote:paired', {
      remoteId: e.id,
      token: e.token,
      hostName: room.hostName,
      readOnly: room.readOnly,
      resumed: true,
    })
    const host = io.sockets.sockets.get(room.hostSocketId)
    if (host) {
      host.emit('host:remote-joined', { id: e.id, name: e.name, resumed: true })
      host.emit('host:remotes', { remotes: remoteList(room) })
    }
    requestSnapshot()
    log(`remote RESUMED ${e.id} ("${e.name}") from ${src}`)
  })

  socket.on('remote:pair', (payload: unknown) => {
    if (!isRecord(payload) || !isStr(payload.code) || payload.code.length !== 6) {
      socket.emit('remote:error', { code: 'BAD_REQUEST', message: 'Enter the 6-digit code shown on the console.' })
      return
    }
    const name = sanitizeName(payload.name)
    if (room === null) {
      socket.emit('remote:error', { code: 'NO_HOST', message: 'No console is hosting right now. Start the console on the PC first.' })
      return
    }

    // source lockout (failed attempts)
    const f = room.fails.get(src)
    const now = Date.now()
    if (f !== undefined) {
      if (f.lockedUntil > now) {
        socket.emit('remote:error', { code: 'LOCKED', message: 'Too many attempts — wait one minute.' })
        log(`pair from ${src} BLOCKED (lockout)`)
        return
      }
      if (f.lockedUntil > 0 && now >= f.lockedUntil) {
        room.fails.delete(src)
      }
    }

    // expiry
    if (now > room.codeExp) {
      socket.emit('remote:error', { code: 'CODE_EXPIRED', message: 'Code expired — ask the console for a new one.' })
      log(`pair from ${src} REJECTED — code expired`)
      return
    }

    // membership
    const active = Array.from(room.remotes.values()).filter((e) => e.socketId !== null).length
    if (active >= MAX_REMOTES) {
      socket.emit('remote:error', { code: 'ROOM_FULL', message: `Console already has ${MAX_REMOTES} remotes connected.` })
      return
    }

    // the code itself
    if (!codeMatches(room.code, payload.code)) {
      const entry = room.fails.get(src) ?? { count: 0, lockedUntil: 0 }
      entry.count += 1
      if (entry.count >= MAX_FAILS) {
        entry.lockedUntil = now + LOCKOUT_MS
      }
      room.fails.set(src, entry)
      socket.emit('remote:error', { code: 'BAD_CODE', message: 'Wrong code.' })
      log(`pair from ${src} FAILED (${entry.count}/${MAX_FAILS})`)
      return
    }

    // success — issue session token
    const e: RemoteEntry = {
      id: makeId('r'),
      socketId: socket.id,
      name,
      token: makeId('t'),
      joinedAt: now,
      tokens: CMD_BURST,
      lastRefill: now,
      malformed: 0,
    }
    room.remotes.set(e.id, e)
    room.fails.delete(src)
    socket.emit('remote:paired', {
      remoteId: e.id,
      token: e.token,
      hostName: room.hostName,
      readOnly: room.readOnly,
      resumed: false,
    })
    const host = io.sockets.sockets.get(room.hostSocketId)
    if (host) {
      host.emit('host:remote-joined', { id: e.id, name: e.name, resumed: false })
      host.emit('host:remotes', { remotes: remoteList(room) })
    }
    requestSnapshot()
    log(`remote PAIRED ${e.id} ("${e.name}") from ${src} — ${active + 1}/${MAX_REMOTES}`)
  })

  socket.on('remote:command', (payload: unknown) => {
    if (room === null) return
    const e = Array.from(room.remotes.values()).find((r) => r.socketId === socket.id)
    if (e === undefined) return

    const seq = isRecord(payload) && isNum(payload.seq) ? payload.seq : -1
    const size = JSON.stringify(payload ?? {}).length
    if (size > MAX_CMD_BYTES) {
      socket.emit('remote:denied', { seq, reason: 'TOO_LARGE' })
      return
    }
    if (room.readOnly) {
      socket.emit('remote:denied', { seq, reason: 'READ_ONLY' })
      return
    }
    if (!allowCommand(e)) {
      socket.emit('remote:denied', { seq, reason: 'RATE' })
      return
    }

    const norm = isRecord(payload) ? normalizeCommand(payload.cmd) : { ok: false as const }
    if (!norm.ok) {
      e.malformed += 1
      if (e.malformed >= 3) {
        log(`remote ${e.id} REVOKED & DISCONNECTED — 3 malformed commands`)
        if (e.tombstoneTimer) clearTimeout(e.tombstoneTimer)
        room.remotes.delete(e.id)
        socket.disconnect(true)
        const host = io.sockets.sockets.get(room.hostSocketId)
        if (host) host.emit('host:remotes', { remotes: remoteList(room) })
        return
      }
      socket.emit('remote:denied', { seq, reason: 'MALFORMED' })
      return
    }

    const host = io.sockets.sockets.get(room.hostSocketId)
    if (host) {
      host.emit('host:command', { from: { id: e.id, name: e.name }, seq, cmd: norm.cmd })
    }
  })

  socket.on('remote:activity', () => {
    socket.emit('remote:activity:pong', { t: Date.now() })
  })

  socket.on('remote:leave', () => {
    if (room === null) return
    const e = Array.from(room.remotes.values()).find((r) => r.socketId === socket.id)
    if (!e) return
    room.remotes.delete(e.id)
    socket.disconnect(true)
    const host = io.sockets.sockets.get(room.hostSocketId)
    if (host) host.emit('host:remotes', { remotes: remoteList(room) })
    log(`remote LEFT ${e.id} ("${e.name}")`)
  })

  // ---------------------------------------------------------------- lifecycle
  socket.on('disconnect', () => {
    if (room === null) return

    if (room.hostSocketId === socket.id) {
      // host dropped — grace window for socket.io reconnect, then room close
      const hostId = room.hostId
      hostGraceTimer = setTimeout(() => {
        hostGraceTimer = null
        if (room !== null && room.hostSocketId === socket.id) {
          closeRoom(`host ${hostId} lost`)
        }
      }, HOST_GRACE_MS)
      log(`host DISCONNECTED ${socket.id} (id ${hostId}) — ${HOST_GRACE_MS} ms grace before room close`)
      return
    }

    const e = Array.from(room.remotes.values()).find((r) => r.socketId === socket.id)
    if (e !== undefined) {
      e.socketId = null
      const host = io.sockets.sockets.get(room.hostSocketId)
      if (host) host.emit('host:remotes', { remotes: remoteList(room) })
      log(`remote DISCONNECTED ${e.id} ("${e.name}") — ${REMOTE_TOMBSTONE_MS} ms resume window`)
      // the tombstone keeps the session token valid so a reload / WiFi blip
      // can resume; after the window the remote is truly gone
      if (e.tombstoneTimer) clearTimeout(e.tombstoneTimer)
      e.tombstoneTimer = setTimeout(() => {
        e.tombstoneTimer = null
        if (room !== null) {
          const still = room.remotes.get(e.id)
          if (still !== undefined && still.socketId === null) {
            room.remotes.delete(e.id)
            const h = io.sockets.sockets.get(room.hostSocketId)
            if (h) h.emit('host:remotes', { remotes: remoteList(room) })
            log(`remote tombstone expired ${e.id} ("${e.name}") — session invalidated`)
          }
        }
      }, REMOTE_TOMBSTONE_MS)
    }
  })
})

// ---------------------------------------------------------------------------
// Bootstrap + graceful shutdown
// ---------------------------------------------------------------------------

httpServer.listen(PORT, () => {
  log(`listening on http://localhost:${PORT} — socket.io at path '/', health at http://localhost:${PORT}/health`)
})

const shutdown = (signal: string): void => {
  log(`received ${signal} — shutting down`)
  closeRoom('service shutdown')
  io.close()
  httpServer.close(() => {
    log('server closed — bye')
    process.exit(0)
  })
  const killer = setTimeout(() => process.exit(0), 2000)
  killer.unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
