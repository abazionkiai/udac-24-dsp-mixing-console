# obs-bridge — master mix → OBS Studio (port 3031)

Delivers the console's finished audio into OBS for streaming/recording.
The console taps its post-limiter master mix and streams Int16 interleaved
PCM over WebSocket; this service fans it out to every consumer OBS can use.

| Output | How OBS uses it |
|---|---|
| **WS PCM consumers** | The OBS Browser Source page (`/?obs-source=1`) plays the mix locally — OBS captures that page's audio natively |
| **HTTP MP3** | `GET /stream.mp3` — a continuous 192 kbps stream an OBS Media Source plays directly |

## Protocol (WebSocket)

```
producer (the console)
  → first message  { type: "hello-producer", sampleRate, channels }
  → binary frames  Int16 interleaved PCM

consumer (browser source / any WS client)
  → first message  { type: "hello-consumer" }
  ← binary Int16 interleaved PCM frames (real-time fan-out)
  ← { type: "bridge-status", ... } every second
```

## Run

```bash
bun install
bun run dev        # bun --hot, listens on :3031
```

Through the sandbox gateway the service is reachable with
`?XTransformPort=3031` (the same convention every mini-service uses).

## Notes

- The ring buffer holds ~2 s of audio; a slow consumer gets dropped frames,
  never a stall for the others.
- MP3 encoding uses `@breezystack/lamejs` (pure JS, no native deps).
