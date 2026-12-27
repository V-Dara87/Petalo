# BlahBlah

A video and animation editor. This glossary holds the project's own terms.

## Language

### VST3 Inserts

**Insert**:
One effect placed on a track's signal path.
_Avoid_: Slot, FX, VST

**Insert Chain**:
The ordered list of Inserts on a track.
_Avoid_: FX chain, rack

**Plugin**:
A VST3 effect found by scanning and available to become an Insert.
_Avoid_: VST, VSTi

**Wet Bounce**:
The cached audio of a track after it has passed through its Insert Chain; preview and export play this instead of the track's source audio.
_Avoid_: Render, freeze, bake

**VST Host**:
The separate process that scans for Plugins, runs Insert Chains and shows Plugin editors.
_Avoid_: Sidecar, spike

### Audio engine

**Render Plan**:
The description of what a timeline range's audio is made of: which media file plays where, from which offset, at which speed and gain. Built in the webview, rendered by the audio engine (Rust) or by the export mixdown (Web Audio); both must sound the same (ADR 0006).
_Avoid_: Mix list, schedule, render job

**Audio engine**:
The Rust crate `petalo-audio` that decodes, mixes and writes audio from a Render Plan, without the webview.
_Avoid_: Mixer (that is the UI panel), backend

### Scripts

**Cue**:
A named moment inside a clip that its scripts read, shown as a flag on the clip that the user can drag. It keeps its place in the video when the clip is trimmed, split or retimed.
_Avoid_: Marker, keyframe, chapter, trigger

**Footage**:
The picture formed by everything on the tracks below a clip, handed to its script so the script can redraw or distort it.
_Avoid_: Backdrop, source, background

### AI editing

**Skill**:
A saved editing procedure an AI agent follows step by step (for example, the usual devlog edit). It is kept in the Library and a project can override it.
_Avoid_: Template, macro, workflow

**Lesson**:
A correction the user once made to the AI's work, kept so that later edits follow it from the start. A Lesson can also be a preferred value (silence threshold, ducking amount).
_Avoid_: Memory, feedback, rule

**Library**:
The user's single store of Skills, Lessons and Style Profiles, shared by every project. A project may hold its own copies, and those win.
_Avoid_: Global config, presets

**Reference**:
A video or image the user gives as an example of the look or editing they want. A Reference is only analysed: its media never goes on the timeline.
_Avoid_: Source, sample, demo

**Style Profile**:
The measurable editing style taken from one or more References: cut tempo, subtitle look, title and emphasis motion, and how music and sound effects are used. It holds numbers and rules, never the Reference's media.
_Avoid_: Preset, theme, template

**Quality Check**:
Automatic checks on a rendered edit: loudness, leftover silence, subtitle overflow, black frames. The AI also looks at rendered frames next to a Reference. The user makes the final call through Notes.
_Avoid_: Lint, QA, validation

**Checkpoint**:
A saved state of the project taken when an AI agent starts working, so that the whole session can be undone in one step.
_Avoid_: Snapshot, backup, save point

**Script Catalog**:
The list of Scripts and Prefabs in the Library, each with a sample image and a short description. An AI agent checks it before writing a new Script.
_Avoid_: Gallery, index, registry
