"use client";
/**
 * OBS STUDIO WEBSOCKET v5 CLIENT — direct control & telemetry link to OBS
 * Studio running on the operator's machine (default ws://127.0.0.1:4455).
 *
 * Implements the full obs-websocket 5.x handshake:
 *   op 0 Hello (+ SHA-256 challenge/salt auth) → op 1 Identify
 *   → op 2 Identified → op 5 Events + op 7 Request responses.
 *
 * Exposes: scene switching (program + preview), stream / record transport,
 * studio mode, transitions, the live OBS audio input mixer (volume / mute /
 * A/V sync offset) and streaming telemetry (bitrate, dropped frames, CPU,
 * FPS, timecode). Auto-reconnects with capped backoff while armed.
 *
 * Volatile telemetry lives ONLY here (never in the Zustand store) — the
 * workspace persists just the durable slice (URL, monitor mode, designated
 * input) so a 24/7 stream does not thrash the scene/persistence layer.
 */

export interface ObsServerHello {
  obsWebSocketVersion: string;
  rpcVersion: number;
  authentication?: { challenge: string; salt: string };
}

export interface ObsStreamTelemetry {
  streaming: boolean;
  recording: boolean;
  bitrateKbps: number;
  droppedFrames: number;
  totalFrames: number;
  cpuUsagePct: number;
  fps: number;
  outputTimecode: string;
}

export interface ObsAudioInput {
  inputName: string;
  inputKind: string;
  muted: boolean;
  volumeDb: number;
  /** A/V sync offset currently applied in OBS (ms) */
  syncOffsetMs: number;
}

export interface ObsConnectionState {
  connected: boolean;
  connecting: boolean;
  authRequired: boolean;
  error: string | null;
  activeScene: string;
  previewScene: string;
  studioModeEnabled: boolean;
  scenes: string[];
  audioInputs: ObsAudioInput[];
  telemetry: ObsStreamTelemetry;
}

type StateListener = (state: ObsConnectionState) => void;

const LS_URL = "udac_obs_ws_url";
const LS_PASSWORD = "udac_obs_ws_password";

const MAX_RECONNECT = 6;
const POLL_MS = 1800;
/** eventSubscriptions: General(1)+Config(2)+Scenes(4)+Inputs(16)+Outputs(64) */
const EVENT_SUBS = 87;

function initialScenes(): string[] {
  return ["Pre-Service Loop", "Full Band Wide", "Pulpit Close-Up", "Scripture + Slides"];
}

class ObsWebSocketService {
  private ws: WebSocket | null = null;
  private url = "ws://127.0.0.1:4455";
  private password = "";
  private pending = new Map<string, { resolve: (d: unknown) => void; reject: (e: Error) => void }>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private armed = false;
  private listeners = new Set<StateListener>();

  private state: ObsConnectionState = {
    connected: false,
    connecting: false,
    authRequired: false,
    error: null,
    activeScene: initialScenes()[0],
    previewScene: initialScenes()[1],
    studioModeEnabled: false,
    scenes: initialScenes(),
    audioInputs: [],
    telemetry: {
      streaming: false,
      recording: false,
      bitrateKbps: 0,
      droppedFrames: 0,
      totalFrames: 0,
      cpuUsagePct: 0,
      fps: 0,
      outputTimecode: "00:00:00",
    },
  };

  constructor() {
    if (typeof window === "undefined") return;
    try {
      const u = window.localStorage.getItem(LS_URL);
      if (u) this.url = u;
      // Never persist OBS WebSocket password to disk (localStorage); keep in
      // sessionStorage only and purge any legacy localStorage entry.
      const legacy = window.localStorage.getItem(LS_PASSWORD);
      if (legacy !== null) {
        window.localStorage.removeItem(LS_PASSWORD);
      }
      const p = window.sessionStorage.getItem(LS_PASSWORD);
      if (p !== null) this.password = p;
    } catch {
      /* storage unavailable */
    }
  }

  getState(): ObsConnectionState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const l of this.listeners) l(this.state);
  }

  private update(patch: Partial<ObsConnectionState>) {
    this.state = { ...this.state, ...patch };
    this.notify();
  }

  private updateTelemetry(patch: Partial<ObsStreamTelemetry>) {
    this.state = { ...this.state, telemetry: { ...this.state.telemetry, ...patch } };
    this.notify();
  }

  getConfig(): { url: string; password: string } {
    return { url: this.url, password: this.password };
  }

  setConfig(url: string, password?: string) {
    this.url = url.trim() || "ws://127.0.0.1:4455";
    if (password !== undefined) this.password = password;
    try {
      window.localStorage.setItem(LS_URL, this.url);
      window.localStorage.removeItem(LS_PASSWORD);
      if (this.password) {
        window.sessionStorage.setItem(LS_PASSWORD, this.password);
      } else {
        window.sessionStorage.removeItem(LS_PASSWORD);
      }
    } catch {
      /* ignore */
    }
  }

  // ---- connection lifecycle -------------------------------------------------

  connect(url?: string, password?: string) {
    if (url || password !== undefined) this.setConfig(url || this.url, password);
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.clearTimers();
    this.armed = true;
    this.update({ connecting: true, error: null });

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch (err) {
      this.handleDisconnect(`Invalid WebSocket URL: ${this.url} (${String(err)})`);
      return;
    }
    this.ws = socket;

    const guard = window.setTimeout(() => {
      if (socket.readyState !== WebSocket.OPEN) {
        socket.close();
        this.handleDisconnect("Connection timeout — OBS Studio did not answer on the WebSocket port.");
      }
    }, 3500);

    socket.onopen = () => window.clearTimeout(guard);
    socket.onmessage = (evt) => {
      try {
        const payload = JSON.parse(evt.data as string) as { op: number; d: unknown };
        void this.handleMessage(payload);
      } catch {
        /* malformed frame — ignore */
      }
    };
    socket.onerror = () => window.clearTimeout(guard);
    socket.onclose = (evt) => {
      window.clearTimeout(guard);
      let reason = "Connection closed.";
      if (evt.code === 4008) {
        reason = "Authentication failed — verify the OBS WebSocket password.";
        this.update({ authRequired: true });
      } else if (evt.code === 4005) {
        reason = "OBS requires authentication — enter the OBS WebSocket password.";
        this.update({ authRequired: true });
      } else if (evt.code === 1006) {
        reason = `OBS Studio not reachable at ${this.url} — is it running with WebSocket enabled (Tools → WebSocket Server Settings)?`;
      }
      this.handleDisconnect(reason);
    };
  }

  disconnect() {
    this.armed = false;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, "Operator disconnect");
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.update({ connected: false, connecting: false, error: null });
    this.updateTelemetry({ streaming: false, recording: false, bitrateKbps: 0, fps: 0, cpuUsagePct: 0 });
  }

  private handleDisconnect(errorMsg: string) {
    this.ws = null;
    this.clearTimers();
    this.update({ connected: false, connecting: false, error: errorMsg });
    this.updateTelemetry({ streaming: false, recording: false, bitrateKbps: 0 });
    if (this.armed && this.reconnectAttempts < MAX_RECONNECT) {
      this.reconnectAttempts++;
      const delay = Math.min(10_000, 1500 * this.reconnectAttempts);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    }
  }

  private clearTimers() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  // ---- protocol -------------------------------------------------------------

  private async handleMessage(msg: { op: number; d: unknown }) {
    const { op, d } = msg;
    if (op === 0) {
      await this.handleHello(d as ObsServerHello);
    } else if (op === 2) {
      this.reconnectAttempts = 0;
      this.update({ connected: true, connecting: false, authRequired: false, error: null });
      await this.syncAll();
      if (!this.pollTimer) {
        this.pollTimer = setInterval(() => {
          if (this.state.connected) {
            void this.syncStreamStatus();
            void this.syncStats();
          }
        }, POLL_MS);
      }
    } else if (op === 5) {
      this.handleEvent(d as { eventType?: string; eventData?: Record<string, unknown> });
    } else if (op === 7) {
      const { requestId, requestStatus, responseData } = d as {
        requestId: string;
        requestStatus?: { result?: boolean; comment?: string };
        responseData?: unknown;
      };
      const p = this.pending.get(requestId);
      if (p) {
        this.pending.delete(requestId);
        if (requestStatus?.result) p.resolve(responseData);
        else p.reject(new Error(requestStatus?.comment || "OBS rejected the request"));
      }
    }
  }

  private async handleHello(hello: ObsServerHello) {
    let authResponse: string | undefined;
    if (hello.authentication) {
      this.update({ authRequired: true });
      if (!this.password) {
        this.armed = false;
        this.handleDisconnect("OBS WebSocket requires a password — enter it above and reconnect.");
        return;
      }
      authResponse = await this.authResponse(this.password, hello.authentication.salt, hello.authentication.challenge);
    }
    this.send(1, { rpcVersion: 1, eventSubscriptions: EVENT_SUBS, ...(authResponse ? { authentication: authResponse } : {}) });
  }

  /**
   * obs-websocket v5 standard challenge/response:
   *   secret      = base64( sha256( password + salt ) )
   *   authResponse = base64( sha256( secret + challenge ) )
   */
  private async authResponse(password: string, salt: string, challenge: string): Promise<string> {
    const enc = new TextEncoder();
    const b64 = (buf: ArrayBuffer): string => {
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    };
    const secret = b64(await crypto.subtle.digest("SHA-256", enc.encode(password + salt)));
    return b64(await crypto.subtle.digest("SHA-256", enc.encode(secret + challenge)));
  }

  private send(op: number, d: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }));
  }

  request<T>(requestType: string, requestData?: Record<string, unknown>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("OBS Studio is not connected."));
        return;
      }
      const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      this.pending.set(requestId, { resolve: resolve as (d: unknown) => void, reject });
      this.send(6, { requestType, requestId, requestData: requestData ?? {} });
      setTimeout(() => {
        if (this.pending.has(requestId)) {
          this.pending.delete(requestId);
          reject(new Error(`OBS request ${requestType} timed out.`));
        }
      }, 4000);
    });
  }

  private handleEvent(evt: { eventType?: string; eventData?: Record<string, unknown> }) {
    const type = evt.eventType ?? "";
    const data = evt.eventData ?? {};
    if (type === "CurrentProgramSceneChanged" && typeof data.sceneName === "string") {
      this.update({ activeScene: data.sceneName });
    } else if (type === "CurrentPreviewSceneChanged" && typeof data.sceneName === "string") {
      this.update({ previewScene: data.sceneName });
    } else if (type === "SceneListChanged" || type === "SceneCreated" || type === "SceneRemoved") {
      void this.syncSceneList();
    } else if (type === "StudioModeStateChanged" && typeof data.studioModeEnabled === "boolean") {
      this.update({ studioModeEnabled: data.studioModeEnabled });
    } else if (type === "StreamStateChanged") {
      this.updateTelemetry({ streaming: Boolean(data.outputActive) });
    } else if (type === "RecordStateChanged") {
      this.updateTelemetry({ recording: Boolean(data.outputActive) });
    } else if (type === "InputMuteStateChanged" || type === "InputVolumeChanged" || type === "InputListChanged") {
      void this.syncAudioInputs();
    }
  }

  // ---- state sync -----------------------------------------------------------

  async syncAll() {
    await Promise.allSettled([
      this.syncSceneList(),
      this.syncStreamStatus(),
      this.syncRecordStatus(),
      this.syncStudioMode(),
      this.syncAudioInputs(),
      this.syncStats(),
    ]);
  }

  async syncSceneList() {
    try {
      const data = await this.request<{
        currentProgramSceneName: string;
        scenes: Array<{ sceneName: string }>;
      }>("GetSceneList");
      if (Array.isArray(data.scenes)) {
        const names = data.scenes.map((s) => s.sceneName);
        this.update({
          scenes: names.length > 0 ? names : this.state.scenes,
          activeScene: data.currentProgramSceneName || this.state.activeScene,
        });
      }
    } catch {
      /* transient */
    }
  }

  async syncStreamStatus() {
    try {
      const st = await this.request<{
        outputActive: boolean;
        outputTimecode: string;
        outputBytes: number;
        outputSkippedFrames: number;
        outputTotalFrames: number;
      }>("GetStreamStatus");
      const kbps =
        st.outputActive && st.outputTotalFrames > 0
          ? Math.round((st.outputBytes * 8) / 1000 / Math.max(1, st.outputTotalFrames / 30))
          : 0;
      this.updateTelemetry({
        streaming: st.outputActive,
        outputTimecode: st.outputTimecode || "00:00:00",
        droppedFrames: st.outputSkippedFrames || 0,
        totalFrames: st.outputTotalFrames || 0,
        bitrateKbps: kbps,
      });
    } catch {
      /* stream output idle */
    }
  }

  async syncStats() {
    try {
      const stats = await this.request<{ cpuUsage: number; activeFps: number }>("GetStats");
      this.updateTelemetry({
        cpuUsagePct: Math.round(stats.cpuUsage || 0),
        fps: Math.round(stats.activeFps || 0),
      });
    } catch {
      /* ignore */
    }
  }

  async syncRecordStatus() {
    try {
      const rec = await this.request<{ outputActive: boolean }>("GetRecordStatus");
      this.updateTelemetry({ recording: Boolean(rec.outputActive) });
    } catch {
      /* ignore */
    }
  }

  async syncStudioMode() {
    try {
      const res = await this.request<{ studioModeEnabled: boolean }>("GetStudioModeEnabled");
      const enabled = Boolean(res.studioModeEnabled);
      let preview = this.state.previewScene;
      if (enabled) {
        try {
          const p = await this.request<{ currentPreviewSceneName: string }>("GetCurrentPreviewScene");
          if (p.currentPreviewSceneName) preview = p.currentPreviewSceneName;
        } catch {
          /* preview unsupported */
        }
      }
      this.update({ studioModeEnabled: enabled, previewScene: preview });
    } catch {
      /* ignore */
    }
  }

  async syncAudioInputs() {
    try {
      const list = await this.request<{ inputs: Array<{ inputName: string; inputKind: string }> }>("GetInputList");
      if (!Array.isArray(list.inputs)) return;
      const audio: ObsAudioInput[] = [];
      for (const inp of list.inputs) {
        try {
          const [vol, mute, sync] = await Promise.all([
            this.request<{ inputVolumeDb: number }>("GetInputVolume", { inputName: inp.inputName }),
            this.request<{ inputMuted: boolean }>("GetInputMute", { inputName: inp.inputName }),
            this.request<{ inputAudioSyncOffset: number }>("GetInputAudioSyncOffset", { inputName: inp.inputName }),
          ]);
          audio.push({
            inputName: inp.inputName,
            inputKind: inp.inputKind,
            muted: Boolean(mute.inputMuted),
            volumeDb: typeof vol.inputVolumeDb === "number" ? Number(vol.inputVolumeDb.toFixed(1)) : 0,
            syncOffsetMs: typeof sync.inputAudioSyncOffset === "number" ? sync.inputAudioSyncOffset : 0,
          });
        } catch {
          /* non-audio source (image/color) — GetInputVolume throws */
        }
      }
      this.update({ audioInputs: audio });
    } catch {
      /* ignore */
    }
  }

  // ---- control API ----------------------------------------------------------

  async setProgramScene(sceneName: string): Promise<boolean> {
    try {
      await this.request("SetCurrentProgramScene", { sceneName });
      this.update({ activeScene: sceneName });
      return true;
    } catch {
      return false;
    }
  }

  async setPreviewScene(sceneName: string): Promise<boolean> {
    try {
      await this.request("SetCurrentPreviewScene", { sceneName });
      this.update({ previewScene: sceneName });
      return true;
    } catch {
      return false;
    }
  }

  async startStream(): Promise<boolean> {
    try {
      await this.request("StartStream");
      this.updateTelemetry({ streaming: true });
      return true;
    } catch {
      return false;
    }
  }

  async stopStream(): Promise<boolean> {
    try {
      await this.request("StopStream");
      this.updateTelemetry({ streaming: false, bitrateKbps: 0 });
      return true;
    } catch {
      return false;
    }
  }

  async toggleStream(): Promise<boolean> {
    return this.state.telemetry.streaming ? this.stopStream() : this.startStream();
  }

  async toggleRecord(): Promise<boolean> {
    try {
      const res = await this.request<{ outputActive: boolean }>("ToggleRecord");
      this.updateTelemetry({ recording: Boolean(res?.outputActive) });
      return true;
    } catch {
      return false;
    }
  }

  async toggleStudioMode(): Promise<boolean> {
    try {
      const next = !this.state.studioModeEnabled;
      await this.request("SetStudioModeEnabled", { studioModeEnabled: next });
      this.update({ studioModeEnabled: next });
      if (next) await this.syncStudioMode();
      return true;
    } catch {
      return false;
    }
  }

  async triggerTransition(): Promise<boolean> {
    try {
      await this.request("TriggerStudioModeTransition");
      await this.syncSceneList();
      return true;
    } catch {
      return false;
    }
  }

  async setInputMute(inputName: string, muted: boolean): Promise<boolean> {
    try {
      await this.request("SetInputMute", { inputName, inputMuted: muted });
      this.update({
        audioInputs: this.state.audioInputs.map((a) => (a.inputName === inputName ? { ...a, muted } : a)),
      });
      return true;
    } catch {
      return false;
    }
  }

  async setInputVolumeDb(inputName: string, volumeDb: number): Promise<boolean> {
    try {
      await this.request("SetInputVolume", { inputName, inputVolumeDb: volumeDb });
      this.update({
        audioInputs: this.state.audioInputs.map((a) => (a.inputName === inputName ? { ...a, volumeDb } : a)),
      });
      return true;
    } catch {
      return false;
    }
  }

  async setInputAudioSyncOffset(inputName: string, offsetMs: number): Promise<boolean> {
    try {
      await this.request("SetInputAudioSyncOffset", { inputName, inputAudioSyncOffset: Math.round(offsetMs) });
      this.update({
        audioInputs: this.state.audioInputs.map((a) =>
          a.inputName === inputName ? { ...a, syncOffsetMs: Math.round(offsetMs) } : a
        ),
      });
      return true;
    } catch {
      return false;
    }
  }
}

export const obsWsService = new ObsWebSocketService();
