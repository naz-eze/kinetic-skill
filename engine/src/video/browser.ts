import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { resolveInside, videoDir } from "./paths";

const RUNTIME_DIR = path.resolve(import.meta.dirname, "runtime");
/** three.js, served to section code at /three/ (the harness's import map names it "three"). */
const THREE_DIR = path.resolve(path.dirname(createRequire(import.meta.url).resolve("three")), "..");
/** The only parts of the three package a section may load: the library and its add-ons. */
const THREE_SERVED = ["build/", "examples/jsm/"];
export const ORIGIN = "https://kinetic.local";

const g = globalThis as unknown as { __kineticBrowser?: Promise<Browser> };

/**
 * Section code is written by outside agents (the hosted MCP), so the harness is locked down:
 * - no network but its own origin and Google Fonts (the runtime's loadFont); WebSockets, WebRTC and
 *   service workers are off. Blocked addresses come back as errors that tell the agent why.
 * - a renderer's JavaScript heap is capped (--max-old-space-size), so runaway memory crashes that
 *   page, not the machine.
 * - setup and each batch of frames have time limits (SETUP_TIMEOUT_MS, FRAMES_TIMEOUT_MS), so a
 *   loop that never ends fails in a minute or two instead of holding a worker until it's killed.
 */
const ALLOWED_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
const SETUP_TIMEOUT_MS = 90_000;
const FRAMES_TIMEOUT_MS = 90_000;
const blockedByContext = new WeakMap<BrowserContext, Set<string>>();

/** Removes what the route can't see: peer-to-peer connections. Runs in every frame before any page code. */
const NO_PEERS = `for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCRtpSender", "RTCRtpReceiver"]) { try { delete globalThis[k]; } catch {} try { Object.defineProperty(globalThis, k, { value: undefined, configurable: false, writable: false }); } catch {} }`;

function blockedErrors(context: BrowserContext): string[] {
  const blocked = [...(blockedByContext.get(context) ?? [])];
  if (!blocked.length) return [];
  return [
    `Section code can't reach the internet; blocked ${blocked.slice(0, 3).join(", ")}${blocked.length > 3 ? ` and ${blocked.length - 3} more` : ""}. Bring pictures in with prepare_image (or capture_article) and load them from /assets/; fonts come from the style's font or env.loadFont; three.js is imported as "three" and "three/addons/…", never from a CDN.`,
  ];
}

class Stopped extends Error {}

/** `work`, or an error saying what took too long. Closing the page ends whatever it was stuck on. */
async function limited<T>(page: Page, ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Stopped(`${what} took over ${Math.round(ms / 1000)} seconds and was stopped. Something in the code is too slow or never finishes (a loop that doesn't end, a promise that never resolves, a huge amount of drawing): fix it and try again.`));
      void page.close().catch(() => {});
    }, ms);
  });
  const crashed = (e: unknown) => {
    if (/crash/i.test(String((e as Error)?.message ?? e)))
      throw new Stopped(`${what} ran out of memory and was stopped (a page can use about 1.5 GB). Something in the code keeps growing: huge arrays, images or canvases made every frame, a cache that never empties. Fix it and try again.`);
    throw e;
  };
  try {
    return await Promise.race([work.catch(crashed), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Functions passed to page.evaluate are serialised from our compiled code. Some toolchains (esbuild
 * with keepNames, used by tsx) wrap them in a __name() helper that doesn't exist in the page.
 */
export const EVALUATE_SHIM = "globalThis.__name = globalThis.__name || ((fn) => fn);";

/**
 * WebGL for 3D sections. On a Mac the graphics card draws it (through Metal); elsewhere Chromium's
 * built-in software renderer does, which is slower but needs no drivers. The 2D canvas stays on the
 * CPU either way, so 2D sections draw exactly as they did before 3D existed.
 * KINETIC_GPU=off forces the software renderer.
 */
const GPU_ARGS =
  process.platform === "darwin" && process.env.KINETIC_GPU !== "off"
    ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--disable-accelerated-2d-canvas"]
    : [];

/** One shared headless Chromium for previews, renders and article captures. */
export function getBrowser(): Promise<Browser> {
  if (!g.__kineticBrowser) {
    g.__kineticBrowser = chromium
      .launch({ headless: true, args: [
          "--disable-dev-shm-usage",
          "--font-render-hinting=none",
          "--js-flags=--max-old-space-size=1536",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          "--dns-prefetch-disable",
          ...GPU_ARGS,
        ], })
      .then((b) => {
        b.on("disconnected", () => (g.__kineticBrowser = undefined));
        return b;
      });
    g.__kineticBrowser.catch(() => (g.__kineticBrowser = undefined));
  }
  return g.__kineticBrowser;
}

const TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".html": "text/html",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".glb": "model/gltf-binary",
  ".wasm": "application/wasm",
  ".hdr": "application/octet-stream",
};

/**
 * A fresh context whose https://kinetic.local origin is served from the project's video folder:
 *   /harness.*   → the Kinetic runtime
 *   /chunk/*     → the chunk being rendered
 *   /shared/*    → cross-chunk code the motion agent maintains
 *   /assets/*    → prepared images, captures and 3D models (/assets/models/)
 *   /three/*     → the three.js library and its add-ons
 * Each context gets its own renderer process, which lets renders run in parallel.
 */
export async function newHarnessContext(
  projectId: string,
  chunkId: string,
  config: { width: number; height: number },
): Promise<BrowserContext> {
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: config.width, height: config.height },
    deviceScaleFactor: 1,
    serviceWorkers: "block",
  });
  const root = videoDir(projectId);
  const blocked = new Set<string>();
  blockedByContext.set(context, blocked);
  // Routes registered later are tried first: our origin, then this catch-all for everything else.
  await context.route("**/*", (route) => {
    const req = route.request();
    let url: URL;
    try {
      url = new URL(req.url());
    } catch {
      return route.abort("blockedbyclient");
    }
    if (url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname) && req.method() === "GET") return route.continue();
    if (blocked.size < 50) blocked.add(`${url.protocol}//${url.host}${url.pathname.slice(0, 60)}`);
    return route.abort("blockedbyclient");
  });
  await context.routeWebSocket(/.*/, (ws) => {
    if (blocked.size < 50) blocked.add(ws.url().slice(0, 80));
    return ws.close({ code: 1008, reason: "No network in section code" });
  });
  await context.addInitScript(NO_PEERS);
  await context.addInitScript(EVALUATE_SHIM);
  await context.addInitScript((cfg) => {
    (window as unknown as { __KINETIC_CONFIG__: unknown }).__KINETIC_CONFIG__ = cfg;
  }, config);
  await context.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    let file: string;
    try {
      if (p === "/harness.html" || p === "/harness.js") file = path.join(RUNTIME_DIR, p.slice(1));
      else if (p.startsWith("/chunk/")) file = resolveInside(path.join(root, "chunks", chunkId), p.slice(7));
      else if (p.startsWith("/shared/")) file = resolveInside(path.join(root, "shared"), p.slice(8));
      else if (p.startsWith("/assets/")) file = resolveInside(path.join(root, "assets"), p.slice(8));
      else if (p.startsWith("/three/") && THREE_SERVED.some((d) => p.startsWith(`/three/${d}`))) file = resolveInside(THREE_DIR, p.slice(7));
      else return route.fulfill({ status: 404, body: `Not found: ${p}` });
      const body = await readFile(/*turbopackIgnore: true*/ file);
      return route.fulfill({
        status: 200,
        body,
        headers: { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" },
      });
    } catch {
      return route.fulfill({ status: 404, body: `Not found: ${p}` });
    }
  });
  return context;
}

/** Open the harness, wait for fonts and the chunk's setup(). Returns the page or the setup errors. */
export async function openHarness(context: BrowserContext): Promise<{ page: Page; errors: string[] }> {
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(e.stack ?? e.message));
  await page.goto(`${ORIGIN}/harness.html`, { waitUntil: "load", timeout: 60_000 });
  try {
    await limited(
      page,
      SETUP_TIMEOUT_MS,
      "The section's setup",
      (async () => {
        await page.waitForFunction(() => "__kinetic" in window, null, { timeout: 30_000 }).catch(() => {});
        await page.evaluate(() => (window as unknown as { __kinetic: { ready: () => Promise<boolean> } }).__kinetic.ready());
      })(),
    );
  } catch (e) {
    // Setup failed; the page's errors explain why, unless it ran out of time.
    if (e instanceof Stopped) throw new Error([e.message, ...blockedErrors(context)].join(" "));
  }
  const errors = await limited(
    page,
    15_000,
    "Reading the section's errors",
    page.evaluate(() => (window as unknown as { __kinetic?: { errors: () => string[] } }).__kinetic?.errors() ?? []),
  ).catch((e) => {
    if (e instanceof Stopped) throw e;
    return [] as string[];
  });
  return { page, errors: dedupe([...errors, ...consoleErrors.filter((e) => !e.includes("ERR_BLOCKED_BY_CLIENT")), ...blockedErrors(context)]) };
}

export async function harnessErrors(page: Page): Promise<string[]> {
  const errors = await page.evaluate(() => (window as unknown as { __kinetic: { errors: () => string[] } }).__kinetic.errors());
  return dedupe([...errors, ...blockedErrors(page.context())]);
}

export async function renderFrames(page: Page, times: number[]): Promise<Buffer[]> {
  const label = times.length === 1 ? `t=${times[0].toFixed(2)}s` : `t=${times[0].toFixed(2)}–${times[times.length - 1].toFixed(2)}s`;
  const urls = await limited(
    page,
    FRAMES_TIMEOUT_MS,
    `Drawing the frames at ${label}`,
    page.evaluate((ts) => (window as unknown as { __kinetic: { frames: (t: number[]) => string[] } }).__kinetic.frames(ts), times),
  );
  return urls.map((u) => Buffer.from(u.slice(u.indexOf(",") + 1), "base64"));
}

function dedupe(xs: string[]) {
  return [...new Set(xs)].slice(0, 20);
}

/** The chunk's sound cues as declared in its code (after setup). Malformed cues become harness errors. */
export async function readSoundCues(page: Page): Promise<Array<{ at: number; sound: string; volume: number }>> {
  return page.evaluate(() =>
    (window as unknown as { __kinetic: { sounds: () => Array<{ at: number; sound: string; volume: number }> } }).__kinetic.sounds(),
  );
}
