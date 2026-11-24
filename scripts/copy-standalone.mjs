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

console.log("[copy-standalone] standalone server ready: .next/standalone/server.js");
