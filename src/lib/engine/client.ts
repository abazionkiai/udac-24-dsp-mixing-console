/**
 * ENGINE CLIENT — browser-side proxy for the native C++ engine.
 *
 * Speaks control protocol v1 (engine/protocol/v1.md) with the `engined`
 * daemon over WebSocket (:3010 through the gateway). Zero audio processing
 * happens here: the client forwards the store's state to the engine, caches
 * the daemon's pushed telemetry (meters at 30 Hz, spectra, stats, intel) and
 * serves the same synchronous getter surface the UI has always polled. Every
 * polling component keeps its rAF loop; only the data source moved — from
 * in-tab Web Audio analysers to the daemon's push cache (ADR-0001).
 */
"use client";

import type {
  BusParams,
  BroadcastDspParams,
  ChannelParams,
  CrossoverParams,
  EngineSnapshot,
  EngineStats,
  InputDeviceInfo,
  IntelligenceCfg,
  IntelStatus,
  LevelSample,
  MasterParams,
  OutputDeviceInfo,
  OutputHardwareCfg,
} from "./types";
import { defaultIntelligence } from "./types";

export interface EngineLogEntry {
  level: string;
  message: string;
  ts: number;
}

export interface MonitorSourceOption {
  id: string;
  label: string;
}

/** Device descriptor on the wire (engine/protocol/v1.md `devices`). */
interface WireDevice {
  id: string;
  name: string;
  backend: string;
  isInput: boolean;
  isOutput: boolean;
  inChannels: number;
  outChannels: number;
  defaultRate: number;
  isDefault: boolean;
  loopback: boolean;
  sampleRates: number[];
}

type Pending = {
  resolve: (ok: boolean, result: unknown, error?: string) => void;
  timer: ReturnType<typeof setTimeout>;
};

export interface ObsBridgeStatus {
  link: string;
  producer: boolean;
  consumers: number;
  mp3Listeners: number;
  ringMs: number;
  sampleRate: number | null;
  channels: number | null;
}

// Meter frame pushed by the daemon (linear levels; ballistics stay in the UI).
interface MeterFrame {
  t: number;
  nCh: number;
  nBus: number;
  nBands: number;
  nOut: number;
  ch: number[][];
  bus: number[][];
  band: number[][];
  sub: number[];
  master: number[];
  out: number[][];
  stream: number[];
  roomLufs: number;
  streamLufs: number;
  roomTp: number;
  streamTp: number;
}

const EMPTY: LevelSample = { peak: 0, rms: 0 };

class EngineClient {
  // ---- transport -----------------------------------------------------------
  private ws: WebSocket | null = null;
  private pending = new Map<string, Pending>();
  private nextId = 1;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 600;
  private disposed = false;

  // ---- latest pushed telemetry ----------------------------------------------
  private meters: MeterFrame | null = null;
  private spectrumPost: Uint8Array | null = null;
  private spectrumPre: Uint8Array | null = null;
  private spectrumPostBinHz = 48000 / 8192;
  private spectrumPreBinHz = 48000 / 4096;
  private stats: EngineStats | null = null;
  private health: Record<string, unknown> | null = null;
  private intel: Record<string, unknown> | null = null;
  private lastIntelligence: IntelligenceCfg = defaultIntelligence();
  private running = false;
  private activeDevice: string | null = null;

  // ---- last applied snapshot (slot mapping + section merges) -----------------
  private lastSnapshot: EngineSnapshot | null = null;

  // ---- operator callbacks ----------------------------------------------------
  onLog: ((level: "info" | "warn" | "error", msg: string) => void) | null = null;
  onObsLink: ((st: ObsBridgeStatus) => void) | null = null;
  onStateChange: ((running: boolean) => void) | null = null;
  private obsLink: ObsBridgeStatus = {
    link: "off", producer: false, consumers: 0, mp3Listeners: 0,
    ringMs: 0, sampleRate: null, channels: null,
  };

  constructor() {
    this.connect();
  }

  // ==========================================================================
  // Transport
  // ==========================================================================

  /**
   * Packaged desktop mode: the Electron shell spawns engined locally and the
   * preload bridge exposes a direct transport (no gateway in the packaged
   * app). Dev/browser mode routes through the gateway's port transform.
   */
  private desktopDirect(): { ws: string; http: string; token?: string } | null {
    if (typeof window === "undefined") return null;
    const d = (window as { udacDesktop?: { engineDirect?: { ws: string; http: string; token?: string } } })
      .udacDesktop;
    return d?.engineDirect ?? null;
  }

  private authHeaders(): Record<string, string> {
    const token = this.desktopDirect()?.token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  private wsUrl(): string | null {
    if (typeof window === "undefined") return null;
    const direct = this.desktopDirect();
    if (direct) {
      if (!direct.token) return direct.ws;
      const sep = direct.ws.includes("?") ? "&" : "?";
      return `${direct.ws}${sep}token=${encodeURIComponent(direct.token)}`;
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/?XTransformPort=3010`;
  }

  /** Absolute URL for an engine HTTP route (health/upload/recording). */
  private httpUrl(path: string): string {
    const direct = this.desktopDirect();
    if (direct) return `${direct.http}${path}`;
    return `${path}${path.includes("?") ? "&" : "?"}XTransformPort=3010`;
  }

  private connect(): void {
    if (this.disposed) return;
    const url = this.wsUrl();
    if (!url) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.reconnectDelay = 600;
      this.send({ v: 1, id: "hello", cmd: "hello" });
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(e.data) as Record<string, unknown>;
      } catch {
        return;
      }
      this.handleMessage(m);
    };
    ws.onerror = () => { /* onclose follows */ };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      const wasRunning = this.running;
      this.running = false;
      if (wasRunning) this.onStateChange?.(false);
      // Fail any in-flight requests immediately rather than hanging for 8 s.
      for (const [id, p] of this.pending.entries()) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.resolve(false, null, "engine daemon disconnected");
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(4000, this.reconnectDelay * 1.6);
  }

  private send(msg: Record<string, unknown>): void {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  /** Send a command and await the daemon's correlated reply. */
  private request<T = Record<string, unknown>>(
    cmd: string,
    payload: Record<string, unknown> = {}
  ): Promise<{ ok: boolean; result: T; error?: string }> {
    return new Promise((resolve) => {
      const id = `r${this.nextId++}`;
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        resolve({ ok: false, result: null as T, error: "engine daemon offline" });
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, result: null as T, error: `engine timeout: ${cmd}` });
      }, 8000);
      this.pending.set(id, {
        resolve: (ok, result, error) => {
          clearTimeout(timer);
          resolve({ ok, result: result as T, error });
        },
        timer,
      });
      this.send({ v: 1, id, cmd, ...payload });
    });
  }

  private handleMessage(m: Record<string, unknown>): void {
    if (m.id !== undefined && this.pending.has(String(m.id))) {
      const p = this.pending.get(String(m.id))!;
      this.pending.delete(String(m.id));
      p.resolve(!!m.ok, m.result, m.error as string | undefined);
      return;
    }
    const ev = m.ev as string | undefined;
    switch (ev) {
      case "ready": {
        this.running = !!m.running;
        this.activeDevice = (m.device as string) ?? null;
        this.onStateChange?.(this.running);
        break;
      }
      case "state": {
        this.running = !!m.running;
        this.activeDevice = (m.device as string) ?? null;
        this.onStateChange?.(this.running);
        break;
      }
      case "meters":
        this.meters = m.meters as MeterFrame;
        break;
      case "spectrum": {
        const target = m.target as number;
        const binHz = m.binHz as number;
        const data = Uint8Array.from(
          atob(m.data as string), (ch) => ch.charCodeAt(0) & 0xff
        );
        if (target === 0) { this.spectrumPost = data; this.spectrumPostBinHz = binHz; }
        else { this.spectrumPre = data; this.spectrumPreBinHz = binHz; }
        break;
      }
      case "stats": {
        const s = (m.stats ?? {}) as Record<string, unknown>;
        this.stats = {
          sampleRate: Number(s.sampleRate) || 0,
          baseLatencyMs: (s.baseLatencyMs as number) ?? null,
          outputLatencyMs: (s.outputLatencyMs as number) ?? null,
          state: (s.state as string) ?? "closed",
          nodeCount: Number(s.nodeCount) || 0,
          xruns: Number(s.xruns) || 0,
          callbackTotal: Number(s.callbackTotal) || 0,
          stabilityPct:
            s.stabilityPct === null || s.stabilityPct === undefined || Number(s.stabilityPct) < 0
              ? null
              : Number(s.stabilityPct),
        };
        this.health = (m.health ?? null) as Record<string, unknown>;
        break;
      }
      case "intel": {
        this.intel = (m.status ?? null) as Record<string, unknown>;
        break;
      }
      case "events": {
        const events = (m.events ?? []) as Array<{ ts: number; level: string; message: string }>;
        if (this.onLog) {
          for (const e of events) {
            const lvl = e.level === "warn" || e.level === "error" ? e.level : "info";
            this.onLog(lvl, e.message);
          }
        }
        break;
      }
      case "obsBridge": {
        const st = (m.status ?? null) as ObsBridgeStatus;
        if (st) {
          this.obsLink = st;
          this.onObsLink?.(st);
        }
        break;
      }
      case "unknown":
        break;
      default:
        break;
    }
  }

  // ==========================================================================
  // Lifecycle / devices
  // ==========================================================================

  get isStarted(): boolean {
    return this.running;
  }

  get sampleRate(): number | null {
    return this.stats?.sampleRate && this.stats.sampleRate > 0 ? this.stats.sampleRate : null;
  }

  /** The native engine owns monitor routing; the UI may always offer it. */
  get canSelectSink(): boolean {
    return true;
  }

  async start(): Promise<boolean> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connect();
      await new Promise((r) => setTimeout(r, 400));
    }
    const r = await this.request("start", {
      device: this.activeDevice ?? undefined,
      sampleRate: this.sampleRate ?? 48000,
    });
    if (r.ok) this.running = true;
    return r.ok;
  }

  async stop(): Promise<boolean> {
    const r = await this.request("stop");
    this.running = false;
    this.onStateChange?.(false);
    return r.ok;
  }

  /**
   * Live inputs are captured by the engine's native device backends, not by
   * the browser — "permission" reduces to a daemon connectivity probe.
   */
  async ensureInputPermission(): Promise<boolean> {
    try {
      const res = await fetch(this.httpUrl("/health"), { cache: "no-store" });
      if (res.ok) return true;
    } catch { /* fallthrough */ }
    return this.ws?.readyState === WebSocket.OPEN;
  }

  async enumerateInputDevices(): Promise<InputDeviceInfo[]> {
    const r = await this.request<{ devices: WireDevice[] }>("devices");
    if (!r.ok || !r.result?.devices) return [];
    return r.result.devices
      .filter((d) => d.isInput)
      .map((d) => ({ deviceId: d.id, label: d.name, default: !!d.isDefault }));
  }

  async enumerateOutputDevices(): Promise<OutputDeviceInfo[]> {
    const r = await this.request<{ devices: WireDevice[] }>("devices");
    if (!r.ok || !r.result?.devices) return [];
    return r.result.devices
      .filter((d) => d.isOutput)
      .map((d) => ({ deviceId: d.id, label: d.name, default: !!d.isDefault }));
  }

  async setMonitorSink(deviceId: string | null): Promise<boolean> {
    const r = await this.request("setMonitorSink", { deviceId: deviceId ?? null });
    return r.ok;
  }

  setMonitorMuted(muted: boolean): boolean {
    this.send({ v: 1, id: `f${this.nextId++}`, cmd: "setMonitorMuted", muted });
    return true;
  }

  async setMonitorSource(sourceId: string, _force = true): Promise<boolean> {
    const r = await this.request("setMonitorSource", { sourceId });
    return r.ok;
  }

  /** Monitor sources for the analyzer picker (derived from the last snapshot). */
  getMonitorSources(): MonitorSourceOption[] {
    const s = this.lastSnapshot;
    const out: MonitorSourceOption[] = [{ id: "MAIN", label: "MAIN MIX" }];
    if (s) {
      for (const b of s.buses) {
        if (b.id !== "MAIN") out.push({ id: b.id, label: (b.name || b.id).toUpperCase() });
      }
      const ways = s.crossover.enabled ? s.crossover.ways : 0;
      for (let i = 0; i < ways; i++) {
        out.push({ id: `BAND:${i}`, label: `BAND ${i + 1}` });
      }
      if (s.crossover.sub.enabled) out.push({ id: "SUB", label: "SUB" });
      for (const c of s.channels) {
        out.push({ id: `PFL:${c.id}`, label: `PFL ${c.name || c.id}` });
      }
    }
    return out;
  }

  // ==========================================================================
  // Config application (state → engine)
  // ==========================================================================

  /** Query the daemon's current authoritative engine config snapshot (ADR-0001). */
  async fetchSnapshot(): Promise<Partial<EngineSnapshot> | null> {
    const r = await this.request<{ config?: Partial<EngineSnapshot> }>("snapshot");
    return r.ok && r.result?.config && typeof r.result.config === "object"
      ? r.result.config
      : null;
  }

  /** Full console apply — the graph rebuild path (load, recall, restore, remote). */
  buildFromSnapshot(s: EngineSnapshot): void {
    this.lastSnapshot = {
      channels: [...s.channels],
      buses: [...s.buses],
      geqInstances: [...s.geqInstances],
      crossover: s.crossover,
      master: s.master,
      outputs: [...(s.outputs ?? [])],
      intelligence: s.intelligence ?? this.lastIntelligence,
      broadcastDsp: s.broadcastDsp,
    };
    if (s.intelligence) this.lastIntelligence = s.intelligence;
    this.send({
      v: 1, id: `a${this.nextId++}`, cmd: "apply",
      config: {
        channels: s.channels,
        buses: s.buses,
        geqInstances: s.geqInstances.map((g) => ({ id: g.id, bands: g.bands, bypass: g.bypass, range: g.range })),
        crossover: s.crossover,
        master: s.master,
        outputs: (s.outputs ?? []).map((o) => ({
          id: o.id, source: o.source, gain: o.gain, mute: o.mute,
          delayMs: o.delayMs, invert: o.invert, hwDeviceId: o.hwDeviceId,
          chain: o.chain ?? [],
        })),
        intelligence: s.intelligence,
        broadcastDsp: s.broadcastDsp,
      },
    });
  }

  /** Hot per-channel apply (structural keys trigger the engine's rebuild path). */
  applyChannel(p: ChannelParams, _soloActive = false): void {
    if (this.lastSnapshot) {
      const idx = this.lastSnapshot.channels.findIndex((c) => c.id === p.id);
      if (idx >= 0) this.lastSnapshot.channels[idx] = p;
    }
    this.send({ v: 1, id: `c${this.nextId++}`, cmd: "applyChannel", channelId: p.id, channel: p });
  }

  /** Channel added — send full channels section so the engine creates the new slot. */
  addChannel(p: ChannelParams): void {
    const existing = this.lastSnapshot?.channels ?? [];
    const next = existing.some((c) => c.id === p.id)
      ? existing.map((c) => (c.id === p.id ? p : c))
      : [...existing, p];
    if (this.lastSnapshot) this.lastSnapshot.channels = next;
    this.send({
      v: 1, id: `ch${this.nextId++}`, cmd: "apply",
      config: { channels: next },
    });
  }

  /** Channel removed — channels section apply with the id dropped. */
  removeChannel(id: string): void {
    if (this.lastSnapshot) {
      this.lastSnapshot.channels = this.lastSnapshot.channels.filter((c) => c.id !== id);
    }
    this.send({ v: 1, id: `c${this.nextId++}`, cmd: "applyChannel", channelId: id, channel: null });
  }

  /** Sends bookkeeping now lives in the engine's rebuild path — kept for the
   *  store's call compatibility; parameters flow through applyChannel. */
  ensureSends(_p: ChannelParams, _busIds: string[]): void { /* engine-owned */ }

  /** Solo recomputation is engine-side (applyChannel composes mute/solo). */
  recomputeSolo(channels: ChannelParams[]): void {
    for (const c of channels) this.applyChannel(c);
  }

  /** Replace one GEQ instance, preserving the rest of the rack. */
  applyGeq(id: string, bands: number[], bypass: boolean, range?: 12 | 15): void {
    const rack = this.lastSnapshot?.geqInstances ?? [];
    const next = rack.some((g) => g.id === id)
      ? rack.map((g) => (g.id === id ? { ...g, bands: [...bands], bypass, range: range ?? g.range } : g))
      : [...rack, { id, bands: [...bands], bypass, range: range ?? 12 }];
    if (this.lastSnapshot) this.lastSnapshot.geqInstances = next;
    this.send({
      v: 1, id: `g${this.nextId++}`, cmd: "apply",
      config: { geqInstances: next },
    });
  }

  /** Update one bus while preserving all other buses in the engine config. */
  applyBus(p: BusParams): void {
    const existing = this.lastSnapshot?.buses ?? [];
    const next = existing.some((b) => b.id === p.id)
      ? existing.map((b) => (b.id === p.id ? p : b))
      : [...existing, p];
    if (this.lastSnapshot) this.lastSnapshot.buses = next;
    this.send({ v: 1, id: `b${this.nextId++}`, cmd: "apply", config: { buses: next } });
  }

  applyMaster(p: MasterParams): void {
    this.send({ v: 1, id: `m${this.nextId++}`, cmd: "apply", config: { master: p } });
  }

  applyBroadcastDsp(p: BroadcastDspParams): void {
    this.send({ v: 1, id: `bc${this.nextId++}`, cmd: "apply", config: { broadcastDsp: p } });
  }

  applyIntelligence(cfg: IntelligenceCfg): void {
    this.lastIntelligence = cfg;
    this.send({ v: 1, id: `i${this.nextId++}`, cmd: "apply", config: { intelligence: cfg } });
  }

  /** Crossover rebuild + params are one section apply (the engine diffs). */
  rebuildCrossover(x: CrossoverParams): void {
    this.applyCrossoverParams(x);
  }

  applyCrossoverParams(x: CrossoverParams): void {
    if (this.lastSnapshot) this.lastSnapshot.crossover = x;
    this.send({ v: 1, id: `x${this.nextId++}`, cmd: "apply", config: { crossover: x } });
  }

  syncOutputHardware(outputs: OutputHardwareCfg[]): void {
    if (this.lastSnapshot) this.lastSnapshot.outputs = outputs;
    this.send({
      v: 1, id: `o${this.nextId++}`, cmd: "apply",
      config: {
        outputs: outputs.map((o) => ({
          id: o.id, source: o.source, gain: o.gain, mute: o.mute,
          delayMs: o.delayMs, invert: o.invert, hwDeviceId: o.hwDeviceId,
          chain: o.chain ?? [],
        })),
      },
    });
  }

  /** Live inputs: bind every channel with source=live to its native endpoint. */
  async syncLiveInputs(channels: ChannelParams[]): Promise<void> {
    for (const c of channels) {
      if (c.source !== "live") continue;
      if (c.inputDeviceId) await this.assignLiveInput(c.id, c.inputDeviceId);
    }
  }

  /** endpoint format: "<deviceId>:in<N>" (N = 0; multi-channel picking is a
   *  DevicesWorkspace concern — the first input of the device is the default). */
  async assignLiveInput(channelId: string, deviceId: string): Promise<boolean> {
    const endpoint = deviceId.includes(":in") ? deviceId : `${deviceId}:in0`;
    const r = await this.request("assignInput", { channelId, endpoint });
    return r.ok;
  }

  async closeLiveInput(channelId: string): Promise<boolean> {
    const r = await this.request("assignInput", { channelId, endpoint: "" });
    return r.ok;
  }

  /** Upload a browser File to the daemon, then bind it to the channel. */
  async loadChannelFile(id: string, file: File): Promise<boolean> {
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const res = await fetch(this.httpUrl("/upload"), {
        method: "POST",
        headers: this.authHeaders(),
        body: form,
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { ok: boolean; path?: string; error?: string };
      if (!body.ok || !body.path) return false;
      const r = await this.request("loadFile", { channelId: id, path: body.path });
      return r.ok;
    } catch {
      return false;
    }
  }

  // ==========================================================================
  // Intelligence actions
  // ==========================================================================

  async applySuggestion(id: number): Promise<boolean> {
    const r = await this.request("applySuggestion", { id });
    return r.ok;
  }

  async dismissSuggestion(id: number): Promise<void> {
    await this.request("dismissSuggestion", { id });
  }

  async resetGuard(): Promise<void> {
    await this.request("resetGuard");
  }

  // ==========================================================================
  // Recording
  // ==========================================================================

  async startRecording(): Promise<boolean> {
    const r = await this.request("recordStart");
    return r.ok;
  }

  /** Stop and fetch the finalized WAV (the daemon records master-mix float32). */
  async stopRecording(): Promise<Blob | null> {
    const r = await this.request<{ path: string | null }>("recordStop");
    if (!r.ok || !r.result?.path) return null;
    try {
      const res = await fetch(this.httpUrl("/recording/latest"), {
        cache: "no-store",
        headers: this.authHeaders(),
      });
      if (!res.ok) return null;
      return await res.blob();
    } catch {
      return null;
    }
  }

  // ==========================================================================
  // OBS tap (the daemon is the bridge producer; the browser left the audio path)
  // ==========================================================================

  setObsTap(enabled: boolean): boolean {
    this.send({ v: 1, id: `t${this.nextId++}`, cmd: "setObsTap", on: enabled });
    return true;
  }

  getObsBridgeStatus(): ObsBridgeStatus {
    return this.obsLink;
  }

  // ==========================================================================
  // Telemetry getters (cached pushes; synchronous like the legacy analysers)
  // ==========================================================================

  private frame(): MeterFrame | null {
    return this.meters;
  }

  private chSlot(id: string): number {
    const chs = this.lastSnapshot?.channels ?? [];
    return chs.findIndex((c) => c.id === id);
  }

  private busSlot(id: string): number {
    const buses = this.lastSnapshot?.buses ?? [];
    return buses.findIndex((b) => b.id === id);
  }

  private outSlot(id: string): number {
    const outs = this.lastSnapshot?.outputs ?? [];
    return outs.findIndex((o) => o.id === id);
  }

  getChannelLevel(id: string): LevelSample {
    const f = this.frame();
    const s = this.chSlot(id);
    if (!f || s < 0 || s >= f.ch.length) return EMPTY;
    return { peak: f.ch[s][2], rms: f.ch[s][3] }; // post-fader out
  }

  getChannelInputLevel(id: string): LevelSample {
    const f = this.frame();
    const s = this.chSlot(id);
    if (!f || s < 0 || s >= f.ch.length) return EMPTY;
    return { peak: f.ch[s][0], rms: f.ch[s][1] };
  }

  getChannelDriveLevel(id: string): LevelSample {
    const f = this.frame();
    const s = this.chSlot(id);
    if (!f || s < 0 || s >= f.ch.length) return EMPTY;
    return { peak: f.ch[s][4], rms: f.ch[s][5] };
  }

  getChannelGr(id: string): number {
    const f = this.frame();
    const s = this.chSlot(id);
    if (!f || s < 0 || s >= f.ch.length) return 0;
    return f.ch[s][6];
  }

  getChannelClip(id: string): boolean {
    const f = this.frame();
    const s = this.chSlot(id);
    if (!f || s < 0 || s >= f.ch.length) return false;
    return f.ch[s][7] !== 0;
  }

  getBusLevel(id: string): LevelSample {
    const f = this.frame();
    const s = this.busSlot(id);
    if (!f || s < 0 || s >= f.bus.length) return EMPTY;
    return { peak: f.bus[s][0], rms: f.bus[s][1] };
  }

  getBandLevel(i: number): LevelSample {
    const f = this.frame();
    if (!f || i < 0 || i >= f.band.length) return EMPTY;
    return { peak: f.band[i][0], rms: f.band[i][1] };
  }

  getSubLevel(): LevelSample {
    const f = this.frame();
    if (!f || !f.sub) return EMPTY;
    return { peak: f.sub[0], rms: f.sub[1] };
  }

  getSubGr(): number {
    const f = this.frame();
    return f ? f.sub[2] : 0;
  }

  getMasterLevel(): LevelSample {
    const f = this.frame();
    if (!f) return EMPTY;
    return { peak: f.master[0], rms: f.master[1] };
  }

  getMasterLevelL(): LevelSample {
    const f = this.frame();
    if (!f) return EMPTY;
    return { peak: f.master[2], rms: f.master[3] };
  }

  getMasterLevelR(): LevelSample {
    const f = this.frame();
    if (!f) return EMPTY;
    return { peak: f.master[4], rms: f.master[5] };
  }

  getMasterGr(): number {
    const f = this.frame();
    return f ? f.master[6] : 0;
  }

  getOutputLevel(id: string): LevelSample {
    const f = this.frame();
    const s = this.outSlot(id);
    if (!f || s < 0 || s >= f.out.length) return EMPTY;
    return { peak: f.out[s][0], rms: f.out[s][1] };
  }

  getStreamLevel(): LevelSample {
    const f = this.frame();
    if (!f || !f.stream) return EMPTY;
    return { peak: f.stream[0], rms: f.stream[1] };
  }

  getRoomLufs(): number {
    return this.frame()?.roomLufs ?? -120;
  }

  getStreamLufs(): number {
    return this.frame()?.streamLufs ?? -120;
  }

  getRoomTruePeakDb(): number {
    return this.frame()?.roomTp ?? -120;
  }

  getStreamTruePeakDb(): number {
    return this.frame()?.streamTp ?? -120;
  }

  getSpectrum(post = true): Uint8Array | null {
    return post ? this.spectrumPost : this.spectrumPre;
  }

  getSpectrumBinHz(post = true): number {
    return post ? this.spectrumPostBinHz : this.spectrumPreBinHz;
  }

  getStats(): EngineStats {
    return (
      this.stats ?? {
        sampleRate: 0,
        baseLatencyMs: null,
        outputLatencyMs: null,
        state: "closed",
        nodeCount: 0,
        xruns: 0,
        callbackTotal: 0,
        stabilityPct: null,
      }
    );
  }

  getHealth(): Record<string, unknown> | null {
    return this.health;
  }

  getIntelligenceStatus(): IntelStatus {
    const st = this.intel as
      | (Omit<IntelStatus, "cfg"> & { cfg?: Partial<IntelligenceCfg> })
      | null;
    return {
      running: st?.running ?? false,
      cfg: { ...defaultIntelligence(), ...this.lastIntelligence, ...(st?.cfg ?? {}) },
      channels: st?.channels ?? [],
      master: st?.master ?? {
        rmsDb: -120, peakDb: -120, agcDb: 0, agcPhase: "idle", limiterGrDb: 0,
        stress: false, guardTrimDb: 0, clip: false, clipEvents10s: 0,
        bandEnergyDb: new Array(31).fill(-120), guardCuts: new Array(31).fill(0),
        strikes: new Array(31).fill(0), suggestions: [], suggestedMasterDb: 0,
      },
      lastEventTs: st?.lastEventTs ?? null,
    };
  }
}

let client: EngineClient | null = null;

/** The console-wide native engine proxy (was the Web Audio engine singleton). */
export function getEngine(): EngineClient {
  if (!client) client = new EngineClient();
  return client;
}
