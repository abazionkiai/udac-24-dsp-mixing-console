#!/usr/bin/env bun
/**
 * engined protocol v1 conformance smoke suite (engine/protocol/v1.md).
 *
 * Run against a live engined daemon on 127.0.0.1:3010 (started by CI or locally):
 *   bun test/proto-smoke.mjs
 */

const BASE = process.env.ENGINED_HTTP ?? "http://127.0.0.1:3010";
const WS_URL = process.env.ENGINED_WS ?? "ws://127.0.0.1:3010/";

let passed = 0;
let failed = 0;

function check(cond, label) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${label}`);
  }
}

async function httpJson(path, init) {
  const res = await fetch(`${BASE}${path}`, init);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

class WsClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error("ws connect timeout")), 5000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error(`ws error: ${String(e)}`));
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.id !== undefined && this.pending.has(String(msg.id))) {
          const p = this.pending.get(String(msg.id));
          this.pending.delete(String(msg.id));
          clearTimeout(p.timer);
          p.resolve(msg);
          return;
        }
        if (msg.ev) this.events.push(msg);
      };
    });
  }

  request(cmd, payload = {}) {
    return new Promise((resolve, reject) => {
      const id = `smoke-${this.nextId++}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout on ${cmd}`));
      }, 5000);
      this.pending.set(id, { resolve, timer });
      this.ws.send(JSON.stringify({ v: 1, id, cmd, ...payload }));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      /* noop */
    }
  }
}

// 1. HTTP endpoints
const health = await httpJson("/health");
check(health.status === 200 && health.body?.ok === true, "GET /health ok");
check(health.body?.protocol === 1 && health.body?.abi === 1, "GET /health protocol=1 abi=1");

const devices = await httpJson("/devices");
check(devices.status === 200 && Array.isArray(devices.body?.devices) && devices.body.devices.length >= 1, "GET /devices non-empty");

// 2. Reject unknown major protocol version (frozen v1 Versioning rule)
await new Promise((resolve) => {
  const bad = new WebSocket(WS_URL);
  let sawError = false;
  const done = () => resolve();
  const t = setTimeout(() => {
    check(false, "unknown major version refused & closed");
    try { bad.close(); } catch {}
    done();
  }, 4000);
  bad.onopen = () => bad.send(JSON.stringify({ v: 99, id: "bad", cmd: "hello" }));
  bad.onmessage = (ev) => {
    try {
      const m = JSON.parse(String(ev.data));
      if (m.ev === "error") sawError = true;
    } catch {}
  };
  bad.onclose = () => {
    clearTimeout(t);
    check(sawError, "unknown major version sent ev:error before close");
    done();
  };
});

// 3. Control commands over WS
const client = new WsClient(WS_URL);
await client.connect();

const hello = await client.request("hello");
check(hello.ok === true && hello.result?.protocol === 1, "WS hello ok");

const unknown = await client.request("nonexistentCommand");
check(unknown.ok === false && String(unknown.error ?? "").startsWith("unknown:"), "unknown cmd fails loudly");

// Apply a test config with 1 sine channel (8-band PEQ incl. tilt) + MAIN/AUX1 buses
const testConfig = {
  channels: [
    {
      id: "ch1",
      name: "SMOKE 1",
      source: "sine",
      sineFreq: 997,
      sourceLevel: -12,
      peqOn: true,
      peqBands: [
        { on: true, type: "peaking", freq: 1000, gain: 2, q: 1.0 },
        { on: true, type: "tilt", freq: 1000, gain: 1.5, q: 0.7 },
        { on: false, type: "bandpass", freq: 500, gain: 0, q: 1.0 },
        { on: false, type: "allpass", freq: 2000, gain: 0, q: 1.0 },
        { on: false, type: "peaking", freq: 200, gain: 0, q: 1.0 },
        { on: false, type: "peaking", freq: 800, gain: 0, q: 1.0 },
        { on: false, type: "peaking", freq: 3150, gain: 0, q: 1.0 },
        { on: false, type: "peaking", freq: 12500, gain: 0, q: 1.0 },
      ],
      fader: 0,
      pan: 0,
      mute: false,
      solo: false,
      mainOn: true,
    },
  ],
  buses: [
    { id: "MAIN", name: "MAIN", fader: 0, mute: false, geqInstanceId: "" },
    { id: "AUX1", name: "AUX 1", fader: 0, mute: false, geqInstanceId: "" },
  ],
  master: { monitorSource: "MAIN", limiterOn: true, limiterCeiling: -2, outGain: 0, masterGeqId: "" },
};

const applied = await client.request("apply", { config: testConfig });
check(applied.ok === true, "WS apply config ok");

const started = await client.request("start", { device: "virtual", sampleRate: 48000, bufferFrames: 256 });
check(started.ok === true && started.result?.running === true, "WS start virtual ok");

// Snapshot round-trip
const snap = await client.request("snapshot");
check(snap.ok === true && snap.result?.config?.channels?.length === 1, "WS snapshot round-trip ok");
check(snap.result?.config?.channels?.[0]?.peqBands?.length === 8, "8-band PEQ preserved");

// Signal trace
const trace = await client.request("signalTrace", { channelId: "ch1" });
check(trace.ok === true && trace.result?.trace, "WS signalTrace ok");

// Monitor controls
check((await client.request("setMonitorLevel", { db: -6 })).ok === true, "WS setMonitorLevel ok");
check((await client.request("setMonitorMuted", { muted: true })).ok === true, "WS setMonitorMuted ok");
check((await client.request("setMonitorMuted", { muted: false })).ok === true, "WS setMonitorMuted unmute ok");

// Path-traversal security checks
const badLoad = await client.request("loadFile", { channelId: "ch1", path: "/etc/passwd" });
check(badLoad.ok === false, "loadFile rejects path outside recordings dir");
const badRec = await client.request("recordStart", { path: "/tmp/udac-escape-smoke.wav" });
check(badRec.ok === false, "recordStart rejects path outside recordings dir");

// Recording lifecycle
const recStart = await client.request("recordStart");
check(recStart.ok === true && typeof recStart.result?.path === "string", "WS recordStart default path ok");

// Wait ~1.2 s to verify pushed telemetry cadences (meters, spectrum, intel, stats)
await new Promise((r) => setTimeout(r, 1200));
const recStop = await client.request("recordStop");
check(recStop.ok === true, "WS recordStop ok");

const metersCount = client.events.filter((e) => e.ev === "meters").length;
const postSpec = client.events.find((e) => e.ev === "spectrum" && e.target === 0);
const preSpec = client.events.find((e) => e.ev === "spectrum" && e.target === 1);
const statsEv = client.events.find((e) => e.ev === "stats");
const intelEv = client.events.find((e) => e.ev === "intel");

check(metersCount >= 10, `meters cadence flowing (${metersCount} frames in 1.2s)`);
check(!!postSpec && typeof postSpec.data === "string" && postSpec.data.length > 100, "post-master spectrum pushed");
check(!!preSpec && typeof preSpec.data === "string" && preSpec.data.length > 100, "pre-GEQ spectrum pushed");
check(!!statsEv && statsEv.stats?.sampleRate === 48000, "stats pushed with sampleRate=48000");
check(!!intelEv && !!intelEv.status?.master, "intel status pushed");

// Channel removal semantics
const removed = await client.request("removeChannel", { channelId: "ch1" });
check(removed.ok === true, "WS removeChannel ok");
const snapAfter = await client.request("snapshot");
check(snapAfter.ok === true && snapAfter.result?.config?.channels?.length === 0, "snapshot reflects channel removal");

client.close();
console.log(`proto-smoke: ${passed}/${passed + failed} checks passed`);
if (failed > 0) process.exit(1);
