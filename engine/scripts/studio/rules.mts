/**
 * Kinetic's own agent instructions, printed for Claude Code. The text comes straight from the app's
 * agent instruction files, so the kit always follows the same rules as kineticvideo.app; only a
 * short header maps the app's tools to studio commands. The script rules end with the script style
 * preferences (preferences/script-style.md, which you can replace with your own).
 */
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { motionInstructions } from "@/mastra/agents/motion-instructions";
import { producerInstructions } from "@/mastra/agents/producer-instructions";
import { storyboardInstructions } from "@/mastra/agents/storyboard-instructions";
import { readModelManifest } from "@/video/models";
import { fileIn } from "./store.mjs";
import { threeRules } from "./three-rules.mjs";

const CLI = "kinetic";

/** The parts of the producer's instructions about research and writing (the rest is about the app's UI). */
const SCRIPT_SECTIONS = [
  "## Format",
  "## Research",
  "## The first reply on a new topic",
  "## Shaping the plan",
  "## Writing the script",
  "## How the narration sounds",
  "## Revising",
];

function pick(text: string, headings: string[]): string {
  const parts = text.split(/\n(?=## )/);
  return headings
    .map((h) => {
      const part = parts.find((p) => p.startsWith(h + "\n"));
      if (!part) throw new Error(`The producer's instructions no longer have a "${h}" part; update SCRIPT_SECTIONS in scripts/studio/rules.mts.`);
      return part.trim();
    })
    .join("\n\n");
}

const scriptHeader = (id: string) => `# Kinetic's research and script rules (from the app's producer agent)

You are working in Claude Code, not the Kinetic app. Where these rules name the app's tools, use:
- webSearch → WebSearch; readSource → WebFetch on the source's URL.
- Sources: record every source you'll cite in kinetic/projects/${id}/sources.json as
  [{ "id": "s1", "title": "…", "publisher": "…", "date": "2026-10-01", "url": "…", "notes": "key facts and exact numbers", "images": ["https://…logo.png"] }].
  "Images on result pages are saved automatically": the pictures on every source's page are collected
  when you narrate (or with ${CLI} collect-images ${id}). saveAsset → put image URLs worth showing
  (logos, people, product shots) in that source's "images".
- writeScript / editScript → write or edit kinetic/projects/${id}/script.md: "# Title", "## Heading" lines (never spoken), and one paragraph per narration beat, with [[sN]] citations. Keep the "[bNN]" tag at the start of existing paragraphs when editing them; new paragraphs get one automatically.
- "The project context" → the project folder's files (project.json, sources.json, script.md).
The person you're working with is the creator.

`;

const motionHeader = (id: string) => `# Kinetic's motion design rules (from the app's motion agent)

You are working in Claude Code, not the Kinetic app. Where these rules name the app's tools, use:
- listFiles / readFile / writeFile / editFile → Glob, Read, Write and Edit on the section's folder
  (kinetic/projects/${id}/video/chunks/<section>/, which your code sees as /chunk/…) and the shared
  folder (kinetic/projects/${id}/video/shared/, seen as /shared/…). Images live in video/assets/ (/assets/…).
- getTimeline → ${CLI} timeline ${id} <section>
- previewFrames → ${CLI} preview ${id} <section> [t1 t2 …] (up to 12 times; none = 9 evenly spaced).
  It prints errors, warnings, the seam check and the sound cues, and the path of a contact sheet:
  ALWAYS Read that image and look at it critically. One time gives one large frame.
- listAssets → ${CLI} assets ${id} <section> [--query "…"] (prepared images, the sources cited in the
  section, and the pictures collected from the source pages, ranked for the section; start prints it).
- prepareAsset → ${CLI} prepare-image ${id} --asset <iN> (a collected picture) or --url <image url>, with
  --subject "…" [--kind logo|person|image]
- captureArticle → ${CLI} capture ${id} --url <url> --source <sN> [--highlight "exact sentence"]
- 3D models (only in projects that use 3D) → ${CLI} models ${id}
- listSounds → ${CLI} sounds ${id}; createSound → ${CLI} create-sound ${id} --name <name> --seconds <n> --description "…" (paid; only when nothing in the library fits)
- webSearch / readSource → WebSearch / WebFetch.
- "The brief attaches the frame" → the brief gives the handoff frame's file path: Read it to see it.
- Finishing: once the final preview is clean, render the section (${CLI} render ${id} <section>), then save
  your summary with ${CLI} summary ${id} <section> "…" and return the same summary.
Never run narrate, export or anything else that costs money beyond what your brief asks.

`;

const storyboardHeader = (id: string) => `# Kinetic's storyboard rules (from the app's storyboard agent)

You are working in Claude Code. Read the script (kinetic/projects/${id}/script.md), the sections
(${CLI} status ${id}) and the style (project.json). Then write a JSON file such as
kinetic/projects/${id}/storyboard.json:
  [{ "section": "sec02", "idea": "…", "opensWith": "…", "endsOn": "…" }, …]
covering every section that isn't made yet (and section 1 if it isn't either), and save it with
  ${CLI} storyboard ${id} kinetic/projects/${id}/storyboard.json
For a section right after one already made, base opensWith on that section's summary.

`;

/**
 * Script style preferences, added to the end of the script rules. The kit ships a default
 * (preferences/script-style.md); a script-style.md in ./kinetic/ or ~/.kinetic/ replaces it.
 */
function scriptPreferences(): string {
  const candidates = [
    path.resolve("kinetic", "script-style.md"),
    path.join(os.homedir(), ".kinetic", "script-style.md"),
    path.resolve(import.meta.dirname, "../../../preferences/script-style.md"),
  ];
  const file = candidates.find((f) => existsSync(f));
  return file ? "\n\n" + readFileSync(file, "utf8").trim() + "\n" : "";
}

/** A project draws in 3D once it says so ("threeD": true in project.json) or has a model added. */
export function usesThree(id: string): boolean {
  if (!/^[a-z0-9]+$/.test(id)) return false;
  try {
    if (existsSync(fileIn(id, "project.json")) && JSON.parse(readFileSync(fileIn(id, "project.json"), "utf8")).threeD === true) return true;
    return readModelManifest(id).length > 0;
  } catch {
    return false;
  }
}

export function rules(kind: string, id = "<project>"): string {
  if (kind === "motion") return motionHeader(id) + motionInstructions + (usesThree(id) ? threeRules : "");
  if (kind === "storyboard") return storyboardHeader(id) + storyboardInstructions;
  if (kind === "script") return scriptHeader(id) + pick(producerInstructions, SCRIPT_SECTIONS) + scriptPreferences();
  throw new Error('rules takes "script", "storyboard" or "motion".');
}
