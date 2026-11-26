#!/usr/bin/env node
/**
 * ANDROID LAUNCHER ICONS — one canonical UDAC mark, every density.
 *
 * Regenerates the Capacitor android template icons from the SAME source as
 * the web favicon / PWA icons / Windows app icon (public/icons/icon-512.png,
 * rendered by scripts/make-icons.mjs):
 *
 *   mipmap folders → ic_launcher.png + ic_launcher_round.png
 *                    legacy launcher (48/72/96/144/192)
 *   mipmap folders → ic_launcher_foreground.png
 *                    adaptive foreground at 108dp (108/162/216/324/432,
 *                    mark at the ~66% adaptive safe zone)
 *
 * Run from the repo root:  bun scripts/make-android-icons.mjs
 */
import sharp from "sharp";
import { mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(root, "public", "icons", "icon-512.png");
const RES = join(root, "mobile", "android", "app", "src", "main", "res");

if (!existsSync(SRC)) {
  console.error("[make-android-icons] source missing:", SRC, "— run `node scripts/make-icons.mjs` first");
  process.exit(1);
}

/** legacy launcher sizes per density */
const LEGACY = { "mipmap-mdpi": 48, "mipmap-hdpi": 72, "mipmap-xhdpi": 96, "mipmap-xxhdpi": 144, "mipmap-xxxhdpi": 192 };
/** adaptive foreground canvas (108dp) per density */
const FOREGROUND = { "mipmap-mdpi": 108, "mipmap-hdpi": 162, "mipmap-xhdpi": 216, "mipmap-xxhdpi": 324, "mipmap-xxxhdpi": 432 };

const SAFE = 0.66; // adaptive-icon safe zone — the mark stays whole after any mask

async function legacy(dir, size) {
  const out = join(RES, dir);
  mkdirSync(out, { recursive: true });
  await sharp(SRC).resize(size, size, { fit: "cover" }).png().toFile(join(out, "ic_launcher.png"));
  await sharp(SRC).resize(size, size, { fit: "cover" }).png().toFile(join(out, "ic_launcher_round.png"));
  console.log(`[make-android-icons] ${dir}: legacy ${size}x${size}`);
}

async function foreground(dir, canvas) {
  const out = join(RES, dir);
  mkdirSync(out, { recursive: true });
  const mark = Math.round(canvas * SAFE);
  const off = Math.round((canvas - mark) / 2);
  const markPng = await sharp(SRC).resize(mark, mark, { fit: "cover" }).png().toBuffer();
  await sharp({
    create: { width: canvas, height: canvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: markPng, left: off, top: off }])
    .png()
    .toFile(join(out, "ic_launcher_foreground.png"));
  console.log(`[make-android-icons] ${dir}: foreground ${canvas}x${canvas} (mark ${mark}px)`);
}

for (const [dir, size] of Object.entries(LEGACY)) await legacy(dir, size);
for (const [dir, canvas] of Object.entries(FOREGROUND)) await foreground(dir, canvas);

console.log("[make-android-icons] done — adaptive background color stays #0b0d11 (values/ic_launcher_background.xml)");

// ─── launch splash — dark plate, centered mark, never a white flash ──────
async function splash(dir, w, h) {
  const out = join(RES, dir);
  mkdirSync(out, { recursive: true });
  const mark = Math.round(Math.min(w, h) * 0.34);
  const offX = Math.round((w - mark) / 2);
  const offY = Math.round((h - mark) / 2);
  const markPng = await sharp(SRC).resize(mark, mark, { fit: "cover" }).png().toBuffer();
  await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0x0b, g: 0x0d, b: 0x11, alpha: 1 } } })
    .composite([{ input: markPng, left: offX, top: offY }])
    .png()
    .toFile(join(out, "splash.png"));
  console.log(`[make-android-icons] ${dir}: splash ${w}x${h}`);
}

const SPLASH = {
  drawable: [480, 320],
  "drawable-mdpi": [320, 480], "drawable-hdpi": [480, 800], "drawable-xhdpi": [640, 960],
  "drawable-xxhdpi": [960, 1440], "drawable-xxxhdpi": [1280, 1920],
  "drawable-land-mdpi": [480, 320], "drawable-land-hdpi": [800, 480], "drawable-land-xhdpi": [1280, 720],
  "drawable-land-xxhdpi": [1920, 1080], "drawable-land-xxxhdpi": [2560, 1440],
  "drawable-port-mdpi": [320, 480], "drawable-port-hdpi": [480, 800], "drawable-port-xhdpi": [640, 960],
  "drawable-port-xxhdpi": [960, 1440], "drawable-port-xxxhdpi": [1280, 1920],
};
for (const [dir, [w, h]] of Object.entries(SPLASH)) await splash(dir, w, h);
