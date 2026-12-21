/**
 * The brief a section designer works from. It mirrors Kinetic's motion brief (src/video/brief.ts)
 * section for section; when that file's wording changes, change this one to match.
 */
import type { Chunk } from "@/db/schema";
import { FORMAT_LABEL, FORMAT_SIZE } from "@/lib/video-format";
import { readAssetManifest } from "@/video/assets";
import { readModelManifest } from "@/video/models";
import { lastFrame, type Handoff } from "@/video/handoff";
import { VIDEO } from "@/video/paths";
import { formatTime } from "@/video/plan";
import { soundLevel } from "@/video/sfx";
import { toSpoken } from "@/video/spoken";
import { DEFAULT_STYLE, type ChunkTimeline } from "@/video/timeline";
import {
  getDirections,
  getNarration,
  getProject,
  getScript,
  getSections,
  getSources,
  workspace,
  type Section,
} from "./store.mjs";

export interface BriefOptions {
  mode: "create" | "revise" | "transition";
  /** Notes for a new section, or the creator's feedback for a revision. */
  direction?: string;
  focusSegmentIds?: string[];
  edges?: "opening" | "both";
  parallel?: boolean;
}

/** Narration timing for one section, in section-relative seconds (as chunkTimeline). */
export function sectionTimeline(id: string, section: Section): ChunkTimeline {
  const narration = getNarration(id);
  if (!narration) throw new Error("No narration yet: run narrate first.");
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return {
    segments: narration.segments
      .filter((s) => section.segmentIds.includes(s.segmentId))
      .map((s) => ({
        id: s.segmentId,
        text: s.spokenText,
        start: r(s.start - section.start),
        end: r(s.end - section.start),
        words: s.words.map((w, index) => ({ index, text: w.text, start: r(s.start + w.start - section.start), end: r(s.start + w.end - section.start) })),
      })),
  };
}

/** What the render harness gets (as harnessConfig). */
export function sectionConfig(id: string, section: Section) {
  const project = getProject(id);
  const { width, height } = FORMAT_SIZE[project.format];
  return {
    entry: "/chunk/main.js",
    width,
    height,
    fps: VIDEO.fps,
    duration: Math.round((section.end - section.start) * 1000) / 1000,
    style: project.style ?? DEFAULT_STYLE,
    timeline: sectionTimeline(id, section),
    assets: readAssetManifest(id) as unknown[],
    models: readModelManifest(id) as unknown[],
  };
}

/** The previous section's last frame, which this section opens from. */
export async function handoffFor(id: string, previous: Section | undefined): Promise<Handoff | null> {
  if (!previous?.videoPath) return null;
  return lastFrame(id, previous as unknown as Chunk).catch(() => null);
}

export async function buildBrief(id: string, sectionId: string, opts: BriefOptions): Promise<{ text: string; handoff: Handoff | null }> {
  const project = getProject(id);
  const script = getScript(id);
  const sections = getSections(id);
  const chunk = sections.find((s) => s.id === sectionId);
  if (!chunk) throw new Error(`No section "${sectionId}".`);
  const style = project.style ?? DEFAULT_STYLE;
  const format = project.format;
  const { width, height } = FORMAT_SIZE[format];
  const timeline = sectionTimeline(id, chunk);
  const sources = getSources(id);
  const directions = getDirections(id);
  const creatorImages = readAssetManifest(id).filter((a) => a.kind === "upload");
  const segs = script?.segments ?? [];
  const inChunk = segs.filter((s) => chunk.segmentIds.includes(s.id));
  const cited = new Set(inChunk.flatMap((s) => s.sourceIds));
  const headingFor = (segId: string) => {
    const i = segs.findIndex((s) => s.id === segId);
    for (let j = i - 1; j >= 0; j--) if (segs[j].kind === "heading") return segs[j].text;
    return null;
  };
  const ws = workspace(id);

  const earlier = sections.filter((c) => c.index < chunk.index && c.summary);
  const previousChunk = sections.find((c) => c.index === chunk.index - 1);
  const isLast = chunk.index === sections.length - 1;
  const handoff = await handoffFor(id, previousChunk);
  const projectDirections = directions.filter((d) => !d.sectionId);
  const chunkDirections = directions.filter((d) => d.sectionId === chunk.id);

  const lines = [
    `# ${{ create: "New section", revise: "Revise section", transition: "Transition pass for section" }[opts.mode]} ${chunk.index + 1} of ${sections.length} for "${script?.title || project.title}"`,
    `Section id ${chunk.id}. Covers ${formatTime(chunk.start)}–${formatTime(chunk.end)} of the full video; duration ${(chunk.end - chunk.start).toFixed(2)}s (section-relative t runs from 0).`,
    `Its files: ${ws}/chunks/${chunk.id}/ (main.js is the entry; served to the harness as /chunk/…). Shared code: ${ws}/shared/ (/shared/…). Images: ${ws}/assets/ (/assets/…).`,
    ``,
    `## Format`,
    `${FORMAT_LABEL[format]}. The canvas is ${width}x${height}.${format === "vertical" ? " Follow the rules for vertical videos in your instructions." : ""}`,
    ``,
    `## Style`,
    `Vibe: ${style.vibe}. Font: ${style.font}. Colors: background ${style.colors.background}, text ${style.colors.text}, accent ${style.colors.accent}${style.colors.secondary ? `, secondary ${style.colors.secondary}` : ""}.`,
    style.notes ? `Creator's notes on the look: ${style.notes}` : "",
    {
      off: "Sound effects: off. Declare no sounds (remove any existing cues).",
      subtle: "Sound effects: subtle. Sparse, tasteful cues on clear visual events.",
      punchy: "Sound effects: punchy. Lively cues on most cuts and arrivals.",
    }[soundLevel(style)],
    ``,
    `## Narration in this section`,
    ...timeline.segments.map((s) => {
      const heading = headingFor(s.id);
      const src = segs.find((x) => x.id === s.id)?.sourceIds ?? [];
      return `- [${s.id}] ${s.start.toFixed(2)}–${s.end.toFixed(2)}s${heading ? ` (section: ${heading})` : ""}${src.length ? ` (sources: ${src.join(", ")})` : ""}\n  "${s.text}"`;
    }),
    `Word-level timing is in env.timeline (or run: kinetic timeline ${id} ${chunk.id}).`,
    ``,
    `## Sources cited here`,
    ...sources.filter((s) => cited.has(s.id)).map((s) => `- ${s.id}: ${s.title} | ${s.publisher ?? ""} | ${s.date ?? "undated"} | ${s.url}${s.images?.length ? `\n  images: ${s.images.join(" ")}` : ""}${s.notes ? `\n  notes: ${s.notes}` : ""}`),
    cited.size ? "" : "None.",
    ``,
    `## Creative direction from the creator (follow these)`,
    ...(projectDirections.length ? projectDirections.map((d) => `- ${d.note}`) : ["- None yet."]),
    ...(chunkDirections.length ? [`For this section specifically:`, ...chunkDirections.map((d) => `- ${d.note}`)] : []),
    ...(creatorImages.length
      ? [
          ``,
          `## The creator's images`,
          `Their own images, already prepared. Show one only where the direction above or the notes below ask for it. Look at it (Read the file) before designing around it.`,
          ...creatorImages.map((a) => `- ${a.path} (${a.width}x${a.height}): "${a.subject ?? "image"}"${a.caption ? ` (${a.caption.slice(0, 200)})` : ""}`),
        ]
      : []),
    ``,
    `## Earlier sections (match their visual language)`,
    ...(earlier.length
      ? earlier.map((c) => `- Section ${c.index + 1} (${formatTime(c.start)}–${formatTime(c.end)}, files under ${ws}/chunks/${c.id}/): ${c.summary}`)
      : ["- This is the first section. It establishes the visual language for the whole video, so make it count, and put reusable pieces in /shared/."]),
  ];

  const outlined = sections.filter((c) => c.storyboard);
  if (opts.mode === "create" && chunk.storyboard) {
    lines.push(
      ``,
      `## Storyboard`,
      `An outline of the video's sections, so they don't repeat each other's ideas:`,
      ...outlined.map((c) => `- Section ${c.index + 1}${c.id === chunk.id ? " (this one)" : ""}: ${c.storyboard!.idea}`),
      `For this section: idea: ${chunk.storyboard.idea}`,
      `- Opens with: ${chunk.storyboard.opensWith}`,
      `- Ends on: ${chunk.storyboard.endsOn}`,
      `Treat it as direction: the narration timing, the creator's directions and the continuity rules below come first, and you design everything in detail. Land your ending on what it describes, because the next section is planned to open from it. Don't borrow another section's main idea.`,
    );
  }
  if (opts.parallel) {
    lines.push(
      ``,
      `## Made in parallel`,
      `Other sections are being made at the same time as this one. /shared/ is read-only while they are: import from it freely, but put any new helpers in this section's own files. Never edit another section's files.`,
    );
  }

  const firstWord = timeline.segments[0]?.words[0]?.start ?? 0.5;
  const lastSpoken = timeline.segments.at(-1)?.end ?? chunk.end - chunk.start;
  const duration = chunk.end - chunk.start;
  const prevSegs = previousChunk ? segs.filter((s) => previousChunk.segmentIds.includes(s.id) && s.kind === "narration") : [];
  const plainText = (t: string) => toSpoken(t).spoken;
  lines.push(``, `## Continuity: this is one film`, `The viewer never sees sections. They watch one continuous video, and this section is cut out of the middle of it.`);
  if (chunk.index === 0) {
    lines.push(
      ``,
      `### Opening`,
      format === "vertical"
        ? `This is the very start of the video. The opening frame must already grab the viewer, with no fade up or title card: they decide in the first second whether to keep watching.`
        : `This is the very start of the video, so a deliberate opening is right.`,
    );
  } else if (handoff && previousChunk) {
    lines.push(
      ``,
      `### Flow in from the previous section`,
      `The previous section (${formatTime(previousChunk.start)}–${formatTime(previousChunk.end)}) ends on this frame: look at it now (Read ${handoff.file}). Your code loads it as ${handoff.path} (${width}x${height}).`,
      prevSegs.length ? `Its last narration: "${plainText(prevSegs.at(-1)!.text)}"` : "",
      previousChunk.summary ? `Its visuals: ${previousChunk.summary}` : "",
      `- Your frame at t=0 must look exactly like that frame. Start render by drawing ${handoff.path} full-screen (0, 0, ${width}, ${height}), loaded in setup with env.loadImage.`,
      `- Then grow this section out of it before your first spoken word at ${firstWord.toFixed(2)}s, as if the same camera kept rolling. Keep what's on screen alive and transform it: push in or out, pan, carry an element over and morph it, let one layer dissolve while the next builds, or match-cut on a shared shape, color or position. You can rebuild the previous ending's elements natively (read its code) to animate them properly, but the first frame must still match.`,
      `- No blank frames, no fade up from black, and no fresh title-card intro.`,
    );
  } else if (previousChunk && opts.parallel && previousChunk.storyboard) {
    lines.push(
      ``,
      `### Flow in from the previous section`,
      `The previous section (${formatTime(previousChunk.start)}–${formatTime(previousChunk.end)}) is being made right now, so its last frame doesn't exist yet. It's planned to end on: ${previousChunk.storyboard.endsOn}`,
      prevSegs.length ? `Its last narration: "${plainText(prevSegs.at(-1)!.text)}"` : "",
      `- Open by continuing from that ending, in this video's visual language, as if the same camera kept rolling. No blank frames, no fade up from black, and no fresh title-card intro.`,
      `- Keep the opening (until your first spoken word at ${firstWord.toFixed(2)}s) self-contained and easy to rework: once the previous section is finished, your opening will be adjusted to start exactly on its real last frame.`,
    );
  } else if (previousChunk) {
    lines.push(``, `### Flow in from the previous section`, `The previous section isn't rendered yet. Open in a way that naturally continues from its visuals (see its summary above), with no fresh intro.`);
  }
  if (isLast) {
    lines.push(``, `### Finale`, `This is the end of the video. Land it with a deliberate closing: a resolve, a final image, or a fade out is fine.`);
  } else {
    lines.push(
      ``,
      `### Hand off to the next section`,
      `The next section starts from your exact last frame and continues from it. Your last narration ends at ${lastSpoken.toFixed(2)}s and the section ends at ${duration.toFixed(2)}s. Keep the final moments alive, with motion in progress and a composition that leaves somewhere to go. Don't fade to black, clear the screen, or wind everything down to empty.`,
    );
  }

  if (opts.mode === "transition") {
    lines.push(
      ``,
      `## Transition pass`,
      `This section's visuals are done and approved. Only rework its edges so the film flows:`,
      chunk.index > 0 ? `- The opening, from t=0 until about the first spoken word (${firstWord.toFixed(2)}s) or a little past it if the move needs it. It must start from the previous section's last frame, as described above.` : "",
      !isLast && opts.edges !== "opening" ? `- The ending, the last ~1.5s. It must hand off, not fade or clear.` : "",
      !isLast && opts.edges === "opening" ? `- Leave the ending exactly as it is: the next section already continues from its current last frame.` : "",
      `Keep everything in between exactly as it is, including its sound cues (adjust cues only inside the edges you rework). Read the code first and make focused edits. Then preview the edges closely (t=0, 0.2, 0.5, 1.0, the first-word time, and the last 1.5s), and check that frame 0 matches the handoff frame.`,
    );
  } else if (opts.mode === "revise") {
    lines.push(
      ``,
      `## Revision request`,
      opts.direction ?? "(no feedback given)",
      opts.focusSegmentIds?.length ? `It concerns paragraph(s) ${opts.focusSegmentIds.join(", ")}. Change the visuals for that part, and keep the rest unless the feedback implies otherwise.` : "",
      `The current code is in this section's files: read them first and edit rather than starting over, unless the feedback calls for a rethink.`,
    );
  } else if (opts.direction) {
    lines.push(``, `## Producer's notes for this section`, opts.direction);
  }

  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), handoff };
}
