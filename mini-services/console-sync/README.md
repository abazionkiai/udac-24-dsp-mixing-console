# console-sync

Socket.io mini-service for the **Universal Digital Audio Console**. It keeps the
shared console state synchronized between every connected browser console
(multiple tabs = multiple synchronized consoles), relays engine logs, and
tracks console presence. Everything lives in memory only (single latest state
envelope + a 200-entry engine-log ring buffer).

- **Port:** `3030` (fixed)
- **Socket.io path:** `/` — Caddy-compatible, same pattern as
  `examples/websocket/server.ts`
- **CORS:** `*` (`GET` / `POST`)

## Start

```bash
cd mini-services/console-sync
bun install
bun run dev                      # foreground (bun --hot)

# or in the background:
nohup bun run dev > sync.log 2>&1 &
```

Health check:

```bash
curl -s http://localhost:3030/health
# {"ok":true,"clients":2,"revision":7}
```

## Event contract

| Event | Direction | Payload | Notes |
|---|---|---|---|
| `state:update` | client → server | `ConsoleStateEnvelope` `{ revision: number, clientId: string, origin?: string, state: object }` | Proposed new console state. Validated (numeric `revision`, state object); accepted only when `revision` > stored revision (monotonic). Equal/lower revisions are stale and silently ignored. |
| `state:remote` | server → clients (everyone **except** the sender) | `ConsoleStateEnvelope` | Broadcast after an accepted `state:update`. The sender is the source of truth for its own edit and never receives its own update back. |
| `state:request` | client → server | — | Ask the server for the latest state. |
| `state:current` | server → client | latest `ConsoleStateEnvelope`, or `{ revision: 0, state: null }` when nothing stored yet | Sent to every console right after it connects, and in reply to `state:request`. |
| `presence:update` | server → all clients | `Array<{ socketId: string, workspace: string, connectedAt: number }>` | Broadcast whenever a console connects, disconnects or focuses a workspace. `connectedAt` is epoch ms. New consoles start in workspace `default`. |
| `workspace:focus` | client → server | `{ workspace: string }` | Moves that console's presence entry to the given workspace, then re-broadcasts `presence:update`. |
| `engine:log` | client → server → **all** clients (incl. sender) | `{ level: 'info' \| 'warn' \| 'error', source: string, message: string, ts: number }` | Appended to the in-memory ring buffer (max 200 entries) and relayed to every connected console. |
| `engine:logs:request` | client → server | — | *(supplementary)* Ask for a snapshot of the log ring buffer. |
| `engine:logs` | server → client | `{ logs: EngineLogEntry[] }` | *(supplementary)* Reply to `engine:logs:request`. |
| `activity:ping` | client → server | — | Latency probe. |
| `activity:pong` | server → client | `{ t: number }` | Reply to `activity:ping`; `t` is the server's `Date.now()`. |
| built-in `disconnect` | — | — | Server removes the console from presence and re-broadcasts `presence:update`. |
| HTTP `GET /health` | plain HTTP | `{"ok":true,"clients":<n>,"revision":<storedRevision>}` | Liveness + basic stats (number of connected consoles, stored state revision). |

## Verify (optional)

```bash
# full wire-level contract check (restart the service first — state is in-memory):
bun smoke.test.ts
```

## Implementation notes

- `TypeScript strict`, no `any` — unknown payloads are narrowed with type guards.
- Because socket.io runs at path `/`, engine.io claims every URL on port 3030;
  the service re-orders the http `request` listeners so `GET /health` is
  answered first and everything else falls through to socket.io untouched.
- State is volatile: it disappears on restart (clients should re-submit their
  state with a fresh revision after reconnecting).
