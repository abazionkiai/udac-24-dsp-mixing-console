/**
 * Deterministic protocol + security smoke test for remote-hub (port 3035).
 * Uses only Bun built-ins (WebSocket, fetch) — zero external dependencies.
 *
 * Run against a freshly started remote-hub:
 *   bun smoke.test.ts
 */

export {}

const PORT = Number(process.env.HUB_PORT) || 3035
const HTTP_BASE = `http://127.0.0.1:${PORT}`
const SOCKET_URL = `ws://127.0.0.1:${PORT}/?EIO=4&transport=websocket`

let passed = 0
let failed = 0

function check(cond: boolean, label: string): void {
  if (cond) {
    passed++
  } else {
    failed++
    console.error(`FAIL: ${label}`)
  }
}

type SioEvent = [string, unknown]

class SioClient {
  readonly ws: WebSocket
  readonly events: SioEvent[] = []
  closed = false
  private readonly waiters: Array<{
    event: string
    resolve: (e: SioEvent) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  }> = []

  constructor(readonly name: string) {
    this.ws = new WebSocket(SOCKET_URL)
    this.ws.addEventListener('message', (ev) => this.onMessage(String(ev.data)))
    this.ws.addEventListener('close', () => {
      this.closed = true
    })
  }

  private onMessage(data: string): void {
    if (data === '2') {
      this.ws.send('3')
      return
    }
    if (data.startsWith('0') || data.startsWith('40')) return
    if (data.startsWith('42')) {
      const frames = data.split('\u001e').filter((f) => f.startsWith('42'))
      for (const frame of frames) {
        const [event, payload] = JSON.parse(frame.slice(2)) as [string, unknown]
        const idx = this.waiters.findIndex((w) => w.event === event)
        if (idx >= 0) {
          const w = this.waiters.splice(idx, 1)[0]
          clearTimeout(w.timer)
          w.resolve([event, payload])
        } else {
          this.events.push([event, payload])
        }
      }
    }
  }

  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name}: connect timeout`)), 4000)
      let opened = false
      const onMsg = (ev: MessageEvent): void => {
        const data = String(ev.data)
        if (!opened && data.startsWith('0')) {
          opened = true
          this.ws.send('40')
          return
        }
        if (opened && data.startsWith('40')) {
          clearTimeout(timer)
          this.ws.removeEventListener('message', onMsg)
          resolve()
        }
      }
      this.ws.addEventListener('message', onMsg)
    })
  }

  emit(event: string, payload?: unknown): void {
    this.ws.send(`42${JSON.stringify(payload === undefined ? [event] : [event, payload])}`)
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
      this.waiters.push({ event, resolve: (e) => resolve(e[1]), reject, timer })
    })
  }

  waitClose(timeoutMs = 3000): Promise<boolean> {
    if (this.closed) return Promise.resolve(true)
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      this.ws.addEventListener('close', () => {
        clearTimeout(timer)
        resolve(true)
      }, { once: true })
    })
  }

  close(): void {
    try { this.ws.close() } catch { /* noop */ }
  }
}

async function main() {
  // 1. Health check
  const hRes = await fetch(`${HTTP_BASE}/health`)
  const health = (await hRes.json()) as Record<string, unknown>
  check(hRes.status === 200 && health.ok === true && health.roomOpen === false, 'GET /health ok with no open room')

  // 2. Host registers (server-side hostId issued; second host blocked)
  const host = new SioClient('host')
  await host.ready()
  host.emit('host:register', { hostName: 'FOH-PC', hostId: 'attacker-forged-id' })
  const ready = (await host.waitFor('host:ready')) as { hostId: string; code: string; readOnly: boolean }
  check(typeof ready.hostId === 'string' && ready.hostId !== 'attacker-forged-id', 'server ignores client-supplied hostId on new room')
  check(/^\d{6}$/.test(ready.code), '6-digit pairing code issued')

  const rival = new SioClient('rival')
  await rival.ready()
  rival.emit('host:register', { hostName: 'EVIL-HOST' })
  const rivalErr = (await rival.waitFor('host:error')) as { code: string }
  check(rivalErr.code === 'HOST_EXISTS', 'second host rejected while room live')
  rival.close()

  // 3. Valid remote pairing + ch.gain clamp [-60, 0]
  const phone = new SioClient('phone')
  await phone.ready()
  phone.emit('remote:pair', { code: ready.code, name: 'Stage iPhone' })
  const paired = (await phone.waitFor('remote:paired')) as { remoteId: string; token: string; readOnly: boolean }
  check(typeof paired.remoteId === 'string' && typeof paired.token === 'string', 'remote paired with session token')

  phone.emit('remote:command', { seq: 1, cmd: { type: 'ch.gain', ch: 'ch1', db: 50 } })
  const cmdHigh = (await host.waitFor('host:command')) as { seq: number; cmd: { type: string; db: number } }
  check(cmdHigh.cmd.type === 'ch.gain' && cmdHigh.cmd.db === 0, 'ch.gain upper bound clamped to 0 dB')

  phone.emit('remote:command', { seq: 2, cmd: { type: 'ch.gain', ch: 'ch1', db: -99 } })
  const cmdLow = (await host.waitFor('host:command')) as { seq: number; cmd: { type: string; db: number } }
  check(cmdLow.cmd.type === 'ch.gain' && cmdLow.cmd.db === -60, 'ch.gain lower bound clamped to -60 dB')

  // 4. Read-only policy enforcement
  host.emit('host:policy', { readOnly: true })
  const pol = (await phone.waitFor('remote:policy')) as { readOnly: boolean }
  check(pol.readOnly === true, 'remote received readOnly=true policy')
  phone.emit('remote:command', { seq: 3, cmd: { type: 'ch.mute', ch: 'ch1', on: true } })
  const deniedRo = (await phone.waitFor('remote:denied')) as { reason: string }
  check(deniedRo.reason === 'READ_ONLY', 'command denied under readOnly policy')
  host.emit('host:policy', { readOnly: false })
  await phone.waitFor('remote:policy')

  // 5. 3 malformed commands revoke session and block remote:resume
  phone.emit('remote:command', { seq: 4, cmd: { type: 'evil.exec' } })
  const mal1 = (await phone.waitFor('remote:denied')) as { reason: string }
  check(mal1.reason === 'MALFORMED', '1st malformed command denied')
  phone.emit('remote:command', { seq: 5, cmd: { type: 'evil.exec' } })
  const mal2 = (await phone.waitFor('remote:denied')) as { reason: string }
  check(mal2.reason === 'MALFORMED', '2nd malformed command denied')
  phone.emit('remote:command', { seq: 6, cmd: { type: 'evil.exec' } })
  const kicked = await phone.waitClose(3000)
  check(kicked, '3rd malformed command disconnects remote')

  const resumeProbe = new SioClient('resumeProbe')
  await resumeProbe.ready()
  resumeProbe.emit('remote:resume', { remoteId: paired.remoteId, token: paired.token })
  const resumeErr = (await resumeProbe.waitFor('remote:error')) as { code: string }
  check(resumeErr.code === 'BAD_SESSION', 'revoked remote cannot bypass kick via remote:resume')
  resumeProbe.close()

  // 6. Grace-window host hijack protection + legitimate host rebind
  host.close()
  await new Promise((r) => setTimeout(r, 150))

  const hijacker = new SioClient('hijacker')
  await hijacker.ready()
  hijacker.emit('host:register', { hostName: 'HIJACKER' })
  const hijackErr = (await hijacker.waitFor('host:error')) as { code: string }
  check(hijackErr.code === 'HOST_EXISTS', 'host takeover blocked during reconnect grace window')
  hijacker.close()

  const host2 = new SioClient('host2')
  await host2.ready()
  host2.emit('host:register', { hostName: 'FOH-PC', hostId: ready.hostId })
  const rebound = (await host2.waitFor('host:ready')) as { hostId: string; code: string }
  check(rebound.hostId === ready.hostId, 'original host cleanly rebound during grace window')

  // 7. Brute-force lockout after 5 wrong codes
  const brute = new SioClient('brute')
  await brute.ready()
  const wrongCode = rebound.code === '000000' ? '111111' : '000000'
  let badCount = 0
  for (let i = 0; i < 5; i++) {
    brute.emit('remote:pair', { code: wrongCode, name: 'Brute' })
    const err = (await brute.waitFor('remote:error')) as { code: string }
    if (err.code === 'BAD_CODE') badCount++
  }
  check(badCount === 5, '5 wrong codes return BAD_CODE')
  brute.emit('remote:pair', { code: rebound.code, name: 'Brute' })
  const locked = (await brute.waitFor('remote:error')) as { code: string }
  check(locked.code === 'LOCKED', '6th attempt locked out even with valid code')

  brute.close()
  host2.emit('host:close-room')
  await new Promise((r) => setTimeout(r, 100))
  host2.close()

  console.log(`remote-hub smoke: ${passed}/${passed + failed} checks passed`)
  if (failed > 0) process.exit(1)
  process.exit(0)
}

main().catch((err) => {
  console.error('remote-hub smoke error:', err)
  process.exit(1)
})
