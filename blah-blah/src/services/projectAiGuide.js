/**
 * The AI guide a new project can start with (opt-in in the New Project
 * modal): AGENTS.md says how an AI agent edits this project safely, and
 * CLAUDE.md imports it so Claude Code reads the same text.
 *
 * Kept free of React and file handles so it can be tested on its own.
 */

export const AI_GUIDE_FILE = 'AGENTS.md';
export const AI_GUIDE_CLAUDE_FILE = 'CLAUDE.md';

/**
 * @param {{ projectName: string, resolution?: { width: number, height: number } }} opts
 * @returns {{ name: string, text: string }[]} the files to write in the project folder
 */
export function buildProjectAiGuideFiles({ projectName, resolution } = {}) {
  const name = String(projectName || 'this project').trim() || 'this project';
  const size = resolution?.width > 0 && resolution?.height > 0
    ? `${resolution.width}x${resolution.height}`
    : 'the size set in project.json';

  const guide = `# ${name}: notes for AI agents

This folder is a BlahBlah video project (${size}). The person who owns it
edits it in the BlahBlah app and asks an AI agent for help. Read this before
you change anything.

## What is in this folder

- \`project.json\`: the whole timeline (tracks, clips, keyframes, subtitles).
- \`scripts/\`: the clip scripts (canvas, motion, React). \`scripts/.blahblah/sdk/\` is
  the typed SDK; do not edit it, the app rewrites it.
- \`prefabs/\`: saved clip setups.
- \`media/\`: video, audio and images the project uses.
- \`.blahblah-history/\`: a copy of project.json from before every CLI or MCP
  edit, plus \`log.jsonl\`. This is how an edit gets undone.

## Before you start

- If the owner's Library has a Skill for the task (\`blahblah skill list\`;
  in Claude Code they show up as \`petalo-*\` skills), follow it.
- \`blahblah checkpoint create --label "<what you are about to do>"\` first:
  \`blahblah checkpoint restore\` then undoes your whole session.
- \`blahblah lesson list\` shows corrections the owner made before. Follow
  them; record new ones with \`blahblah lesson add\`.

## How to edit

1. Prefer the \`blahblah\` CLI (or the \`blahblah_*\` MCP tools) over writing
   project.json by hand. They lock the file, check the result and keep a
   history copy. Run \`blahblah --help\` for the list.
2. The app may be open on this project. It picks up a changed project.json on
   its own, as one step the owner can undo with Ctrl+Z.
3. Times are in seconds on the timeline. A clip with a \`parentId\` only plays
   inside its parent's time window: run \`blahblah timeline check\` after
   moving clips.
4. To make room or close a gap, use \`blahblah timeline ripple-insert\` and
   \`ripple-close\` instead of moving clips one by one. To make the whole video
   faster or slower use \`blahblah timeline retime --speed 1.2 --keep-speed <musicTrack>\`.
5. Sound: \`blahblah audio fade\` for fades, \`blahblah audio duck\` to lower
   music under the voice, \`blahblah timeline cut-silence\` to cut pauses.
6. Timing inside a script: read a cue (\`cue.progress('grass', 0.35, 7)\`), never a
   time written in the code. The owner drags the cue's flag on the timeline;
   you set it with \`blahblah cue set --id <clip> --name grass --at <sec>\`.
   Sound effects that belong to a script: return them from \`sounds({ props, cue })\`
   as \`[{ at, sound: props.pop, volume, track: 'SFX' }]\`. \`playOneShot()\` is
   preview-only and is missing from the export.
7. In canvas scripts: \`draw.image(props.picture)\` for images, \`draw.footage()\` and
   \`draw.shader(glsl)\` for effects on the picture below, \`audio.level('Track')\` and
   \`audio.beat('Track')\` to react to sound.

## How to check your work

- \`blahblah render frame --time <sec> --out frame.png\` shows one frame as the
  app draws it (the app must be open). Add \`--max-size 0\` for full size.
- \`blahblah render audio --start <sec> --duration <sec>\` renders the mix and
  reports its loudness. YouTube plays at -14 LUFS.
- Look at the frame before you say an edit looks right.
- \`blahblah review\` checks subtitles and clip structure; with
  \`--video <exported file>\` also loudness, long pauses and black frames, and
  writes a contact sheet of frames to look at. Run it after big edits and at
  the end.
- Edits that remove work only show what they would do until you add
  \`--yes\`; \`--dry-run\` previews any edit.

## Handing over

- \`blahblah subtitle export --out subtitles.srt\` writes subtitles with video
  times, for upload.
- \`blahblah chapters\` writes YouTube chapter lines from the clips.
- \`blahblah render thumbnail --time <sec>\` saves the frame there as a
  YouTube thumbnail (1280x720 JPG under 2 MB). Build it on the timeline first.
- If something went wrong: \`blahblah history list\`, then
  \`blahblah history restore <file>\`.

## Notes from the owner

Add notes for the agent here: the style of the video, words to keep, clips
not to touch.
`;

  const claude = `# ${name}

@${AI_GUIDE_FILE}
`;

  return [
    { name: AI_GUIDE_FILE, text: guide },
    { name: AI_GUIDE_CLAUDE_FILE, text: claude },
  ];
}
