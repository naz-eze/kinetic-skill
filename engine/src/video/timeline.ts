import type { StyleSettings } from "@/db/schema";

export interface ChunkTimeline {
  segments: Array<{
    id: string;
    text: string;
    start: number;
    end: number;
    words: Array<{ index: number; text: string; start: number; end: number }>;
  }>;
}

export const DEFAULT_STYLE: StyleSettings = {
  colors: { background: "#0b0b0f", text: "#f4f4f5", accent: "#d4ff3a" },
  font: "Inter",
  vibe: "neutral",
};

/** What the render harness gets for one section: its size, length, style, word timing and images. */
export interface HarnessConfig {
  entry: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  style: StyleSettings;
  timeline: ChunkTimeline;
  assets: unknown[];
  /** 3D models added to the project (env.models); absent in projects without any. */
  models?: unknown[];
}
