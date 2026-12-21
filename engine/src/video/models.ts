import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureVideoDirs, videoDir } from "./paths";

/**
 * 3D models for sections that draw with three.js (env.three()). A model is one self-contained .glb
 * file, copied into the project's assets/models/ folder so section code can load it from
 * /assets/models/…. What's inside it (parts, bones, animation clips, morph targets) is read here,
 * once, so the motion designer knows the names to use without opening the file.
 *
 * A creator's own library of models (a figure they reuse in every video) lives in ./kinetic/models/
 * or ~/.kinetic/models/; add-model finds a file there by name.
 */
export interface ModelAsset {
  /** Path to pass to stage.loadModel(), e.g. "/assets/models/figure-1a2b3c.glb". */
  path: string;
  subject: string;
  megabytes: number;
  triangles: number;
  /** Named parts that carry geometry, as three.js names them (scene.getObjectByName). */
  parts: string[];
  materials: string[];
  /** Bones of the first rig, as three.js names them. Empty for a model with no rig. */
  bones: string[];
  /** Animation clips stored in the file. */
  clips: Array<{ name: string; seconds: number }>;
  /** Morph targets (shape keys), by the part that has them. */
  morphs: Array<{ part: string; targets: string[] }>;
  /** Names more than one node has. three.js renames the later ones ("Hand_1"), so looking them up by name is unreliable. */
  clashes?: string[];
  sourceFile: string;
}

const manifestPath = (projectId: string) => path.join(videoDir(projectId), "assets", "models", "manifest.json");

export function readModelManifest(projectId: string): ModelAsset[] {
  const p = manifestPath(projectId);
  if (!existsSync(p)) return [];
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return [];
  }
}

const libraryDirs = () => [path.resolve("kinetic", "models"), path.join(os.homedir(), ".kinetic", "models")];

/** The .glb files in the creator's model library that add-model can take by name. */
export function libraryModels(): Array<{ name: string; file: string }> {
  const seen = new Set<string>();
  const out: Array<{ name: string; file: string }> = [];
  for (const dir of libraryDirs()) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      const name = f.replace(/\.glb$/i, "");
      if (!/\.glb$/i.test(f) || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, file: path.join(dir, f) });
    }
  }
  return out;
}

function resolveModel(fileOrName: string): string {
  const direct = path.resolve(fileOrName);
  if (existsSync(direct)) return direct;
  const wanted = fileOrName.replace(/\.glb$/i, "").toLowerCase();
  const inLibrary = libraryModels().find((m) => m.name.toLowerCase() === wanted);
  if (inLibrary) return inLibrary.file;
  const names = libraryModels().map((m) => m.name);
  throw new Error(
    `No model file "${fileOrName}"${names.length ? `. In your model library: ${names.join(", ")}` : `, and no model library yet (put .glb files in ${libraryDirs()[0]} or ${libraryDirs()[1]})`}.`,
  );
}

/** three.js renames nodes when it loads a file (PropertyBinding.sanitizeNodeName); match it. */
const threeName = (name: string) => name.replace(/\s/g, "_").replace(/[[\].:/]/g, "");

interface Gltf {
  nodes?: Array<{ name?: string; mesh?: number }>;
  meshes?: Array<{ name?: string; extras?: { targetNames?: string[] }; primitives: Array<{ attributes: Record<string, number>; indices?: number; mode?: number; targets?: unknown[] }> }>;
  materials?: Array<{ name?: string }>;
  skins?: Array<{ joints: number[] }>;
  accessors?: Array<{ count: number; max?: number[] }>;
  animations?: Array<{ name?: string; samplers: Array<{ input: number }> }>;
}

/** The JSON part of a binary glTF (.glb) file. */
function readGlb(buf: Buffer, file: string): Gltf {
  if (buf.length < 20 || buf.toString("latin1", 0, 4) !== "glTF") {
    throw new Error(`${path.basename(file)} is not a .glb file. Export the model as binary glTF (.glb, everything in one file): in Blender, File → Export → glTF 2.0 with format "glTF Binary".`);
  }
  if (buf.readUInt32LE(4) !== 2) throw new Error(`${path.basename(file)} is glTF version ${buf.readUInt32LE(4)}; the kit reads version 2.`);
  const length = buf.readUInt32LE(12);
  if (buf.readUInt32LE(16) !== 0x4e4f534a || 20 + length > buf.length) throw new Error(`${path.basename(file)} is damaged: its description could not be read.`);
  return JSON.parse(buf.toString("utf8", 20, 20 + length));
}

function describe(gltf: Gltf): Pick<ModelAsset, "triangles" | "parts" | "materials" | "bones" | "clips" | "morphs" | "clashes"> {
  const accessors = gltf.accessors ?? [];
  const nodes = gltf.nodes ?? [];
  const meshes = gltf.meshes ?? [];
  let triangles = 0;
  for (const m of meshes) {
    for (const prim of m.primitives) {
      if ((prim.mode ?? 4) !== 4) continue;
      const count = accessors[prim.indices ?? prim.attributes.POSITION]?.count ?? 0;
      triangles += Math.floor(count / 3);
    }
  }
  const withMesh = nodes.filter((n) => n.mesh !== undefined);
  const parts = [...new Set(withMesh.map((n) => threeName(n.name ?? meshes[n.mesh!]?.name ?? "")).filter(Boolean))];
  const morphs = withMesh
    .map((n) => ({ part: threeName(n.name ?? meshes[n.mesh!]?.name ?? ""), targets: meshes[n.mesh!]?.extras?.targetNames ?? [] }))
    .filter((m) => m.targets.length);
  const bones = (gltf.skins?.[0]?.joints ?? []).map((j) => threeName(nodes[j]?.name ?? "")).filter(Boolean);
  const clips = (gltf.animations ?? []).map((a, i) => ({
    name: a.name ?? `clip ${i}`,
    seconds: Math.round(Math.max(0, ...a.samplers.map((s) => accessors[s.input]?.max?.[0] ?? 0)) * 100) / 100,
  }));
  const materials = [...new Set((gltf.materials ?? []).map((m) => m.name ?? "").filter(Boolean))];
  const seen = new Set<string>();
  const clashes = new Set<string>();
  for (const n of nodes) {
    const name = threeName(n.name ?? "");
    if (!name) continue;
    if (seen.has(name)) clashes.add(name);
    seen.add(name);
  }
  return { triangles, parts, materials, bones, clips, morphs, ...(clashes.size ? { clashes: [...clashes] } : {}) };
}

/** Copy a .glb into the project and record what's inside it. */
export function addModel(projectId: string, fileOrName: string, subject?: string): ModelAsset {
  const file = resolveModel(fileOrName);
  const buf = readFileSync(file);
  if (buf.length > 150 * 1024 * 1024) throw new Error(`${path.basename(file)} is ${Math.round(buf.length / 1024 / 1024)} MB; models over 150 MB are too heavy to render with. Reduce its textures or polygon count.`);
  const info = describe(readGlb(buf, file));
  const label = subject ?? path.basename(file).replace(/\.glb$/i, "");
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "model";
  const name = `${slug}-${createHash("sha1").update(buf).digest("hex").slice(0, 6)}.glb`;
  const dir = path.join(ensureVideoDirs(projectId), "assets", "models");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), buf);
  const model: ModelAsset = { path: `/assets/models/${name}`, subject: label, megabytes: Math.round((buf.length / 1024 / 1024) * 10) / 10, ...info, sourceFile: file };
  // Adding the same file again (a regenerated or re-exported model) replaces the earlier copy.
  const all = readModelManifest(projectId);
  for (const old of all) if (old.sourceFile === file && old.path !== model.path) rmSync(path.join(videoDir(projectId), old.path), { force: true });
  const list = all.filter((m) => m.path !== model.path && m.sourceFile !== file);
  writeFileSync(manifestPath(projectId), JSON.stringify([...list, model], null, 2));
  return model;
}

const few = (xs: string[], n: number) => (xs.length > n ? `${xs.slice(0, n).join(", ")} and ${xs.length - n} more` : xs.join(", "));

export function describeModel(m: ModelAsset): string {
  const lines = [`${m.path}  "${m.subject}"  ${m.megabytes < 0.1 ? "under 0.1" : m.megabytes} MB, ${m.triangles.toLocaleString("en-US")} triangles`];
  if (m.parts.length) lines.push(`    parts: ${few(m.parts, 60)}`);
  if (m.materials.length) lines.push(`    materials: ${few(m.materials, 30)}`);
  lines.push(m.bones.length ? `    rig, ${m.bones.length} bones: ${few(m.bones, 90)}` : "    no rig (it can be moved, turned and scaled, not posed)");
  if (m.clips.length) lines.push(`    clips: ${m.clips.map((c) => `"${c.name}" ${c.seconds}s`).join(", ")}`);
  for (const mt of m.morphs) lines.push(`    morph targets on ${mt.part}: ${few(mt.targets, 40)}`);
  if (m.clashes?.length) lines.push(`    WARNING: more than one node is named ${few(m.clashes, 12)}. three.js renames the later ones ("${m.clashes[0]}_1"), so getObjectByName may return the wrong one: rename them in the model and add it again.`);
  return lines.join("\n");
}

/** What the motion designer is shown about the project's models. */
export function modelsReport(projectId: string): string {
  const models = readModelManifest(projectId);
  const lines = models.length
    ? ["Models in this project (load with stage.loadModel(path); also in env.models):", ...models.map((m) => "  " + describeModel(m))]
    : ["Models in this project: none. 3D here is built from three.js shapes, or from a model the creator adds."];
  const added = new Set(models.map((m) => m.sourceFile));
  const spare = libraryModels().filter((m) => !added.has(m.file));
  if (spare.length) lines.push("", `In the creator's model library, not in this project yet (kinetic add-model ${projectId} <name>): ${spare.map((m) => m.name).join(", ")}`);
  return lines.join("\n");
}
