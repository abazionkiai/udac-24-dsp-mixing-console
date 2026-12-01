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
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "engine");
const buildDir = join(engineDir, "build", "release");
const distDir = join(engineDir, "dist");

const runCmake = !process.argv.includes("--no-cmake");
const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";
const libName = isWin ? "udac_engine.dll" : isMac ? "libudac_engine.dylib" : "libudac_engine.so";

function log(step, msg) {
  console.log(`[build-engine] ${step}: ${msg}`);
}

// 1. Native engine (CMake Release).
if (runCmake) {
  log("cmake", `configuring ${buildDir}`);
  const cmakeArgs = ["-S", engineDir, "-B", buildDir, "-DCMAKE_BUILD_TYPE=Release"];
  if (isWin) cmakeArgs.push("-DUDAC_ENABLE_WASAPI=ON");
  execFileSync("cmake", cmakeArgs, { stdio: "inherit" });
  log("cmake", "building");
  execFileSync("cmake", ["--build", buildDir, "--config", "Release", "-j"], { stdio: "inherit" });
}

const libCandidates = isWin
  ? [join(buildDir, "Release", libName), join(buildDir, libName)]
  : [join(buildDir, libName)];
const lib = libCandidates.find((p) => existsSync(p));
if (!lib) {
  console.error(
    "[build-engine] native library not found — run without --no-cmake first " +
      `(looked for: ${libCandidates.join(", ")})`
  );
  process.exit(1);
}

// 2. Ensure distDir exists BEFORE compiling engined (fresh checkouts lack it).
mkdirSync(distDir, { recursive: true });

// 3. engined daemon + obs-bridge as self-contained executables.
log("engined", "compiling (bun build --compile)");
execFileSync(
  "bun",
  [
    "build",
    join(root, "mini-services", "engined", "index.ts"),
    "--compile",
    "--outfile",
    join(distDir, isWin ? "engined.exe" : "engined"),
  ],
  { stdio: "inherit", shell: isWin }
);

const obsSrc = join(root, "mini-services", "obs-bridge", "index.ts");
if (existsSync(obsSrc)) {
  log("obs-bridge", "compiling (bun build --compile)");
  execFileSync(
    "bun",
    [
      "build",
      obsSrc,
      "--compile",
      "--outfile",
      join(distDir, isWin ? "obs-bridge.exe" : "obs-bridge"),
    ],
    { stdio: "inherit", shell: isWin }
  );
}

// 4. Ship the native library beside the daemon.
cpSync(lib, join(distDir, libName));
log("dist", `engine library copied from ${lib}`);
log("done", distDir);
