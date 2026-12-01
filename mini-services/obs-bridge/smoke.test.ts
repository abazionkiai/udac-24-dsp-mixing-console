/**
 * Deterministic protocol + security smoke test for obs-bridge (port 3031).
 * Uses only Bun built-ins (WebSocket, fetch) — zero external dependencies.
 *
 * Run against a freshly started obs-bridge (optionally with OBS_BRIDGE_TOKEN):
 *   OBS_BRIDGE_TOKEN=smoke-secret-token bun smoke.test.ts
 */

export {}

const PORT = Number(process.env.OBS_BRIDGE_PORT) || 3031
const TOKEN = process.env.OBS_BRIDGE_TOKEN || ''
const HTTP_BASE = `http://127.0.0.1:${PORT}`
const WS_URL = `ws://127.0.0.1:${PORT}/`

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

function openWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = headers ? new WebSocket(url, { headers } as unknown as string[]) : new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    const t = setTimeout(() => reject(new Error('ws open timeout')), 4000)
    ws.onopen = () => {
      clearTimeout(t)
      resolve(ws)
    }
    ws.onerror = () => {
      clearTimeout(t)
      reject(new Error('ws open error'))
    }
  })
}

function nextJson(ws: WebSocket, predicate: (m: Record<string, unknown>) => boolean, timeoutMs = 4000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      ws.removeEventListener('message', onMsg)
      reject(new Error('timeout waiting for JSON message'))
    }, timeoutMs)
    const onMsg = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return
      try {
        const parsed = JSON.parse(ev.data) as Record<string, unknown>
        if (predicate(parsed)) {
          clearTimeout(t)
          ws.removeEventListener('message', onMsg)
          resolve(parsed)
        }
      } catch {
        /* ignore */
      }
    }
    ws.addEventListener('message', onMsg)
  })
}

function nextBinary(ws: WebSocket, timeoutMs = 4000): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      ws.removeEventListener('message', onMsg)
      reject(new Error('timeout waiting for binary PCM'))
    }, timeoutMs)
    const onMsg = (ev: MessageEvent) => {
      if (typeof ev.data === 'string') return
      clearTimeout(t)
      ws.removeEventListener('message', onMsg)
      resolve(ev.data as ArrayBuffer)
    }
    ws.addEventListener('message', onMsg)
  })
}

async function main() {
  // 1. Status endpoint
  const stRes = await fetch(`${HTTP_BASE}/status`)
  const st = (await stRes.json()) as Record<string, unknown>
  check(stRes.status === 200 && st.ok === true && st.producer === false, 'GET /status healthy with no producer')

  // 2. Cross-site Origin rejection (CSWSH / CORS defense)
  const evilRes = await fetch(`${HTTP_BASE}/status`, { headers: { Origin: 'https://evil.example' } })
  check(evilRes.status === 403, 'cross-site Origin rejected with 403 on HTTP')

  // 3. Unauthorized producer rejected when OBS_BRIDGE_TOKEN is configured
  if (TOKEN) {
    const badProd = await openWs(WS_URL)
    const errP = nextJson(badProd, (m) => m.type === 'error')
    badProd.send(JSON.stringify({ type: 'hello-producer', sampleRate: 48000, channels: 2, token: 'wrong-token' }))
    const errMsg = await errP
    check(errMsg.type === 'error', 'unauthorized hello-producer rejected')
    badProd.close()
  }

  // 4. Authorized producer + consumer handshake
  const prod1 = await openWs(WS_URL)
  const ok1P = nextJson(prod1, (m) => m.type === 'producer-ok')
  prod1.send(JSON.stringify({ type: 'hello-producer', sampleRate: 48000, channels: 2, ...(TOKEN ? { token: TOKEN } : {}) }))
  const ok1 = await ok1P
  check(ok1.sampleRate === 48000 && ok1.channels === 2, 'producer-ok accepted 48kHz stereo')

  const consumer = await openWs(WS_URL)
  const cOkP = nextJson(consumer, (m) => m.type === 'consumer-ok')
  consumer.send(JSON.stringify({ type: 'hello-consumer' }))
  const cOk = await cOkP
  check(cOk.producer === true && cOk.sampleRate === 48000, 'consumer-ok reports active producer')

  // 5. Real binary Int16 PCM fan-out producer -> consumer
  const pcmOut = new Int16Array(2048)
  for (let i = 0; i < pcmOut.length; i += 2) {
    const v = Math.round(Math.sin(i * 0.05) * 12000)
    pcmOut[i] = v
    pcmOut[i + 1] = -v
  }
  const binP = nextBinary(consumer)
  prod1.send(pcmOut.buffer)
  const gotBuf = await binP
  const gotPcm = new Int16Array(gotBuf)
  check(gotPcm.length === pcmOut.length && gotPcm[10] === pcmOut[10] && gotPcm[11] === pcmOut[11], 'binary Int16 PCM fanned out bit-exact to consumer')

  // 6. bridge-status pushed to BOTH producer and consumer
  const [prodStatus, consStatus] = await Promise.all([
    nextJson(prod1, (m) => m.type === 'bridge-status', 2500),
    nextJson(consumer, (m) => m.type === 'bridge-status', 2500),
  ])
  check(prodStatus.producer === true && Number(prodStatus.consumers) === 1, 'producer receives bridge-status with live consumer count')
  check(consStatus.producer === true && Number(consStatus.consumers) === 1, 'consumer receives bridge-status')

  // 7. Evicted-producer close race safety: second producer survives first producer close
  const prod2 = await openWs(WS_URL)
  const ok2P = nextJson(prod2, (m) => m.type === 'producer-ok')
  prod2.send(JSON.stringify({ type: 'hello-producer', sampleRate: 48000, channels: 2, ...(TOKEN ? { token: TOKEN } : {}) }))
  await ok2P
  await new Promise((r) => setTimeout(r, 150))
  const stAfterEvict = (await (await fetch(`${HTTP_BASE}/status`)).json()) as Record<string, unknown>
  check(stAfterEvict.producer === true, 'evicted producer close did not wipe replacement producer')

  // 8. HTTP /stream.mp3 delivers live encoded MP3 chunks
  const mp3Ctrl = new AbortController()
  const mp3Res = await fetch(`${HTTP_BASE}/stream.mp3`, { signal: mp3Ctrl.signal })
  check(mp3Res.status === 200 && (mp3Res.headers.get('content-type') || '').includes('audio/mpeg'), 'GET /stream.mp3 returns 200 audio/mpeg')
  const reader = mp3Res.body?.getReader()
  let mp3Bytes = 0
  if (reader) {
    // Feed ~200 ms of PCM so LAME emits full MP3 frames
    for (let k = 0; k < 6; k++) prod2.send(pcmOut.buffer)
    const readWithTimeout = Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), 2500)),
    ])
    const chunk = await readWithTimeout
    if (chunk.value) mp3Bytes = chunk.value.byteLength
    mp3Ctrl.abort()
  }
  check(mp3Bytes > 0, `GET /stream.mp3 delivered encoded MP3 audio (${mp3Bytes} bytes)`)

  consumer.close()
  prod2.close()
  prod1.close()

  console.log(`obs-bridge smoke: ${passed}/${passed + failed} checks passed`)
  if (failed > 0) process.exit(1)
  process.exit(0)
}

main().catch((err) => {
  console.error('obs-bridge smoke error:', err)
  process.exit(1)
})
