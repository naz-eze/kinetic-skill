// Kinetic Canvas runtime. Loaded inside headless Chromium at https://kinetic.local/harness.html.
// It hosts one chunk module (agent-written) and renders frames on demand as a pure function of time.
// This file is plain browser JavaScript and is served as-is; it is never bundled.

const config = window.__KINETIC_CONFIG__;
const errors = [];
const pushError = (msg) => {
  if (errors.length < 50) errors.push(String(msg));
};
window.addEventListener("error", (e) => pushError(e.error?.stack || e.message));
window.addEventListener("unhandledrejection", (e) => pushError(e.reason?.stack || e.reason));

const canvas = document.getElementById("c");
canvas.width = config.width;
canvas.height = config.height;
const ctx = canvas.getContext("2d", { alpha: false });

function mulberry32(seed) {
  let a = typeof seed === "number" ? seed : hashString(String(seed));
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const imageCache = new Map();
function loadImage(src) {
  if (/^https?:\/\//.test(src) && !src.startsWith(location.origin)) {
    return Promise.reject(
      new Error(`loadImage("${src}"): remote images would taint the canvas. Use the prepareAsset tool and load its local path.`),
    );
  }
  const url = new URL(src.replace(/^\.?\/?/, "/"), location.origin).href;
  if (!imageCache.has(url)) {
    imageCache.set(
      url,
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`Could not load image ${src}`));
        img.src = url;
      }),
    );
  }
  return imageCache.get(url);
}

const loadedFonts = new Set();
async function loadFont(family, weights = [300, 400, 500, 600, 700, 800, 900]) {
  const key = `${family}:${weights.join(",")}`;
  if (loadedFonts.has(key)) return;
  loadedFonts.add(key);
  const fam = family.trim().replace(/ /g, "+");
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${fam}:wght@${weights.join(";")}&display=block`;
  await new Promise((resolve) => {
    link.onload = resolve;
    link.onerror = () => {
      pushError(`Font "${family}" could not be loaded from Google Fonts`);
      resolve();
    };
    document.head.appendChild(link);
  });
  await Promise.all(
    weights.flatMap((w) => [document.fonts.load(`${w} 64px "${family}"`), document.fonts.load(`italic ${w} 64px "${family}"`)]),
  ).catch(() => {});
}

/** A path inside this project (/assets/…, /chunk/…, /shared/…), or an error saying why not. */
function localUrl(src, what) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith(location.origin)) {
    throw new Error(`${what}("${src}"): section code has no internet. Load a local path such as /assets/models/….`);
  }
  return new URL(src.replace(/^\.?\/?/, "/"), location.origin).href;
}

/**
 * 3D for a section: one three.js WebGL renderer on its own transparent canvas, drawn onto the 2D
 * frame by draw(). three.js loads only when a section asks for this, so 2D sections pay nothing.
 * Every call returns the same stage (a page gets one renderer); options count on the first call.
 */
let stagePromise = null;
function three(options = {}) {
  stagePromise ??= (async () => {
    const THREE = await import("three");
    const scale = Math.min(2, Math.max(0.5, Number(options.scale) || 1));
    const layer = document.createElement("canvas");
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: layer,
        antialias: options.antialias !== false,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
    } catch (e) {
      throw new Error(`env.three(): WebGL could not start on this computer (${e?.message || e}).`);
    }
    renderer.setPixelRatio(1);
    renderer.setSize(Math.round(config.width * scale), Math.round(config.height * scale), false);
    renderer.setClearColor(0x000000, 0);
    layer.addEventListener("webglcontextlost", () => pushError("The 3D renderer lost its WebGL context (too much GPU memory: smaller textures, fewer render targets)."));

    const models = new Map();
    let loaderPromise = null;
    const loader = () =>
      (loaderPromise ??= (async () => {
        const [{ GLTFLoader }, { DRACOLoader }, { MeshoptDecoder }] = await Promise.all([
          import("three/addons/loaders/GLTFLoader.js"),
          import("three/addons/loaders/DRACOLoader.js"),
          import("three/addons/libs/meshopt_decoder.module.js"),
        ]);
        const draco = new DRACOLoader().setDecoderPath("/three/examples/jsm/libs/draco/gltf/");
        return new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
      })());
    let roomTexture = null;
    const v = new THREE.Vector3();

    return {
      THREE,
      renderer,
      canvas: layer,
      /** Render the scene and lay it over what the 2D context has drawn so far. */
      draw(ctx2d, scene, camera) {
        renderer.render(scene, camera);
        ctx2d.drawImage(layer, 0, 0, config.width, config.height);
      },
      /** Lay the 3D canvas over the frame after rendering it yourself (an EffectComposer, several passes). */
      blit(ctx2d) {
        ctx2d.drawImage(layer, 0, 0, config.width, config.height);
      },
      /**
       * Where a 3D point lands in the frame, in canvas pixels, for pinning 2D labels and lines to
       * the scene. `point` is a Vector3 in world space, or an Object3D (its world position).
       */
      project(point, camera) {
        if (point.isObject3D) point.getWorldPosition(v);
        else v.copy(point);
        camera.updateMatrixWorld();
        v.project(camera);
        return { x: (v.x * 0.5 + 0.5) * config.width, y: (-v.y * 0.5 + 0.5) * config.height, visible: v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 };
      },
      /** Load a .glb from /assets/models/. Each call gives a fresh copy of the file's { scene, animations }. */
      async loadModel(src) {
        const url = localUrl(src, "loadModel");
        if (!models.has(url)) {
          models.set(
            url,
            fetch(url).then(async (res) => {
              if (!res.ok) throw new Error(`loadModel("${src}"): no such file. Models are listed in env.models; add one with the add-model command.`);
              return res.arrayBuffer();
            }),
          );
        }
        const [buffer, gltfLoader] = await Promise.all([models.get(url), loader()]);
        const gltf = await gltfLoader.parseAsync(buffer.slice(0), url.slice(0, url.lastIndexOf("/") + 1));
        // three.js decides whether a rigged part is in view from the pose of the first frame it
        // drew. Frames here are drawn in any order, so a posed limb would vanish in a close-up.
        gltf.scene.traverse((o) => {
          if (o.isSkinnedMesh) o.frustumCulled = false;
        });
        return gltf;
      },
      /** A soft, neutral studio to light and reflect in: scene.environment = await stage.environment(). */
      async environment() {
        if (!roomTexture) {
          const { RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js");
          const pmrem = new THREE.PMREMGenerator(renderer);
          roomTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
          pmrem.dispose();
        }
        return roomTexture;
      },
    };
  })();
  return stagePromise;
}

// Timeline lookups so motion can key off narration instead of hard-coded seconds.
const timeline = config.timeline;
const segById = new Map(timeline.segments.map((s) => [s.id, s]));
const env = {
  width: config.width,
  height: config.height,
  fps: config.fps,
  duration: config.duration,
  style: config.style,
  timeline,
  assets: config.assets,
  models: config.models ?? [],
  random: mulberry32,
  loadImage,
  loadFont,
  three,
  segment(id) {
    const s = segById.get(id);
    if (!s) throw new Error(`Unknown segment ${id}. Segments in this chunk: ${[...segById.keys()].join(", ")}`);
    return s;
  },
  word(segmentId, index) {
    const s = env.segment(segmentId);
    const w = s.words[index < 0 ? s.words.length + index : index];
    if (!w) throw new Error(`Segment ${segmentId} has ${s.words.length} words; no word ${index}`);
    return w;
  },
  /** First word in the segment (at or after `from`) whose text contains `match`, case-insensitive. */
  findWord(segmentId, match, from = 0) {
    const s = env.segment(segmentId);
    const m = match.toLowerCase();
    const w = s.words.find((w) => w.index >= from && w.text.toLowerCase().includes(m));
    if (!w) throw new Error(`No word containing "${match}" in segment ${segmentId}: "${s.text}"`);
    return w;
  },
};

let mod = null;
const ready = (async () => {
  await loadFont(config.style.font);
  await document.fonts.ready;
  const imported = await import(config.entry);
  mod = imported.default ?? imported;
  if (typeof mod.render !== "function") throw new Error("main.js must export default { setup?, render(ctx, t, env) }");
  if (typeof mod.setup === "function") await mod.setup(env);
  await document.fonts.ready;
})().catch((e) => {
  pushError(e?.stack || e);
  throw e;
});

function resetContext() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "none";
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.setLineDash([]);
  ctx.textAlign = "start";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = config.style.colors.background;
  ctx.fillRect(0, 0, config.width, config.height);
}

function renderAt(t) {
  resetContext();
  try {
    ctx.save();
    mod.render(ctx, t, env);
    ctx.restore();
  } catch (e) {
    pushError(`render(t=${t.toFixed(3)}): ${e?.stack || e}`);
  }
}

window.__kinetic = {
  ready: () => ready.then(() => true),
  errors: () => errors.slice(),
  /**
   * Render frames for the given times; returns JPEG data URLs. A module may export
   * `prepare(t, env)` to load what frame t needs first (e.g. one frame of a screen recording);
   * render itself stays synchronous and pure in t.
   */
  async frames(times, quality = 0.93) {
    const out = [];
    for (const t of times) {
      if (typeof mod?.prepare === "function") {
        try {
          await mod.prepare(t, env);
        } catch (e) {
          pushError(`prepare(t=${t.toFixed(3)}): ${e?.stack || e}`);
        }
      }
      renderAt(t);
      out.push(canvas.toDataURL("image/jpeg", quality));
    }
    return out;
  },
  /** The chunk's sound cues: `sounds` on the module, an array or a function of env. */
  sounds() {
    const decl = mod?.sounds;
    if (!decl) return [];
    let list;
    try {
      list = typeof decl === "function" ? decl(env) : decl;
    } catch (e) {
      pushError(`sounds(env): ${e?.stack || e}`);
      return [];
    }
    if (!Array.isArray(list)) {
      pushError("sounds must be an array (or a function of env returning one) of { at, sound, volume? }");
      return [];
    }
    const cues = [];
    list.forEach((c, i) => {
      if (!c || typeof c.sound !== "string" || !Number.isFinite(c.at)) {
        pushError(`sounds[${i}] must look like { at: seconds, sound: "id", volume?: 0–1.5 }`);
        return;
      }
      const cue = { at: c.at, sound: c.sound, volume: Number.isFinite(c.volume) ? c.volume : 1 };
      if (Number.isFinite(c.duration) && c.duration > 0) cue.duration = c.duration;
      cues.push(cue);
    });
    return cues;
  },
};
