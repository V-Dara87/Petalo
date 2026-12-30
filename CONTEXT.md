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

### Recording

**Phone Mic**:
A phone used as the input device: its browser records a Take and uploads it to Petalo when the Take is stopped. Not a live stream, and not a Windows microphone other programs can use.
_Avoid_: Remote mic, wireless mic, streaming

**Take**:
One recording from start to stop. It becomes one WAV in Media > Recordings and one clip at the time it was started.
_Avoid_: Session, capture

**Redo Take**:
Recording again from where the last Take starts. Its clip is replaced; its WAV stays in Media.
_Avoid_: Retry, overwrite

### Scripts

**Cue**:
A named moment inside a clip that its scripts read, shown as a flag on the clip that the user can drag. It keeps its place in the video when the clip is trimmed, split or retimed.
_Avoid_: Marker, keyframe, chapter, trigger

**Footage**:
The picture formed by everything on the tracks below a clip, handed to its script so the script can redraw or distort it.
_Avoid_: Backdrop, source, background

**Script Sound**:
A sound effect a script places at a moment of its own clip. It is heard on a mixer track like any audio clip, in the preview and in the export, but is not a clip on the timeline.
_Avoid_: One-shot, SFX clip, trigger

### Video tools

**Video Effects**:
The colour correction and green screen settings of one video clip. They can be animated and look the same in the preview and the export.
_Avoid_: Filter, grade, LUT

**Motion Tracking**:
Following one boxed area of a video (a face, a hand) through time and writing the path as keyframes on a Follower.
_Avoid_: Motion capture, stabilisation

**Follower**:
The clip (text, shape, sticker) that moves with a tracked area.
_Avoid_: Target, child, attachment

**Filler**:
A held sound such as "umm" or "eeto" that carries no words. It is found by its sound, not by speech recognition, so the user checks the finds before cutting.
_Avoid_: Silence, pause, stop word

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

**Saved item**:
A Script, media file or Prefab saved from a project so that every project can use it. The Library tab shows Saved items and the Script Catalog as one list.
_Avoid_: Shared Library, shared item
