/**
 * Raw-protocol smoke test for the console-sync service (port 3030).
 * Uses only Bun built-ins (WebSocket, fetch) — no external dependencies.
 * Speaks the engine.io v4 + socket.io v4 wire protocol directly.
 *
 * Run (server must be freshly started, since state is in-memory):
 *   bun smoke.test.ts
 */

const SOCKET_URL = 'ws://localhost:3030/?EIO=4&transport=websocket'
const DEBUG = false // flip to true to dump raw wire packets

interface PresenceItem {
  socketId: string
  workspace: string
  connectedAt: number
}

type SioEvent = [string, unknown]

const jsonEq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

class SioClient {
  readonly ws: WebSocket
  readonly events: SioEvent[] = []
  private readonly waiters: Array<{
    event: string
    resolve: (e: SioEvent) => void
    timer: ReturnType<typeof setTimeout>
  }> = []

  constructor(readonly name: string) {
    this.ws = new WebSocket(SOCKET_URL)
    this.ws.addEventListener('message', (ev) => this.onMessage(String(ev.data)))
  }

  private onMessage(data: string): void {
    if (DEBUG) console.log(`[${this.name}] << ${data.slice(0, 150)}`)
    if (data === '2') {
      this.ws.send('3') // engine.io ping → pong
      return
    }
    if (data.startsWith('0') || data.startsWith('40')) return // open / namespace ack
    if (data.startsWith('42')) {
      // socket.io may batch several packets into one engine.io message (\x1e separator)
      const frames = data.split('\u001e').filter((f) => f.startsWith('42'))
      for (const frame of frames) {
        const [event, payload] = JSON.parse(frame.slice(2)) as [string, unknown]
        const idx = this.waiters.findIndex((w) => w.event === event)
        if (idx >= 0) {
          // a waiter consumes the event directly — do not also leave it in the queue
          const w = this.waiters.splice(idx, 1)[0]
          clearTimeout(w.timer)
          w.resolve([event, payload])
        } else {
          this.events.push([event, payload])
        }
      }
    }
  }

  /** wait for the engine.io open packet + the socket.io namespace connect ack */
  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${this.name}: connection timeout`)),
        4000,
      )
      let opened = false
      let connected = false
      const onMsg = (ev: MessageEvent): void => {
        const data = String(ev.data)
        if (!opened && data.startsWith('0')) {
          opened = true
          this.ws.send('40')
          return
        }
        if (opened && !connected && data.startsWith('40')) {
          connected = true
          clearTimeout(timer)
          resolve()
        }
      }
      this.ws.addEventListener('message', onMsg)
    })
  }

  emit(event: string, payload?: unknown): void {
    const frame = `42${JSON.stringify(payload === undefined ? [event] : [event, payload])}`
    if (DEBUG) console.log(`[${this.name}] >> ${frame.slice(0, 150)}`)
    this.ws.send(frame)
  }

  waitFor(event: string, timeoutMs = 4000): Promise<unknown> {
    const idx = this.events.findIndex((e) => e[0] === event)
    if (idx >= 0) {
      const [e] = this.events.splice(idx, 1)
      return Promise.resolve(e[1])
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.waiters.findIndex((w) => w.event === event)
        if (i >= 0) this.waiters.splice(i, 1)
        reject(new Error(`${this.name}: timeout waiting for '${event}'`))
      }, timeoutMs)
      this.waiters.push({ event, resolve: (e) => resolve(e[1]), timer })
    })
  }

  /** returns unexpected events that arrived during the quiet window */
  async expectSilence(ms: number, ...allowed: string[]): Promise<SioEvent[]> {
    const before = this.events.length
    await new Promise((r) => setTimeout(r, ms))
    return this.events.slice(before).filter((e) => !allowed.includes(e[0]))
  }

  close(): void {
    this.ws.close()
  }
}

const results: string[] = []
const check = (name: string, ok: boolean, extra = ''): void => {
  results.push(`${ok ? 'PASS' : 'FAIL'} — ${name}${extra ? `  [${extra}]` : ''}`)
}

const isPresenceList = (v: unknown): v is PresenceItem[] =>
  Array.isArray(v) &&
  v.every(
    (p) =>
      typeof p === 'object' &&
      p !== null &&
      typeof (p as PresenceItem).socketId === 'string' &&
      typeof (p as PresenceItem).workspace === 'string' &&
      typeof (p as PresenceItem).connectedAt === 'number',
  )

async function main(): Promise<void> {
  // ---- 1. console A connects ---------------------------------------------
  const A = new SioClient('A')
  await A.ready()
  const aState = await A.waitFor('state:current')
  check(
    'A gets state:current {revision:0,state:null} on connect',
    jsonEq(aState, { revision: 0, state: null }),
    JSON.stringify(aState),
  )
  const presenceA1 = await A.waitFor('presence:update')
  check(
    'A gets presence:update with 1 console (workspace "default")',
    isPresenceList(presenceA1) &&
      presenceA1.length === 1 &&
      presenceA1[0].workspace === 'default',
  )

  // ---- 2. console B connects ----------------------------------------------
  const B = new SioClient('B')
  await B.ready()
  const bState = await B.waitFor('state:current')
  check('B gets state:current {revision:0,state:null}', jsonEq(bState, { revision: 0, state: null }))
  await B.waitFor('presence:update')
  const presenceA2 = await A.waitFor('presence:update')
  check('A notified: 2 consoles connected', isPresenceList(presenceA2) && presenceA2.length === 2)

  // ---- 3. A pushes state r1 → B gets state:remote, A does not --------------
  const env1 = {
    revision: 1,
    clientId: 'client-A',
    origin: 'mixer',
    state: { master: 0.5, mute: false },
  }
  A.emit('state:update', env1)
  const remoteAtB = await B.waitFor('state:remote')
  check("B receives state:remote with A's envelope", jsonEq(remoteAtB, env1))
  const aLeak = await A.expectSilence(400, 'presence:update')
  check('sender A does NOT receive its own state:remote', !aLeak.some((e) => e[0] === 'state:remote'))

  // ---- 4. stale revision ignored -------------------------------------------
  A.emit('state:update', { ...env1, state: { master: 0.99 } }) // same revision → stale
  const stale = (
    await Promise.all([
      A.expectSilence(400, 'presence:update'),
      B.expectSilence(400, 'presence:update'),
    ])
  ).flat()
  check('stale (<= stored) revision silently ignored', !stale.some((e) => e[0] === 'state:remote'))

  // ---- 5. state:request ------------------------------------------------------
  B.emit('state:request')
  const bCurrent = (await B.waitFor('state:current')) as { revision: number; state: unknown }
  check(
    'state:request → state:current returns stored envelope r1',
    bCurrent.revision === 1 && jsonEq(bCurrent.state, env1.state),
    JSON.stringify(bCurrent),
  )

  // ---- 6. workspace:focus ------------------------------------------------------
  B.emit('workspace:focus', { workspace: 'fx-rack' })
  const presenceA3 = await A.waitFor('presence:update')
  check(
    "workspace:focus updates B's presence entry",
    isPresenceList(presenceA3) &&
      presenceA3.length === 2 &&
      presenceA3.some((p) => p.workspace === 'fx-rack'),
  )
  await B.waitFor('presence:update') // drain B's own copy of the focus broadcast

  // ---- 7. engine:log relayed to everyone incl. sender ---------------------------
  const logEntry = {
    level: 'warn',
    source: 'engine.test',
    message: 'clip detected on ch3',
    ts: 1760000000000,
  }
  A.emit('engine:log', logEntry)
  const aLog = await A.waitFor('engine:log')
  const bLog = await B.waitFor('engine:log')
  check('engine:log relayed to sender AND peer', jsonEq(aLog, logEntry) && jsonEq(bLog, logEntry))

  // ---- 8. activity:ping/pong ------------------------------------------------------
  A.emit('activity:ping')
  const pong = (await A.waitFor('activity:pong')) as { t: number }
  check('activity:pong {t:number}', typeof pong.t === 'number')

  // ---- 9. malformed payloads must not kill the server ------------------------------
  A.emit('state:update', { revision: 'nope', state: null })
  A.emit('engine:log', { level: 'verbose' })
  A.emit('workspace:focus', { workspace: '' })
  await A.expectSilence(400)
  const h1 = (await (await fetch('http://localhost:3030/health')).json()) as {
    ok: boolean
    clients: number
    revision: number
  }
  check(
    'malformed payloads rejected, server healthy',
    h1.ok === true && h1.clients === 2 && h1.revision === 1,
    JSON.stringify(h1),
  )

  // ---- 10. supplementary engine:logs snapshot ---------------------------------------
  B.emit('engine:logs:request')
  const logs = (await B.waitFor('engine:logs')) as { logs: unknown[] }
  check('engine:logs snapshot returns 1 buffered entry', logs.logs.length === 1)

  // ---- 11. disconnect → presence re-broadcast ----------------------------------------
  A.close()
  const presenceB = await B.waitFor('presence:update')
  check('A disconnect → B sees 1 console', isPresenceList(presenceB) && presenceB.length === 1)

  await new Promise((r) => setTimeout(r, 250))
  const h2 = (await (await fetch('http://localhost:3030/health')).json()) as {
    ok: boolean
    clients: number
    revision: number
  }
  check(
    'final health {ok:true,clients:1,revision:1}',
    h2.ok === true && h2.clients === 1 && h2.revision === 1,
    JSON.stringify(h2),
  )

  B.close()
}

main()
  .then(() => {
    console.log(results.join('\n'))
    const failed = results.filter((r) => r.startsWith('FAIL'))
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length > 0 ? 1 : 0)
  })
  .catch((err) => {
    console.log(results.join('\n'))
    console.error(`\nERROR — ${String(err)}`)
    process.exit(1)
  })
