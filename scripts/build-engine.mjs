#!/usr/bin/env node
/**
 * build-engine.mjs — builds the native engine + the engined daemon for
 * desktop packaging.
 *
 *   1. Configures and builds the C++ engine (CMake, Release). On Windows the
 *      DLL lands in engine/build/release/Release/ (MSVC multi-config); on
 *      Linux/macOS in engine/build/release/ (single-config).
 *   2. Compiles engined into a self-contained executable
 *      (bun build --compile) at engine/dist/engined[.exe].
 *   3. Copies the native library next to it — the Electron shell sets
 *      UDAC_ENGINE_LIB to that path when spawning the daemon, and
 *      electron-builder ships the whole engine/dist directory as
 *      extraResources.
 *
 * Usage: node scripts/build-engine.mjs [--no-cmake]   (--no-cmake: only the
 * daemon + copy, for iterating on the daemon with an existing engine build)
 */
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "engine");
const buildDir = join(engineDir, "build", "release");
const distDir = join(engineDir, "dist");

const runCmake = !process.argv.includes("--no-cmake");
const isWin = process.platform === "win32";

function log(step, msg) {
  console.log(`[build-engine] ${step}: ${msg}`);
}

// 1. Native engine (CMake Release).
if (runCmake) {
  log("cmake", `configuring ${buildDir}`);
  execSync(
    `cmake -S "${engineDir}" -B "${buildDir}" -DCMAKE_BUILD_TYPE=Release${isWin ? " -DUDAC_ENABLE_WASAPI=ON" : ""}`,
    { stdio: "inherit" }
  );
  log("cmake", "building");
  execSync(`cmake --build "${buildDir}" --config Release -j`, { stdio: "inherit" });
}

const libCandidates = isWin
  ? [join(buildDir, "Release", "udac_engine.dll"), join(buildDir, "udac_engine.dll")]
  : [join(buildDir, "libudac_engine.so")];
const lib = libCandidates.find((p) => existsSync(p));
if (!lib) {
  console.error(
    "[build-engine] native library not found — run without --no-cmake first " +
      `(looked for: ${libCandidates.join(", ")})`
  );
  process.exit(1);
}

// 2. engined daemon as a self-contained executable.
log("engined", "compiling (bun build --compile)");
execSync(`bun build "${join(root, "mini-services", "engined", "index.ts")}" --compile --outfile "${join(distDir, isWin ? "engined.exe" : "engined")}"`, {
  stdio: "inherit",
});

// 3. Ship the native library beside the daemon.
mkdirSync(distDir, { recursive: true });
cpSync(lib, join(distDir, isWin ? "udac_engine.dll" : "libudac_engine.so"));
log("dist", `engine library copied from ${lib}`);
log("done", distDir);
