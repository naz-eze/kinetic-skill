#!/usr/bin/env node
/**
 * Builds the rigged, stylised mannequins in kinetic/models/: figure.glb (men's bodybuilding) and one
 * figure-<division>.glb for each other build in figure.js.
 *
 *   node kinetic/models/src/generate.mjs                  figure.glb only
 *   node kinetic/models/src/generate.mjs mens-physique    one build (names: BUILDS in figure.js)
 *   node kinetic/models/src/generate.mjs all              every build
 *   FIGURE_OUT=<folder> …                                 write somewhere else (for trying things out)
 *
 * The figure is built in a headless Chromium page (three.js from this repo's node_modules) by
 * figure.js, exported with GLTFExporter and written here. No other tools are needed.
 */
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const THREE_DIR = path.resolve(path.dirname(require.resolve("three")), "..");
const outDir = path.resolve(process.env.FIGURE_OUT ?? path.join(here, ".."));
const want = process.argv[2] ?? "bodybuilding";
const ORIGIN = "https://figure.local";

const html = `<!doctype html><html><head><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script></head><body></body></html>`;

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  page.on("console", (m) => console.log(m.text()));
  page.on("pageerror", (e) => console.error("PAGE ERROR:", e.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const p = decodeURIComponent(new URL(route.request().url()).pathname);
    try {
      if (p === "/") return route.fulfill({ contentType: "text/html", body: html });
      const file = p.startsWith("/three/") ? path.join(THREE_DIR, p.slice(7)) : path.join(here, p.slice(1));
      return route.fulfill({ contentType: "text/javascript", body: await readFile(file) });
    } catch {
      return route.fulfill({ status: 404, body: "not found" });
    }
  });
  await page.goto(ORIGIN + "/");
  const names = await page.evaluate(async () => Object.keys((await import("/figure.js")).BUILDS));
  if (want !== "all" && !names.includes(want)) throw new Error(`no build "${want}" (have: ${names.join(", ")}, or "all")`);
  for (const name of want === "all" ? names : [want]) {
    console.log(`\n── ${name}`);
    const res = await page.evaluate(async (n) => (await import("/figure.js")).buildFigure(n), name);
    const out = path.join(outDir, res.file + ".glb");
    const bytes = Buffer.from(res.base64, "base64");
    await writeFile(out, bytes);
    console.log(`${out}\n${(bytes.length / 1024 / 1024).toFixed(2)} MB, ${res.triangles.toLocaleString("en-US")} triangles, ${res.parts.length} parts, ${res.bones.length} bones`);
    console.log(`bounds x ${res.bounds.min[0].toFixed(3)}..${res.bounds.max[0].toFixed(3)}  y ${res.bounds.min[1].toFixed(3)}..${res.bounds.max[1].toFixed(3)}  z ${res.bounds.min[2].toFixed(3)}..${res.bounds.max[2].toFixed(3)}`);
    if (process.env.FIGURE_VERBOSE) for (const p of res.parts) console.log(`  ${p.name.padEnd(12)} ${String(p.triangles).padStart(6)} tris`);
  }
} finally {
  await browser.close();
}
