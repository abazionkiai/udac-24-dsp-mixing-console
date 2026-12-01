/**
 * MASTER SIGNAL GRAPH — the authoritative routing model
 *
 * Every workspace renders from this same graph: nodes, ports, validated
 * connections, forward and reverse signal traces. The graph is derived from
 * the console configuration (never stored twice), so a change made in any
 * workspace is reflected everywhere.
 */
import type { ConsoleConfig } from "@/lib/consoleTypes";
import { GEQ_BAND_FREQS } from "@/lib/engine/display";

export type GraphNodeType =
  | "source"
  | "channel"
  | "geq"
  | "bus"
  | "master"
  | "limiter"
  | "band"
  | "patch"
  | "output"
  | "monitor"
  | "record";

export interface GraphNode {
  id: string;
  type: GraphNodeType;
  label: string;
  sub: string;
  /** column index for left-to-right layout */
  col: number;
  muted?: boolean;
  active?: boolean;
  color?: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  /** gain in dB on this connection (-Infinity = inactive) */
  levelDb?: number;
  /** edge is an actual current signal path */
  active: boolean;
  label?: string;
}

export interface SignalGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const MAIN_BUS = "MAIN";

/** Derive the full graph from console configuration */
export function buildGraph(cfg: ConsoleConfig): SignalGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  // --- channels (col 0..1) ---
  for (const ch of cfg.channels) {
    const srcLabel =
      ch.source === "open"
        ? "open — inactive"
        : ch.source === "live"
          ? `live · ${ch.inputLabel ?? "hardware"}`
          : ch.source.toUpperCase();
    const diIn = ch.inputClass === "di" && ch.diOn;
    const diNote = diIn
      ? ` · DI ${ch.diType === "active" ? "ACTIVE" : "PASSIVE"}${ch.diLift !== false ? " LIFT" : " GND"}${ch.diPadDb ? ` −${ch.diPadDb}` : ""}${ch.diType === "passive" ? (ch.diLift !== false ? " · ISO −30dB" : " · IRON ISO −18dB") : ch.diLift !== false ? " · ISO −24dB" : ""}`
      : "";
    const humNote = ch.diHumTest ? " · ⚡ HUM TEST" : "";
    nodes.push({
      id: `ch:${ch.id}`,
      type: "channel",
      label: ch.name,
      sub: `${srcLabel}${diNote}${humNote}`,
      col: 0,
      muted: ch.mute,
      active: ch.source !== "open",
      color: ch.color,
    });
    if (ch.geqInstanceId) {
      const geq = cfg.geqInstances.find((g) => g.id === ch.geqInstanceId);
      edges.push({
        from: `ch:${ch.id}`,
        to: `geq:${ch.geqInstanceId}`,
        active: !geq?.bypass,
        label: "assign",
      });
    }
  }

  // --- GEQ instances (col 1) ---
  for (const g of cfg.geqInstances) {
    nodes.push({
      id: `geq:${g.id}`,
      type: "geq",
      label: g.name,
      sub: g.bypass ? "BYPASSED" : "31-band",
      col: 1,
      muted: g.bypass,
      active: !g.bypass,
    });
  }

  // --- buses (col 2) ---
  for (const bus of cfg.buses) {
    nodes.push({
      id: `bus:${bus.id}`,
      type: "bus",
      label: bus.id === MAIN_BUS ? "MAIN MIX" : bus.name,
      sub: bus.id === MAIN_BUS ? "stereo master" : "aux bus",
      col: 2,
      muted: bus.mute,
      active: true,
    });
    // channel → bus sends
    for (const ch of cfg.channels) {
      if (bus.id === MAIN_BUS) {
        const mainOn = ch.mainOn !== false;
        edges.push({
          from: ch.geqInstanceId ? `geq:${ch.geqInstanceId}` : `ch:${ch.id}`,
          to: `bus:MAIN`,
          levelDb: mainOn ? ch.fader : -Infinity,
          active: mainOn && !ch.mute && ch.fader > -60,
          label: !mainOn ? "OFF" : `${(ch.fader > -59.5 ? ch.fader.toFixed(1) : "-∞")} dB`,
        });
      } else {
        const sendOn = ch.sendOns?.[bus.id] !== false;
        const lvl = ch.sends[bus.id] ?? -60;
        edges.push({
          from: ch.geqInstanceId ? `geq:${ch.geqInstanceId}` : `ch:${ch.id}`,
          to: `bus:${bus.id}`,
          levelDb: sendOn ? lvl : -Infinity,
          active: sendOn && !ch.mute && lvl > -59.5,
          label: !sendOn ? "OFF" : `${lvl > -59.5 ? lvl.toFixed(1) : "-∞"} dB`,
        });
      }
    }
    // bus GEQ (AUX buses are independent mixes — they feed outputs patched to them, not mstr:in)
    if (bus.id !== MAIN_BUS && bus.geqInstanceId) {
      const busGeq = cfg.geqInstances.find((g) => g.id === bus.geqInstanceId);
      edges.push({
        from: `bus:${bus.id}`,
        to: `geq:${bus.geqInstanceId}`,
        active: !busGeq?.bypass,
        label: "bus EQ",
      });
    }
  }

  // --- master chain (col 3..4) ---
  nodes.push({ id: "mstr:in", type: "master", label: "MASTER", sub: "main sum", col: 3, active: true });
  edges.push({ from: "bus:MAIN", to: "mstr:in", active: true, label: "main" });
  const masterGeq = cfg.geqInstances.find((g) => g.id === cfg.master.masterGeqId);
  if (masterGeq) {
    edges.push({ from: "mstr:in", to: `geq:${masterGeq.id}`, active: !masterGeq.bypass, label: "master EQ" });
    edges.push({ from: `geq:${masterGeq.id}`, to: "lim:master", active: !masterGeq.bypass });
  } else {
    edges.push({ from: "mstr:in", to: "lim:master", active: true });
  }
  nodes.push({
    id: "lim:master",
    type: "limiter",
    label: "MASTER LIMITER",
    sub: cfg.master.limiterOn ? `ceiling ${cfg.master.limiterCeiling} dB` : "bypassed",
    col: 4,
    muted: !cfg.master.limiterOn,
    active: cfg.master.limiterOn,
  });
  if (!cfg.outputs.some((o) => o.id === MAIN_BUS)) {
    nodes.push({
      id: "out:MAIN",
      type: "master",
      label: "MAIN OUT",
      sub: `${cfg.master.outGain.toFixed(1)} dB`,
      col: 4,
      active: true,
    });
  }
  edges.push({ from: "lim:master", to: "out:MAIN", active: true });

  // --- crossover bands (col 5) ---
  const xsub = cfg.crossover.sub;
  const redirectHz = xsub?.enabled && xsub.redirect ? xsub.freq : null;
  const xoverInEq = cfg.crossover.inputEqId
    ? cfg.geqInstances.find((g) => g.id === cfg.crossover.inputEqId)
    : null;
  // the split feed's true origin: direct from MAIN out, or through the
  // operator's input-EQ patch (the physical "EQ → crossover" cable)
  const splitOrigin = xoverInEq ? `geq:${xoverInEq.id}` : "out:MAIN";
  if (xoverInEq) {
    edges.push({ from: "out:MAIN", to: `geq:${xoverInEq.id}`, active: !xoverInEq.bypass, label: "xover in" });
  }
  if (cfg.crossover.enabled) {
    for (let i = 0; i < cfg.crossover.ways; i++) {
      const lo = i === 0 ? (redirectHz ?? 20) : cfg.crossover.points[i - 1];
      const hi = i < cfg.crossover.ways - 1 ? cfg.crossover.points[i] : 20000;
      nodes.push({
        id: `band:${i}`,
        type: "band",
        label: `BAND ${i + 1}`,
        sub: `${lo >= 1000 ? (lo / 1000).toFixed(lo >= 10000 ? 0 : 1) + "k" : lo} – ${
          hi >= 1000 ? (hi / 1000).toFixed(hi >= 10000 ? 0 : 1) + "k" : hi
        } Hz${i === 0 && redirectHz ? " · redirected" : ""}`,
        col: 5,
        active: true,
      });
      edges.push({ from: splitOrigin, to: `band:${i}`, active: true, label: "split" });
    }
  }

  // --- subwoofer path (col 5, parallel to the N-way split) ---
  if (xsub?.enabled) {
    nodes.push({
      id: "band:sub",
      type: "band",
      label: "SUB",
      sub: `L+R · LP ${xsub.freq} Hz · ${xsub.redirect ? "redirect" : "parallel"}`,
      col: 5,
      active: true,
      color: "var(--console-red)",
    });
    edges.push({ from: splitOrigin, to: "band:sub", active: true, label: "sub feed" });
  }

  // --- patch-chain modules + outputs (col 6 / col 7) ---
  for (const out of cfg.outputs) {
    const src = resolveOutputSource(out.source, cfg);
    const modules = out.chain ?? [];
    if (modules.length && src) {
      let prev = src;
      for (const m of modules) {
        const nid = `pm:${out.id}:${m.id}`;
        const label =
          m.kind === "eq"
            ? (cfg.geqInstances.find((g) => g.id === m.eqId)?.name ?? "EQ")
            : m.kind.toUpperCase();
        const sub =
          m.kind === "delay"
            ? `${m.delayMs.toFixed(0)} ms`
            : m.kind === "gain"
              ? `${m.gainDb >= 0 ? "+" : ""}${m.gainDb.toFixed(1)} dB`
              : m.kind === "limiter"
                ? `thr ${m.thresholdDb.toFixed(0)} dB`
                : "31-band";
        nodes.push({
          id: nid,
          type: "patch",
          label,
          sub: `${sub}${m.bypass ? " · bypass" : ""}`,
          col: 6,
          active: !m.bypass,
          muted: m.bypass,
        });
        edges.push({ from: prev, to: nid, active: !m.bypass, levelDb: m.kind === "gain" ? m.gainDb : undefined });
        prev = nid;
      }
      nodes.push({
        id: `out:${out.id}`,
        type: "output",
        label: out.name,
        sub: out.mute ? "muted" : `${out.gain.toFixed(1)} dB`,
        col: 7,
        muted: out.mute,
        active: !out.mute,
      });
      edges.push({ from: prev, to: `out:${out.id}`, active: !out.mute, levelDb: out.gain });
    } else {
      nodes.push({
        id: `out:${out.id}`,
        type: "output",
        label: out.name,
        sub: out.mute ? "muted" : `${out.gain.toFixed(1)} dB`,
        col: 7,
        muted: out.mute,
        active: !out.mute,
      });
      if (src) edges.push({ from: src, to: `out:${out.id}`, active: !out.mute, levelDb: out.gain });
    }
  }

  // --- monitor + record (col 8) ---
  nodes.push({
    id: "sink:monitor",
    type: "monitor",
    label: "MONITOR",
    sub: cfg.master.monitorSource,
    col: 8,
    active: true,
  });
  const monSrc = resolveOutputSource(cfg.master.monitorSource, cfg);
  if (monSrc) edges.push({ from: monSrc, to: "sink:monitor", active: true, label: "listen" });
  nodes.push({ id: "sink:record", type: "record", label: "REC / STREAM", sub: "main tap", col: 8, active: true });
  edges.push({ from: "out:MAIN", to: "sink:record", active: true });

  return { nodes, edges };
}

function resolveOutputSource(source: string, cfg: ConsoleConfig): string | null {
  if (source === "SUB") return cfg.crossover.sub?.enabled ? "band:sub" : null;
  if (source.startsWith("BAND:")) {
    const i = parseInt(source.slice(5), 10);
    return i < cfg.crossover.ways ? `band:${i}` : null;
  }
  // THRU:chId — a DI box's parallel pre-DI jack patched to an output (the
  // digital equivalent of running a cable from the DI's THRU to the amp)
  if (source.startsWith("THRU:")) {
    const ch = cfg.channels.find((c) => c.id === source.slice(5));
    return ch && ch.inputClass === "di" && ch.diThruOn ? `ch:${ch.id}` : null;
  }
  if (source === MAIN_BUS) return "out:MAIN";
  const bus = cfg.buses.find((b) => b.id === source);
  if (bus) return bus.geqInstanceId ? `geq:${bus.geqInstanceId}` : `bus:${source}`;
  return null;
}

/** Downstream trace from a node (BFS over edges) */
export function forwardTrace(cfg: ConsoleConfig, nodeId: string): GraphNode[] {
  const g = buildGraph(cfg);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const visited = new Set<string>([nodeId]);
  const queue = [nodeId];
  const out: GraphNode[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of g.edges) {
      if (e.from === cur && !visited.has(e.to)) {
        visited.add(e.to);
        queue.push(e.to);
        const n = byId.get(e.to);
        if (n) out.push(n);
      }
    }
  }
  return out;
}

/** Upstream trace to a node (BFS over reversed edges) */
export function reverseTrace(cfg: ConsoleConfig, nodeId: string): GraphNode[] {
  const g = buildGraph(cfg);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const visited = new Set<string>([nodeId]);
  const queue = [nodeId];
  const out: GraphNode[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of g.edges) {
      if (e.to === cur && !visited.has(e.from)) {
        visited.add(e.from);
        queue.push(e.from);
        const n = byId.get(e.from);
        if (n) out.push(n);
      }
    }
  }
  return out;
}

/** Human readable path list between two points (all simple paths, capped) */
export function pathsBetween(cfg: ConsoleConfig, fromId: string, toId: string, cap = 24): string[][] {
  const g = buildGraph(cfg);
  const adj = new Map<string, string[]>();
  for (const e of g.edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }
  const results: string[][] = [];
  const walk = (cur: string, path: string[]) => {
    if (results.length >= cap) return;
    if (cur === toId) {
      results.push([...path]);
      return;
    }
    if (path.length > 12) return;
    for (const next of adj.get(cur) ?? []) {
      if (!path.includes(next)) walk(next, [...path, next]);
    }
  };
  walk(fromId, [fromId]);
  return results;
}

export { GEQ_BAND_FREQS };
