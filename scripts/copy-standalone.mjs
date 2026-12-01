#!/usr/bin/env node
/**
 * Cross-platform post-build step for the desktop bundle.
 * `next build` (with output: standalone) produces .next/standalone without
 * static assets — this script copies .next/static and public into it, the
 * same way the root "build" script does with cp, but works on Windows too.
 *
 * Run AFTER `next build`:  node scripts/copy-standalone.mjs
 * (the root script `build:desktop` chains both.)
 */
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const standalone = join(root, ".next", "standalone");

if (!existsSync(standalone)) {
  console.error("[copy-standalone] .next/standalone not found — run `next build` first");
  process.exit(1);
}

const staticSrc = join(root, ".next", "static");
const staticDst = join(standalone, ".next", "static");
mkdirSync(join(standalone, ".next"), { recursive: true });
cpSync(staticSrc, staticDst, { recursive: true });
console.log(`[copy-standalone] ${staticSrc} -> ${staticDst}`);

const publicSrc = join(root, "public");
const publicDst = join(standalone, "public");
cpSync(publicSrc, publicDst, { recursive: true });
console.log(`[copy-standalone] ${publicSrc} -> ${publicDst}`);

// ── remote-hub bundle ───────────────────────────────────────────────────────
// The phone remote-control broker ships with the desktop app as ONE
// self-contained Node file (bun build --target=node bundles socket.io).
// The Electron shell spawns it with ELECTRON_RUN_AS_NODE so the packaged exe
// needs no system Node/bun installed.
const hubSrc = join(root, "mini-services", "remote-hub", "index.ts");
const hubDstDir = join(standalone, "remote-hub");
if (existsSync(hubSrc)) {
  mkdirSync(hubDstDir, { recursive: true });
  // bun build bundles socket.io into one plain-Node CommonJS file so Electron's
  // embedded Node 20 (ELECTRON_RUN_AS_NODE=1) executes it without needing
  // "type":"module" in .next/standalone/package.json.
  const r = spawnSync("bun", [
    "build", hubSrc, "--target=node", "--format=cjs", "--outfile", join(hubDstDir, "hub.js"),
  ], { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status === 0) {
    console.log(`[copy-standalone] remote-hub bundled -> ${join(hubDstDir, "hub.js")}`);
  } else {
    console.error("[copy-standalone] remote-hub bundling FAILED (phone remote will not ship) — is bun installed?");
    process.exit(1);
  }
}

// ── console-sync bundle ────────────────────────────────────────────────────
const syncSrc = join(root, "mini-services", "console-sync", "index.ts");
const syncDstDir = join(standalone, "console-sync");
if (existsSync(syncSrc)) {
  mkdirSync(syncDstDir, { recursive: true });
  const r = spawnSync("bun", [
    "build", syncSrc, "--target=node", "--format=cjs", "--outfile", join(syncDstDir, "sync.js"),
  ], { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status === 0) {
    console.log(`[copy-standalone] console-sync bundled -> ${join(syncDstDir, "sync.js")}`);
  } else {
    console.error("[copy-standalone] console-sync bundling FAILED — is bun installed?");
    process.exit(1);
  }
}

console.log("[copy-standalone] standalone server ready: .next/standalone/server.js");
