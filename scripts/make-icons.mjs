#!/usr/bin/env node
/**
 * UDAC ICON FACTORY — one canonical design, every surface.
 *
 * Renders the UDAC console mark (dark plate + five 31-band EQ faders over a
 * cyan baseline) into every format the system needs:
 *
 *   public/udac-icon.svg            canonical vector (web favicon + brand)
 *   public/logo.svg                 legacy path, same mark (consistency)
 *   public/favicon.ico              browser tab (16/32/48)
 *   public/apple-touch-icon.png     iOS home screen (180, opaque)
 *   public/icons/icon-*.png         PWA manifest (192/512 + maskable)
 *   desktop/build/icon.ico          Windows app + taskbar (16..256)
 *   desktop/build/icon.png          Electron store listing (512)
 *   desktop/build/installerIcon.ico NSIS installer
 *
 * Run:  bun scripts/make-icons.mjs   (sharp is a root dependency)
 */
import sharp from "sharp";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

// console palette — matches the running app
const AMBER_HI = "#ffc95e";
const AMBER_LO = "#d97f16";
const PLATE_HI = "#1c2230";
const PLATE_LO = "#0c0f15";
const PLATE_EDGE = "#39435a";
const CYAN = "#35d6e0";

/** five fader bars (a symmetric "loudness" EQ curve) + cyan baseline, centered on (0,0) */
function glyphSvg() {
  const heights = [96, 168, 240, 168, 96];
  const bars = heights
    .map((h, i) => {
      const x = -153 + i * 68;
      const y = 96 - h;
      const capY = y - 7;
      return `
      <rect x="${x}" y="${y}" width="34" height="${h}" rx="8" fill="url(#gBar)"/>
      <rect x="${x - 6}" y="${capY - 7}" width="46" height="14" rx="3" fill="#394252" stroke="#525d73" stroke-width="2"/>
      <rect x="${x + 4}" y="${capY - 2}" width="26" height="4" rx="2" fill="${AMBER_HI}"/>`;
    })
    .join("");
  return `${bars}
      <rect x="-160" y="104" width="320" height="10" rx="5" fill="${CYAN}" opacity="0.92"/>`;
}

/**
 * @param {{rx?: number, glyphScale?: number, fullBleed?: boolean}} opts
 *  rx          plate corner radius (default console-rounded)
 *  glyphScale  scale of the EQ glyph
 *  fullBleed   plate covers the full square (maskable / apple / installer)
 */
function iconSvg({ rx = 104, glyphScale = 1, fullBleed = false } = {}) {
  const plate = fullBleed
    ? { x: 0, y: 0, w: 512, h: 512, r: 0, sw: 0 }
    : { x: 24, y: 24, w: 464, h: 464, r: rx, sw: 10 };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="gPlate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${PLATE_HI}"/>
      <stop offset="1" stop-color="${PLATE_LO}"/>
    </linearGradient>
    <linearGradient id="gBar" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${AMBER_HI}"/>
      <stop offset="1" stop-color="${AMBER_LO}"/>
    </linearGradient>
  </defs>
  <rect x="${plate.x}" y="${plate.y}" width="${plate.w}" height="${plate.h}" rx="${plate.r}" fill="url(#gPlate)"${plate.sw ? ` stroke="${PLATE_EDGE}" stroke-width="${plate.sw}"` : ""}/>
  <rect x="${plate.x + 26}" y="${plate.y + 24}" width="${plate.w - 52}" height="${Math.round(plate.h * 0.26)}" rx="40" fill="#ffffff" opacity="0.035"/>
  <g transform="translate(256 250) scale(${glyphScale})">${glyphSvg()}
  </g>
</svg>`;
}

/** PNG-compressed .ico container (Vista+ supports PNG entries at every size). */
function pngsToIco(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(count, 4);
  const dir = [];
  let offset = 6 + 16 * count;
  for (const { size, data } of entries) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2); // palette
    e.writeUInt8(0, 3); // reserved
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    dir.push(e);
    offset += data.length;
  }
  return Buffer.concat([header, ...dir, ...entries.map((p) => p.data)]);
}

async function renderPng(svg, size) {
  // density makes librsvg rasterize natively at the target size (crisp edges)
  return sharp(Buffer.from(svg), { density: Math.round((72 * size) / 512) })
    .resize(size, size)
    .png()
    .toBuffer();
}

async function main() {
  const pub = join(root, "public");
  const icons = join(pub, "icons");
  const build = join(root, "desktop", "build");
  mkdirSync(icons, { recursive: true });
  mkdirSync(build, { recursive: true });

  const rounded = iconSvg();
  const maskable = iconSvg({ fullBleed: true, glyphScale: 0.66 });
  const apple = iconSvg({ fullBleed: true, glyphScale: 0.86 });

  // canonical vector + legacy path (identical mark — one identity everywhere)
  writeFileSync(join(pub, "udac-icon.svg"), rounded);
  writeFileSync(join(pub, "logo.svg"), rounded);

  // browser favicon
  const favEntries = [];
  for (const s of [16, 32, 48]) {
    favEntries.push({ size: s, data: await renderPng(rounded, s) });
  }
  writeFileSync(join(pub, "favicon.ico"), pngsToIco(favEntries));

  // PWA manifest icons
  await renderPng(rounded, 192).then((b) => writeFileSync(join(icons, "icon-192.png"), b));
  await renderPng(rounded, 512).then((b) => writeFileSync(join(icons, "icon-512.png"), b));
  await renderPng(maskable, 192).then((b) => writeFileSync(join(icons, "icon-maskable-192.png"), b));
  await renderPng(maskable, 512).then((b) => writeFileSync(join(icons, "icon-maskable-512.png"), b));

  // apple touch icon (opaque square)
  await renderPng(apple, 180).then((b) => writeFileSync(join(pub, "apple-touch-icon.png"), b));

  // windows / electron desktop icons
  const icoEntries = [];
  for (const s of [16, 24, 32, 48, 64, 128, 256]) {
    icoEntries.push({ size: s, data: await renderPng(rounded, s) });
  }
  const ico = pngsToIco(icoEntries);
  writeFileSync(join(build, "icon.ico"), ico);
  writeFileSync(join(build, "installerIcon.ico"), ico);
  await renderPng(rounded, 512).then((b) => writeFileSync(join(build, "icon.png"), b));
  // 256px standalone png for Linux/loops
  await renderPng(rounded, 256).then((b) => writeFileSync(join(build, "256x256.png"), b));

  console.log("UDAC icon set generated:");
  console.log("  public/udac-icon.svg, public/logo.svg, public/favicon.ico, public/apple-touch-icon.png");
  console.log("  public/icons/icon-{192,512}{,-maskable}.png");
  console.log("  desktop/build/{icon.ico,icon.png,installerIcon.ico,256x256.png}");
}

main().catch((err) => {
  console.error("icon generation failed:", err);
  process.exit(1);
});
