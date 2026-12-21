# Kinetic studio kit: narrated motion-graphics videos, made in Claude Code

Kinetic turns Claude Code into a motion-graphics studio for video essays. Give it a topic and it
researches it, proposes a structure, writes the script with you, voices it, then designs every
section as animated Canvas graphics timed word by word to the narration, with sound effects,
seamless joins between sections and a finished MP4 at the end.

It's the workflow behind the videos on my channel: if you came from one of them, this is how
they're made. It's free and open source (MIT). Nothing to sign up for: it runs on your computer,
with your own Claude Code plan and, for the voice, your own ElevenLabs key.

## What it does

- **Research and script.** Finds and reads sources, proposes a structure and a length, and writes
  a script with citations in a spoken, video-essay style. You review the script before anything is
  voiced.
- **Voice.** Narrates with an ElevenLabs voice (including your own cloned voice), or lines up a
  recording you already made. Every word is timed, so the visuals land on the words.
- **Motion design.** A section-designer subagent designs each 30–60 s section as Canvas 2D code,
  previews its own frames, fixes what looks off and renders it. Several sections can be made at
  once.
- **Real material.** Screenshots of the actual articles it cites (with the quoted sentence
  highlighted), logos, photos and product shots from the sources, and your own images.
- **Sound.** A library of 160+ sound effects placed on the same word timing, mixed under the
  narration (off, subtle or punchy).
- **Seamless joins.** Each section opens from the exact last frame of the one before, and the kit
  checks every join.
- **Long form and shorts.** 16:9 YouTube videos of any length, or 9:16 shorts (30–90 s) with
  burned-in captions.

## What you need

- [Claude Code](https://claude.com/claude-code)
- [Node.js](https://nodejs.org) 22 or newer
- [FFmpeg](https://ffmpeg.org): `brew install ffmpeg` on a Mac, `winget install Gyan.FFmpeg` on
  Windows, `sudo apt install ffmpeg` on Linux
- Optional: an [ElevenLabs](https://elevenlabs.io) API key for the voice and custom sound effects.
  Without one, videos are timed with a silent test voice, or you can use your own recording.
  Need an account? [Sign up here](https://try.elevenlabs.io/chdrhw58gq5h) (affiliate link: it costs you nothing extra and helps
  support this kit).

Chromium (for rendering frames) is downloaded automatically the first time, about 100 MB.

## Install

In Claude Code:

```
/plugin marketplace add kineticvideo/kinetic-skill
/plugin install kinetic@kinetic
```

Then start Claude Code in the folder where you want your videos and ask for one:

> Make a 6-minute video essay on why the Humane AI Pin failed.

The first time, Claude runs `kinetic setup`, which checks everything above.

**Or from a clone:**

```bash
git clone https://github.com/kineticvideo/kinetic-skill.git
cd kinetic-skill && npm install
claude --plugin-dir "$(pwd)"
```

## Your ElevenLabs key

Put it in `~/.kinetic/.env` (or a `.env` file in the folder you make videos in):

```
ELEVENLABS_API_KEY=your-key-here
```

No account yet? [Sign up here](https://try.elevenlabs.io/chdrhw58gq5h). This is an affiliate link: it costs you nothing extra and
helps support this kit. You can also sign up at elevenlabs.io directly.

Don't paste it into the chat. Narration costs ElevenLabs credits for the length of the script;
unchanged paragraphs are reused when you edit the script, so you only pay for what changed.

## How a video gets made

1. **Plan.** Claude researches, reports what it found and proposes a structure and length.
2. **Script.** It writes `script.md`. You read it and ask for changes until you're happy.
3. **Voice and style.** Pick a voice and a look (colours, font, vibe, sound level).
4. **Narrate.** The script is voiced and split into sections.
5. **Section 1.** It's designed first, so you see the look early. Watch it, give feedback.
6. **The rest.** Sections are made a few at a time, then the joins are checked and fixed.
7. **Export.** One MP4, ready to upload.

Everything lives in `kinetic/projects/<id>/` in the folder you're working in: the script, sources,
narration, each section's code and renders, and the final video. Give feedback in plain words
("make the chart in 1:20–1:45 bigger", "use this image here") and Claude passes it to the
section designer.

## Make it yours

- **Script style.** The script rules end with style preferences in
  [`preferences/script-style.md`](preferences/script-style.md): say what the facts mean, flow from
  sentence to sentence, no tacked-on punchlines, organizations are "they". To use your own, write
  a `script-style.md` in `~/.kinetic/` (all your videos) or in `kinetic/` (one folder's videos).
  Or just ask Claude to change it.
- **Rules.** The research, script, storyboard and motion design rules are in
  [`engine/src/mastra/agents/`](engine/src/mastra/agents/). The workflow is in
  [`skills/kinetic-video/SKILL.md`](skills/kinetic-video/SKILL.md) and the section designer in
  [`agents/section-designer.md`](agents/section-designer.md).
- **Engine.** Rendering, timing, sound mixing and joins are in [`engine/src/video/`](engine/src/video/);
  the commands are in [`engine/scripts/studio/`](engine/scripts/studio/). Run `kinetic help` (or
  `./bin/kinetic help` from a clone) to see them all.

## 3D sections

A project can also draw in 3D with [three.js](https://threejs.org), for beats where depth explains
something: a figure seen from several sides, how parts fit together, a comparison in the round.
The 3D layer sits inside the same frame, so 2D type, labels and charts go behind and in front of it.

- Turn it on with `"threeD": true` in `project.json`, or by adding a model:
  `kinetic add-model <id> <file.glb> --subject "…"`.
- Models are binary glTF (`.glb`, one self-contained file; Blender exports it). The kit reads each
  model's parts, bones, animation clips and morph targets, so the designer uses the real names.
- Models you reuse in every video go in `kinetic/models/` or `~/.kinetic/models/`; add one to a
  project by name (`kinetic add-model <id> figure`). `kinetic models <id>` lists both.
- three.js is served from the kit itself (section code has no internet). On a Mac the graphics
  card renders it; elsewhere Chromium's software renderer does, which is slower.
  `KINETIC_GPU=off` forces the software renderer.

The kit does not make or pose models: a figure's set poses have to come with the model, as
animation clips or pose data.

## What it costs

The kit is free. You pay for your own Claude Code usage and, if you use it, ElevenLabs. The
section designer runs on Opus; a 5-minute video is a lot of motion code, so expect it to use a good
share of a Claude plan's limits.

Don't want to set anything up? [Kinetic](https://kineticvideo.app) is the hosted version: the same
pipeline with nothing to install.

## How it works

Each section is a plain JavaScript module with a pure `render(ctx, t, env)` function drawing on a
Canvas 2D context. Headless Chromium (Playwright) renders the frames in parallel, FFmpeg encodes
them and mixes the narration with the section's sound cues, and the sections are joined into one
film. Because `render` is a pure function of time, any frame can be previewed instantly, which is
what lets the designer check its own work. A 3D section follows the same contract: `env.three()`
gives it a three.js renderer whose picture is laid onto the frame, posed from `t` alone.

## Licence

[MIT](LICENSE)
