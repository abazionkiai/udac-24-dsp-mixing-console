# remote-hub — the SECURE phone ↔ PC control broker (port 3035)

## Role

The PC console (host) owns the audio engine and the state store. Phones are
untrusted thin clients. This service brokers between them and **enforces the
security policy** so neither side can bypass it:

| Layer | Enforcement |
|---|---|
| Pairing | 6-digit crypto code shown on the PC, 10-min TTL, 5 failed attempts per source → 60 s lockout |
| Sessions | paired phones get a random token; reconnects resume without the code; tokens die with the room |
| Whitelist | only the 24 typed commands pass; 3 malformed commands → disconnect |
| Rate limit | token bucket per phone — 20 cmd/s sustained, 60 burst |
| Read-only | host policy flag — commands rejected at the hub before reaching the console |
| Membership | max 8 remotes, host may kick any remote, host-lost closes the room after 6 s grace |
| Size caps | command ≤ 512 B · snapshot ≤ 256 KB · meters ≤ 64 channels |

A second console trying to host while one is live is rejected
(`HOST_EXISTS`) — only the room's own `hostId` (kept in the host page's
sessionStorage) can rebind after a reload.

## Event map

Host → hub: `host:register` · `host:rotate-code` · `host:policy` ·
`host:kick` · `host:close-room` · `state:snapshot` · `host:meters`

Hub → host: `host:ready` · `host:code` · `host:error` · `host:remotes` ·
`host:remote-joined` · `host:snapshot-request` · `host:command`

Remote → hub: `remote:pair` · `remote:resume` · `remote:command` ·
`remote:activity` · `remote:leave`

Hub → remote: `remote:paired` · `remote:snapshot` · `remote:meters` ·
`remote:policy` · `remote:host-lost` · `remote:host-back` ·
`remote:kicked` · `remote:denied` · `remote:error` · `remote:activity:pong`

Full protocol types and validation live in `src/lib/remote/protocol.ts`
(the hub keeps its own mirror — it must never import app code).

## Run

```bash
cd mini-services/remote-hub
bun install
bun run dev   # bun --hot — auto-restart on change
```

Health: `http://localhost:3035/health` — `{ ok, roomOpen, hostName, remotes }`

Pages reach it through the gateway only:
`io("/?XTransformPort=3035")` — never a direct URL/port.
