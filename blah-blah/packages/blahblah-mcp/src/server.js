import readline from 'node:readline';
import path from 'node:path';
import fs from 'node:fs/promises';

import {
  initProject,
  loadProject,
  updateProject as updateProjectFile,
  inspectProject,
  listTracks,
  addTrack,
  removeTrack,
  addVideoClip,
  addAudioClip,
  addScriptEntity,
  removeEntity,
  setEntityProp,
  setEntityTransform,
  requireTrack,
  validateEntityProps,
  findEntity,
  addKeyframe,
  listKeyframes,
  removeKeyframes,
  createScript,
  listScripts,
  readScript,
  writeScript,
  loadScriptSchema,
  sanitizeScriptName,
  validateScript,
  evaluateTimelineAtTime,
  renderFrameSvg,
  renderFramePng,
  diagnoseFrameLayout,
  exportWithFfmpeg,
  sendFileCommand,
  sendHttpCommand,
  waitForResult,
  validateBridgeCommand,
  DEFAULT_BRIDGE_PORT,
  resolveProjectDir,
  assertAllowedPath,
  isInside,
  atomicWriteFile,
  setSubtitles,
  addSubtitlePhrase,
  listSubtitles,
  clearSubtitles,
  analyzeAudioSpeechSpans,
  snapSubtitlesToAudio,
  rippleInsert,
  rippleClose,
  retimeTimeline,
  listCues,
  setCue,
  removeCue,
  findChildrenOutsideParent,
  detachChildren,
  listProjectHistory,
  readProjectSnapshot,
  subtitlesToSrt,
  buildChapters,
  markChapter,
  planClipSilenceCut,
  planClipFillerCut,
  cutClipSilence,
  planMotionTrack,
  applyMotionTrack,
  setClipFade,
  setTrackDucking,
  requestEditorFramePng,
  writeThumbnailJpeg,
  previewProjectUpdate,
  formatProjectChange,
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  runReview,
  addLesson,
  listLessons,
  listLibrarySkills,
  libraryStatus,
  readCatalog,
  importLibraryScript,
  promoteScript,
  analyzeStyle,
  readStyle,
  listStyles,
  updateStyleLook,
  measureStyle,
  compareToStyle,
  LOOK_FIELDS,
  loadPreferences,
} from '../../blahblah-core/src/index.js';

// Every edit keeps the project.json it replaced in .blahblah-history/, labelled
// with the tool that made it (see handleToolCall).
let currentEditLabel = 'mcp edit';
// dryRun: the edit runs on a copy and the tool reports what it would change.
class McpDryRun extends Error {
  constructor(preview) {
    super('dry run');
    this.preview = preview;
  }
}
let currentDryRun = false;
// The first edit of each project in a server session takes a Checkpoint, so
// the whole session can be undone with blahblah_checkpoint_restore.
const sessionCheckpoints = new Map();
const updateProject = async (dir, mutator, options = {}) => {
  if (currentDryRun) throw new McpDryRun(await previewProjectUpdate(dir, mutator));
  const key = path.resolve(dir);
  if (!sessionCheckpoints.has(key)) {
    const cp = await createCheckpoint(dir, { label: 'mcp session start' }).catch(() => null);
    sessionCheckpoints.set(key, cp?.name ?? null);
  }
  return updateProjectFile(dir, mutator, { label: currentEditLabel, ...options });
};

const SERVER_VERSION = '0.2.0';
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const DIR = { type: 'string', description: 'Project directory path (required)' };

// MCP tool annotations (hints for the client, not security guarantees).
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADDITIVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const IDEMPOTENT_EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

export const TOOLS = [
  {
    name: 'blahblah_project_init',
    description:
      'Initializes a new BlahBlah video project folder with project.json and directories. Fails if a project already exists there.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Target project directory path' },
        name: { type: 'string', description: 'Project name' },
        resolution: {
          type: 'string',
          enum: ['1080p', '4k', '720p', 'reels', 'square'],
          description: 'Resolution preset (default 1080p)',
        },
      },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_project_inspect',
    description: 'Inspects a BlahBlah project: returns total duration, tracks, entities, scripts, and media.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { dir: DIR }, required: ['dir'] },
  },
  {
    name: 'blahblah_track_list',
    description: 'Lists the tracks of the project timeline.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { dir: DIR }, required: ['dir'] },
  },
  {
    name: 'blahblah_track_add',
    description: 'Adds a new track to the project timeline.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        name: { type: 'string', description: 'Track display name' },
        id: { type: 'string', description: 'Optional unique track ID' },
      },
      required: ['dir', 'name'],
    },
  },
  {
    name: 'blahblah_track_remove',
    description:
      'Removes a track AND every entity on it (plus their child entities). The previous project.json is kept as project.json.bak.',
    annotations: DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, trackId: { type: 'string', description: 'Track ID to remove' } },
      required: ['dir', 'trackId'],
    },
  },
  {
    name: 'blahblah_clip_add',
    description: 'Adds a video clip (and by default its audio entity) to the timeline.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        file: { type: 'string', description: 'Path to the media file, relative to the project folder (e.g. media/intro.mp4)' },
        name: { type: 'string', description: 'Display name for the clip' },
        trackId: { type: 'string', description: 'Target track ID (default: track-1)' },
        audioTrackId: { type: 'string', description: 'Track for the audio entity (default: track-2 if it exists)' },
        startTime: { type: 'number', description: 'Start time in seconds' },
        duration: { type: 'number', description: 'Duration in seconds' },
        includeAudio: { type: 'boolean', description: 'Whether to attach audio track entity (default true)' },
      },
      required: ['dir', 'file'],
    },
  },
  {
    name: 'blahblah_audio_add',
    description: 'Adds a standalone audio clip to the timeline.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        file: { type: 'string', description: 'Path to the audio file, relative to the project folder' },
        name: { type: 'string', description: 'Display name for the clip' },
        trackId: { type: 'string', description: 'Target track ID (default: track-3)' },
        startTime: { type: 'number', description: 'Start time in seconds' },
        duration: { type: 'number', description: 'Duration in seconds' },
        volume: { type: 'number', description: 'Volume 0-1 (default 1)' },
      },
      required: ['dir', 'file'],
    },
  },
  {
    name: 'blahblah_entity_add',
    description:
      'Adds a script-driven entity to the timeline. The script must already exist in scripts/ (create it with blahblah_script_create or blahblah_script_write); initial props are checked against its static props.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        name: { type: 'string', description: 'Entity name' },
        scriptName: { type: 'string', description: 'Name of the script file in scripts/ (e.g. MyOverlay)' },
        trackId: { type: 'string', description: 'Track ID to place entity on (default: track-1)' },
        startTime: { type: 'number', description: 'Start time in seconds' },
        duration: { type: 'number', description: 'Duration in seconds (default 5)' },
        props: { type: 'object', description: 'Initial props key-value dictionary' },
      },
      required: ['dir', 'name', 'scriptName'],
    },
  },
  {
    name: 'blahblah_entity_set_prop',
    description:
      "Updates a prop value for a script component on an entity. The prop name, type, range and select options are checked against the script's static props.",
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Entity ID or name' },
        propName: { type: 'string', description: 'Property key' },
        propValue: { description: 'New value (string, number, boolean, or object)' },
      },
      required: ['dir', 'entityId', 'propName', 'propValue'],
    },
  },
  {
    name: 'blahblah_entity_set_transform',
    description: 'Sets transform properties (x, y, scale, rotation, opacity 0-1) on an entity.',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Entity ID or name' },
        x: { type: 'number' },
        y: { type: 'number' },
        scaleX: { type: 'number' },
        scaleY: { type: 'number' },
        rotation: { type: 'number' },
        opacity: { type: 'number' },
      },
      required: ['dir', 'entityId'],
    },
  },
  {
    name: 'blahblah_entity_remove',
    description: 'Removes an entity and any child entities from the project.',
    annotations: DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, entityId: { type: 'string', description: 'Entity ID to delete' } },
      required: ['dir', 'entityId'],
    },
  },
  {
    name: 'blahblah_keyframe_add',
    description:
      'Adds an animation keyframe to an entity property with easing. For script props use trackKey "script:<scriptId>" (see blahblah_project_inspect).',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Entity ID' },
        trackKey: { type: 'string', description: 'Component type or script track key (default: Transform)' },
        field: { type: 'string', description: 'Field name (e.g. x, y, scaleX, opacity)' },
        time: { type: 'number', description: 'Local time offset in seconds from clip start' },
        value: { type: ['number', 'string', 'boolean'], description: 'Value at this keyframe' },
        ease: {
          type: 'string',
          enum: ['linear', 'easeIn', 'easeOut', 'easeInOut', 'snap', 'bounce', 'overshoot'],
          description: 'Easing curve preset',
        },
      },
      required: ['dir', 'entityId', 'field', 'time', 'value'],
    },
  },
  {
    name: 'blahblah_keyframe_list',
    description: 'Lists all keyframes of an entity, grouped by track key and field.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, entityId: { type: 'string', description: 'Entity ID or name' } },
      required: ['dir', 'entityId'],
    },
  },
  {
    name: 'blahblah_keyframe_remove',
    description: 'Removes keyframes from an entity by keyframe id (ids come from blahblah_keyframe_list).',
    annotations: DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Entity ID or name' },
        keyframeIds: { type: 'array', items: { type: 'string' }, description: 'Keyframe ids to remove' },
      },
      required: ['dir', 'entityId', 'keyframeIds'],
    },
  },
  {
    name: 'blahblah_script_list',
    description: 'Lists the scripts in scripts/ with their kind (canvas, motion, react) and declared prop names.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { dir: DIR }, required: ['dir'] },
  },
  {
    name: 'blahblah_script_read',
    description: 'Reads a script from scripts/: returns its source and its declared props (type, default, min, max, options).',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, name: { type: 'string', description: 'Script name (e.g. LowerThird)' } },
      required: ['dir', 'name'],
    },
  },
  {
    name: 'blahblah_script_create',
    description:
      'Scaffolds a new script in the project scripts/ folder using @blahblah/sdk templates. Fails if the script already exists unless overwrite is true.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        name: { type: 'string', description: 'Script name (e.g. LowerThird)' },
        type: { type: 'string', enum: ['canvas', 'motion', 'react', 'codesnippet'], description: 'Script template kind' },
        overwrite: { type: 'boolean', description: 'Replace an existing script (a .bak copy is kept). Default false.' },
      },
      required: ['dir', 'name'],
    },
  },
  {
    name: 'blahblah_script_write',
    description:
      'Writes the full source of a script to scripts/<name>.jsx. The code is syntax-checked first and NOT written if it has errors (the errors come back with line numbers). Replacing an existing script requires overwrite: true and keeps a .bak copy.',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        name: { type: 'string', description: 'Script name (e.g. LowerThird)' },
        code: { type: 'string', description: 'Complete script source (must have a default export)' },
        overwrite: { type: 'boolean', description: 'Replace an existing script. Default false.' },
      },
      required: ['dir', 'name', 'code'],
    },
  },
  {
    name: 'blahblah_script_validate',
    description:
      'Validates script syntax, default export and static props. Pass `code` for source text, or `dir` + `name` for a script in scripts/ (a `filePath` inside a scripts folder also works). Errors include line and column.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Project directory path (with name)' },
        name: { type: 'string', description: 'Script name in scripts/' },
        code: { type: 'string', description: 'Script source text to check' },
        filePath: { type: 'string', description: 'Path to a script file inside a "scripts" folder' },
      },
    },
  },
  {
    name: 'blahblah_render_frame',
    description:
      'Evaluates the timeline at a specific second and returns the evaluated entities plus a SCHEMATIC frame (SVG, or PNG as an image). The picture shows each active entity as a labelled box at its transform; it does NOT draw what the entity scripts render, so it cannot be used to judge the final look.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        time: { type: 'number', description: 'Playback time in seconds' },
        outFile: { type: 'string', description: 'Optional output path inside the project folder (.svg or .png)' },
        format: {
          type: 'string',
          enum: ['svg', 'png'],
          description: 'svg (default) or png (returned as an image content block)',
        },
        source: {
          type: 'string',
          enum: ['editor', 'schematic'],
          description: 'Frame source: editor (default) or schematic.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Wait timeout in ms for open editor. Default 500.',
        },
        maxSize: {
          type: 'number',
          description: 'Editor frames only: long side in px. Default 1280; 0 = the project resolution (e.g. for thumbnails); max 4096.',
        },
      },
      required: ['dir', 'time'],
    },
  },
  {
    name: 'blahblah_export_plan',
    description:
      'Builds (does not run) an ffmpeg command line for the project. PLAN ONLY: the command renders a black placeholder, not the real timeline.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        outFile: { type: 'string', description: 'Output .mp4 path inside the project folder (default output.mp4)' },
        quality: { type: 'string', enum: ['high', 'ultra', 'draft'] },
        fps: { type: 'number', description: 'Frames per second (default 60)' },
      },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_live_control',
    description:
      'Queues a command (seek, reload, select, play, pause, reload_project) for a running BlahBlah editor. The result says whether an editor actually received it ("delivered") or whether it is only queued; set waitMs to wait for the editor to answer.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        command: { type: 'string', enum: ['seek', 'reload', 'select', 'play', 'pause', 'reload_project'] },
        arg: { description: 'seek: time in seconds. select: entity id or name. reload_project: none (makes the editor load project.json now, as one undoable step).' },
        waitMs: { type: 'number', description: 'Wait up to this many ms (max 30000) for the editor to answer. Default 0.' },
      },
      required: ['dir', 'command'],
    },
  },
  {
    name: 'blahblah_subtitle_list',
    description:
      'Lists SubtitleTrack phrases for a specific entity (by entityId) or all subtitle entities in the project.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Optional entity id or name. Omit to list all subtitle entities.' },
      },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_subtitle_analyze',
    description:
      'Analyzes a project media file with ffmpeg silencedetect to return exact physical speech spans ({ start, end }) for tight subtitle-to-voice synchronization.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        file: { type: 'string', description: 'Media file path relative to project folder (e.g. media/clip.mp4)' },
        startTime: { type: 'number', description: 'Optional start offset in seconds (default 0)' },
        duration: { type: 'number', description: 'Optional window duration in seconds' },
        noiseDb: { type: 'number', description: 'Silence threshold in dB (default -32)' },
        minSilenceSeconds: { type: 'number', description: 'Minimum silence duration in seconds (default 0.25)' },
        voiceOnly: { type: 'boolean', description: 'Apply 300Hz-3400Hz voice bandpass filter to suppress BGM (default true)' },
      },
      required: ['dir', 'file'],
    },
  },
  {
    name: 'blahblah_subtitle_set',
    description:
      'Sets or appends timed subtitle phrases (from a `phrases` array or `srt` string) on an entity SubtitleTrack, or creates a new subtitle entity on trackId when entityId is omitted. Supports granularity "phrase", "short", or "word".',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Existing entity id or name. Omit to create a new subtitle entity.' },
        phrases: {
          type: 'array',
          description: 'Array of timed phrases: [{ startTime, endTime, text, language?, emphasis? }]',
          items: {
            type: 'object',
            properties: {
              startTime: { type: 'number' },
              endTime: { type: 'number' },
              text: { type: 'string' },
              language: { type: 'string' },
              emphasis: { type: 'boolean' },
            },
            required: ['startTime', 'endTime', 'text'],
          },
        },
        srt: { type: 'string', description: 'Optional SRT subtitle text instead of phrases array.' },
        mode: { type: 'string', enum: ['replace', 'append'], description: 'replace (default) or append.' },
        granularity: {
          type: 'string',
          enum: ['phrase', 'short', 'word'],
          description: 'phrase (default), short (2-3 words per subtitle), or word (word-by-word).',
        },
        maxWords: { type: 'number', description: 'Max words per chunk when granularity is short or word.' },
        trackId: { type: 'string', description: 'Track id when creating a new subtitle entity.' },
        name: { type: 'string', description: 'Entity name when creating a new subtitle entity (default "Subtitles").' },
        startTime: { type: 'number', description: 'Entity startTime in seconds when creating a new entity (default 0).' },
        duration: { type: 'number', description: 'Entity duration in seconds when creating a new entity.' },
      },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_subtitle_add',
    description: 'Adds a single timed subtitle phrase to an entity SubtitleTrack.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Target entity id or name' },
        startTime: { type: 'number', description: 'Phrase start time in seconds (entity-local)' },
        endTime: { type: 'number', description: 'Phrase end time in seconds (entity-local)' },
        text: { type: 'string', description: 'Subtitle text' },
        language: { type: 'string', description: 'Optional language code (e.g. km, en, ja)' },
        emphasis: { type: 'boolean', description: 'Optional emphasis hint' },
      },
      required: ['dir', 'entityId', 'startTime', 'endTime', 'text'],
    },
  },
  {
    name: 'blahblah_subtitle_clear',
    description: 'Removes all subtitle phrases from an entity SubtitleTrack.',
    annotations: DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Target entity id or name' },
      },
      required: ['dir', 'entityId'],
    },
  },
  {
    name: 'blahblah_subtitle_snap',
    description:
      'Snaps adjacent subtitle phrase boundaries to local voice-energy valleys in a project media file for tighter audio-to-subtitle sync.',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'Target subtitle entity id or name' },
        file: { type: 'string', description: 'Media file path relative to project folder (e.g. media/clip.mp4)' },
        windowSeconds: { type: 'number', description: 'Max search window around each boundary in seconds (default 0.25)' },
        voiceOnly: { type: 'boolean', description: 'Apply 300Hz-3400Hz voice bandpass filter (default true)' },
      },
      required: ['dir', 'entityId', 'file'],
    },
  },
  {
    name: 'blahblah_render_audio',
    description:
      'Renders the timeline mix from `start` for `duration` seconds in the open editor (the same Rust render the export uses, without track Inserts) and measures it: integrated loudness (LUFS), true peak and loudness range. Use it to check levels you cannot hear; YouTube plays at about -14 LUFS. Needs the project open in BlahBlah.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        start: { type: 'number', description: 'Start time in seconds' },
        duration: { type: 'number', description: 'Length in seconds (max 900)' },
      },
      required: ['dir', 'start', 'duration'],
    },
  },
  {
    name: 'blahblah_timeline_ripple_insert',
    description:
      'Opens a gap of `amount` seconds at `at`: every clip starting at or after `at` moves right (children move with their parent). Clips running across `at` are not moved or split; they are listed as `straddling`.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        at: { type: 'number' },
        amount: { type: 'number' },
        trackIds: { type: 'array', items: { type: 'string' }, description: 'Only these tracks (default: all)' },
      },
      required: ['dir', 'at', 'amount'],
    },
  },
  {
    name: 'blahblah_timeline_ripple_close',
    description:
      'Removes the stretch [start, end) and pulls later clips left by (end - start). Refuses (listing them) when clips are inside the stretch, unless removeInside is true, which deletes clips lying entirely inside it.',
    annotations: DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        start: { type: 'number' },
        end: { type: 'number' },
        trackIds: { type: 'array', items: { type: 'string' } },
        removeInside: { type: 'boolean' },
      },
      required: ['dir', 'start', 'end'],
    },
  },
  {
    name: 'blahblah_timeline_retime',
    description:
      'Plays the whole video `speed` times faster (1.2 = 20% faster) with everything kept in sync: clip positions and lengths, media speed, keyframes, cues, subtitles and fades. Media on keepSpeedTracks (e.g. the music track) keeps its own speed. Returns scriptClips: scripts without cues may have times in their code that do not change.',
    annotations: { ...ADDITIVE, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        speed: { type: 'number', description: '0.1 to 10; above 1 is faster' },
        keepSpeedTracks: { type: 'array', items: { type: 'string' }, description: 'Track ids whose media is not sped up' },
      },
      required: ['dir', 'speed'],
    },
  },
  {
    name: 'blahblah_cue_list',
    description:
      'Lists cues: named moments inside clips that scripts read by name (cue.progress("grass", 0.35)), shown as draggable flags in the app. `time` is from the clip start, `at` is on the timeline.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, clip: { type: 'string', description: 'Clip id or name (default: all clips)' } },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_cue_set',
    description: 'Adds a cue to a clip, or moves the cue of that name. Give either time (seconds from the clip start) or at (timeline seconds).',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        clip: { type: 'string', description: 'Clip id or name' },
        name: { type: 'string' },
        time: { type: 'number' },
        at: { type: 'number' },
      },
      required: ['dir', 'clip', 'name'],
    },
  },
  {
    name: 'blahblah_cue_remove',
    description: 'Removes a cue from a clip by name.',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, clip: { type: 'string' }, name: { type: 'string' } },
      required: ['dir', 'clip', 'name'],
    },
  },
  {
    name: 'blahblah_render_thumbnail',
    description:
      'Makes a YouTube thumbnail from the frame at time: the real frame from the open BlahBlah editor, cropped to fill 1280x720, saved as JPG under 2 MB. Compose it on the timeline first (e.g. a title clip over a still). Needs the app open on this project.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        time: { type: 'number', minimum: 0 },
        outFile: { type: 'string', description: '.jpg path inside the project folder (default thumbnail.jpg)' },
      },
      required: ['dir', 'time'],
    },
  },
  {
    name: 'blahblah_audio_fade',
    description:
      'Sets a clip\'s volume fade in / fade out in seconds from its edges (0 removes). A video whose sound is a linked audio clip gets the fade on that audio clip. Heard in the preview and the export.',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        clipId: { type: 'string' },
        fadeIn: { type: 'number', minimum: 0 },
        fadeOut: { type: 'number', minimum: 0 },
      },
      required: ['dir', 'clipId'],
    },
  },
  {
    name: 'blahblah_audio_duck',
    description:
      'Auto-ducking: the track (e.g. music) gets amountDb quieter while any clip on the under tracks (e.g. the voice) sounds, ramping down attack seconds before and back up release seconds after. off: true removes it.',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        trackId: { type: 'string', description: 'The track to lower (music)' },
        under: { type: 'array', items: { type: 'string' }, description: 'Track ids that trigger it (voice)' },
        amountDb: { type: 'number', description: 'Default -12' },
        attack: { type: 'number', description: 'Seconds, default 0.25' },
        release: { type: 'number', description: 'Seconds, default 0.6' },
        off: { type: 'boolean' },
      },
      required: ['dir', 'trackId'],
    },
  },
  {
    name: 'blahblah_timeline_cut_silence',
    description:
      'Cuts the pauses out of a voice or video clip: measures silences in its media with ffmpeg, keeps the spoken pieces (with a little padding), closes the gaps and moves later clips left. Linked child clips and subtitle clips inside it are cut with it. dryRun: true only reports what would be cut. Returns overlapping: clips on other tracks that play during the cut clip and did not move.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        clipId: { type: 'string' },
        noiseDb: { type: 'number', description: 'Quieter than this is silence (default -35)' },
        minSilence: { type: 'number', description: 'Shortest pause to cut, seconds (default 0.4)' },
        pad: { type: 'number', description: 'Silence kept before and after each piece, seconds (default 0.1)' },
        minKeep: { type: 'number', description: 'Shorter kept pieces are dropped, seconds (default 0.15)' },
        ripple: { type: 'boolean', description: 'Close the gaps (default true)' },
        trackIds: { type: 'array', items: { type: 'string' }, description: 'Tracks whose later clips move (default: all)' },
        dryRun: { type: 'boolean' },
      },
      required: ['dir', 'clipId'],
    },
  },
  {
    name: 'blahblah_timeline_cut_fillers',
    description:
      'Cuts held filler sounds ("umm", "uhh", "えー") out of a voice or video clip, closes the gaps and moves later clips left. Finds them by sound (one vowel held steady), so it works in any language without a speech model, but a drawn-out word can be found too: call with dryRun: true first, check the list, and pass skip for the ones to keep.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        clipId: { type: 'string' },
        sensitivity: { type: 'number', description: '0 to 1 (default 0.5); higher finds more and is wrong more often' },
        skip: { type: 'array', items: { type: 'number' }, description: 'Numbers from the dryRun list to leave in' },
        ripple: { type: 'boolean', description: 'Close the gaps (default true)' },
        trackIds: { type: 'array', items: { type: 'string' }, description: 'Tracks whose later clips move (default: all)' },
        dryRun: { type: 'boolean' },
      },
      required: ['dir', 'clipId'],
    },
  },
  {
    name: 'blahblah_clip_track_motion',
    description:
      'Motion tracking: makes a clip (text, sticker, shape) follow something in a video clip, e.g. a face or a hand, by writing Transform keyframes on it. Look at a rendered frame at the time `at` first and give the box around the thing in project pixels from the top-left. Do it after cutting pauses. lostAt in the result means it left the picture there: track again from a later time with a new box.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        clipId: { type: 'string', description: 'The video clip' },
        targetId: { type: 'string', description: 'The clip that follows' },
        box: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
          required: ['x', 'y', 'w', 'h'],
        },
        at: { type: 'number', description: 'Project seconds of the frame the box is on (default: clip start)' },
        until: { type: 'number', description: 'Project seconds to stop at (default: clip end)' },
        center: { type: 'boolean', description: 'Centre the clip on it; default keeps the distance it has now' },
        followSize: { type: 'boolean', description: 'Also grow and shrink with it' },
        followTilt: { type: 'boolean', description: 'Also turn with it, e.g. glasses on a head that tilts' },
        dryRun: { type: 'boolean' },
      },
      required: ['dir', 'clipId', 'targetId', 'box'],
    },
  },
  {
    name: 'blahblah_timeline_check',
    description:
      'Finds child clips that are outside their parent clip (they are silent / invisible outside the parent). With fix: true, detaches the ones entirely outside so they play on their own.',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, fix: { type: 'boolean' } },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_subtitle_export',
    description:
      'Returns the project subtitles as SubRip (.srt) text on the project timeline (ready to upload to YouTube or translate). Optionally writes it to outFile inside the project folder.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        entityId: { type: 'string', description: 'One subtitle clip (default: all)' },
        outFile: { type: 'string', description: 'Optional .srt path inside the project folder' },
      },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_chapters',
    description:
      'Builds YouTube chapter lines ("0:00 Intro") from clips marked as chapters (blahblah_chapter_mark) and/or the clips of the given scripts (e.g. a section title card), titled by their title/text prop. Follows YouTube rules (start at 0:00, >= 10 s each) and returns warnings.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        fromScripts: { type: 'array', items: { type: 'string' } },
        ids: { type: 'array', items: { type: 'string' } },
        intro: { type: 'string', description: 'Title for 0:00 when no chapter starts there (default "Intro")' },
      },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_chapter_mark',
    description: 'Marks a clip as the start of a chapter with a title (empty title unmarks).',
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, clip: { type: 'string', description: 'Clip id or name' }, title: { type: 'string' } },
      required: ['dir', 'clip', 'title'],
    },
  },
  {
    name: 'blahblah_history_list',
    description:
      'Lists the project.json backups kept before every CLI/MCP edit (.blahblah-history/), newest first, with the edit that replaced each.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { dir: DIR }, required: ['dir'] },
  },
  {
    name: 'blahblah_history_restore',
    description:
      'Restores project.json from a history snapshot (file name from blahblah_history_list). The version it replaces is kept in history too. The open editor loads it as one undoable step.',
    annotations: DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, file: { type: 'string' } },
      required: ['dir', 'file'],
    },
  },
  {
    name: 'blahblah_checkpoint_create',
    description:
      'Saves a Checkpoint (project.json + the project Scripts) before an editing session, so the whole session can be undone in one step. The first edit of a project in this server session takes one automatically.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, label: { type: 'string', description: 'What you are about to do' } },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_checkpoint_list',
    description: 'Lists Checkpoints, newest first.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { dir: DIR }, required: ['dir'] },
  },
  {
    name: 'blahblah_checkpoint_restore',
    description:
      'Undoes everything since a Checkpoint (name from blahblah_checkpoint_list, or "latest"): project.json and changed Scripts go back. Without confirm: true it only reports what would be undone; show that to the user first.',
    annotations: DESTRUCTIVE,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, name: { type: 'string' }, confirm: { type: 'boolean' } },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_review',
    description:
      'Quality Check. With video (an exported file): loudness vs -14 LUFS, true peak, long pauses, black frames, and a contact sheet image of frames. Always: subtitle length/speed and clip structure. With reference: a contact sheet of the Reference too. Writes REPORT.md; look at the sheet images before saying the edit is done. Run it after big edits and at the end.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        video: { type: 'string', description: 'Exported video, relative to the project or absolute' },
        reference: { type: 'string', description: 'Reference video or image to compare with' },
        every: { type: 'number', minimum: 0.5, description: 'Seconds between contact-sheet frames (default 10)' },
        targetLufs: { type: 'number' },
        subtitleMaxChars: { type: 'number' },
        style: { type: 'string', description: 'Style Profile name: also compare cut tempo and pacing with it (needs video)' },
      },
      required: ['dir'],
    },
  },
  {
    name: 'blahblah_lesson_add',
    description:
      'Records a Lesson: a correction from the user that should apply from the start next time. Use after fixing a Note when the same fix would apply to the next video (scope "library"), or to this video only (scope "project"). key/value make it a preferred value the CLI uses as its default (e.g. cut-silence.noise-db = -40). Tell the user which Lessons you recorded.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        text: { type: 'string', description: 'What to do differently, one sentence' },
        key: { type: 'string' },
        value: { type: ['number', 'string', 'boolean'] },
        skill: { type: 'string', description: 'The Skill this Lesson belongs to, if any' },
        scope: { type: 'string', enum: ['library', 'project'] },
      },
      required: ['dir', 'text'],
    },
  },
  {
    name: 'blahblah_lesson_list',
    description: 'Lists every Lesson that applies to the project (Library ones, then the project\'s own, which win). Read them at the start of a session: they override Skill steps.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { dir: DIR }, required: ['dir'] },
  },
  {
    name: 'blahblah_library_skills',
    description: 'Lists the Skills in the user\'s Library and any proposed Library changes still waiting for the user\'s yes.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'blahblah_catalog',
    description:
      'The Script Catalog: reusable Scripts in the user\'s Library (description, props, sample image path) and the Scripts this project already has. Check it before writing a new Script, and reuse one that fits.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { dir: DIR }, required: ['dir'] },
  },
  {
    name: 'blahblah_catalog_import',
    description: 'Copies a Library Script into the project\'s scripts/ folder so clips can use it.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: { dir: DIR, name: { type: 'string' }, force: { type: 'boolean' } },
      required: ['dir', 'name'],
    },
  },
  {
    name: 'blahblah_script_promote',
    description:
      'Proposes a project Script for the Library (other videos can reuse it), with a description and a sample frame from the open app. It stays a proposal until the user says yes; then the user (or you, after their yes) runs library accept.',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: DIR,
        name: { type: 'string' },
        description: { type: 'string', description: 'What it shows and when to use it' },
        time: { type: 'number', description: 'Timeline time for the sample frame (default: middle of its first clip)' },
        force: { type: 'boolean' },
      },
      required: ['dir', 'name', 'description'],
    },
  },
  {
    name: 'blahblah_style_analyze',
    description:
      'Makes a Style Profile from Reference videos (local files the user gave): measures cut tempo, loudness and voice pacing, and saves a contact sheet, waveform and frames to study. The References are only analysed, never copied. Then look at the frames and fill the look with blahblah_style_set. A proposal until the user accepts it (library accept).',
    annotations: ADDITIVE,
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Base folder for relative file paths (usually the project)' },
        name: { type: 'string' },
        files: { type: 'array', items: { type: 'string' }, minItems: 1 },
        frames: { type: 'number', minimum: 1, maximum: 24 },
      },
      required: ['name', 'files'],
    },
  },
  {
    name: 'blahblah_style_set',
    description: `Fills the part of a Style Profile you judge by eye. look fields: ${Object.keys(LOOK_FIELDS).join(', ')} (text or an object each; empty string clears). rules: short sentences an edit in this style follows (replaces the list).`,
    annotations: IDEMPOTENT_EDIT,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        look: { type: 'object' },
        rules: { type: 'array', items: { type: 'string' } },
      },
      required: ['name'],
    },
  },
  {
    name: 'blahblah_style_show',
    description: 'One Style Profile (numbers, look, rules, study frame paths), or the list of profiles when name is left out.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
  },
];

// Every tool that removes or replaces work can first be run with dryRun: true.
for (const tool of TOOLS) {
  if (tool.annotations === DESTRUCTIVE && tool.name !== 'blahblah_checkpoint_restore') {
    tool.inputSchema.properties.dryRun = {
      type: 'boolean',
      description: 'Only report what would change; save nothing.',
    };
  }
}

// ─── helpers ────────────────────────────────────────────────────────────────

function requireDir(args) {
  return resolveProjectDir(args?.dir, { required: true });
}

/** A media path must stay inside the project: relative, no "..". */
function checkMediaPath(file) {
  if (typeof file !== 'string' || file.trim() === '') throw new Error('"file" is required.');
  if (path.isAbsolute(file) || /^[a-zA-Z]:[\\/]/.test(file)) {
    throw new Error('"file" must be relative to the project folder (e.g. media/clip.mp4).');
  }
  const normalized = path.posix.normalize(file.replace(/\\/g, '/'));
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error('"file" must stay inside the project folder.');
  }
  return normalized;
}

function numberOr(value, fallback, label) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`"${label}" must be a number.`);
  }
  return value;
}

/**
 * Resolves an output file path and makes sure it stays inside the project
 * directory and has an allowed extension. Prevents a prompt-injected client
 * from writing to arbitrary locations through `outFile`.
 */
function resolveOutFile(baseDir, outFile, extensions) {
  const resolved = path.resolve(baseDir, String(outFile));
  if (resolved === baseDir || !isInside(baseDir, resolved)) {
    throw new Error('outFile must be inside the project directory.');
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!extensions.includes(ext)) {
    throw new Error(`outFile must end with ${extensions.join(' or ')}.`);
  }
  return assertAllowedPath(resolved);
}

/** For a legacy `filePath` argument: the project is the parent of its "scripts" folder. */
function projectDirFromScriptPath(filePath) {
  const resolved = path.resolve(filePath);
  const parent = path.dirname(resolved);
  if (path.basename(parent) !== 'scripts') {
    throw new Error('Script files must be inside the project "scripts" folder.');
  }
  return path.dirname(parent);
}

async function scriptSchemaForEntity(dir, entity) {
  const comp = (entity.components || []).find((c) => c.type === 'ScriptComponent');
  if (!comp || !comp.scriptName) return null;
  return loadScriptSchema(dir, comp.scriptName);
}

// ─── tool implementations ───────────────────────────────────────────────────

export async function handleToolCall(name, args = {}) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Tool arguments must be an object.');
  }
  currentEditLabel = name.replace(/^blahblah_/, '');
  currentDryRun = args.dryRun === true;
  try {
    return await runTool(name, args);
  } catch (err) {
    if (!(err instanceof McpDryRun)) throw err;
    const { changes, problems } = err.preview;
    return { dryRun: true, wouldChange: formatProjectChange(changes), changes, problems };
  } finally {
    currentDryRun = false;
  }
}

async function runTool(name, args) {
  switch (name) {
    case 'blahblah_checkpoint_create': {
      const dir = requireDir(args);
      return await createCheckpoint(dir, { label: args.label || 'checkpoint' });
    }
    case 'blahblah_checkpoint_list': {
      return { checkpoints: await listCheckpoints(requireDir(args)) };
    }
    case 'blahblah_checkpoint_restore': {
      const dir = requireDir(args);
      const res = await restoreCheckpoint(dir, args.name || 'latest', { dryRun: args.confirm !== true });
      return { ...res, summary: formatProjectChange(res.changes) };
    }
    case 'blahblah_lesson_add': {
      const dir = requireDir(args);
      return await addLesson({
        text: args.text,
        key: args.key,
        value: args.value,
        skill: args.skill,
        scope: args.scope === 'project' ? 'project' : 'library',
        projectDir: dir,
        from: path.basename(dir),
      });
    }
    case 'blahblah_lesson_list': {
      return await listLessons({ projectDir: requireDir(args) });
    }
    case 'blahblah_library_skills': {
      const skills = await listLibrarySkills();
      const { changes } = await libraryStatus();
      return { skills, proposedChanges: changes };
    }
    case 'blahblah_catalog': {
      return await readCatalog({ projectDir: requireDir(args) });
    }
    case 'blahblah_catalog_import': {
      return await importLibraryScript(requireDir(args), args.name, { force: args.force === true });
    }
    case 'blahblah_script_promote': {
      return await promoteScript(requireDir(args), args.name, {
        description: args.description,
        time: args.time,
        force: args.force === true,
      });
    }
    case 'blahblah_style_analyze': {
      const base = args.dir ? resolveProjectDir(args.dir) : process.cwd();
      const files = (args.files || []).map((f) => assertAllowedPath(path.resolve(base, String(f))));
      const { dir, style } = await analyzeStyle({ name: args.name, files, frames: args.frames });
      return { dir, style };
    }
    case 'blahblah_style_set': {
      return await updateStyleLook(args.name, { look: args.look || {}, rules: args.rules });
    }
    case 'blahblah_style_show': {
      return args.name ? await readStyle(args.name) : { styles: await listStyles() };
    }
    case 'blahblah_review': {
      const dir = requireDir(args);
      // Lessons' review.* preferences first, then the arguments.
      const prefs = await loadPreferences({ projectDir: dir });
      const limits = {};
      for (const [key, limit] of [['review.target-lufs', 'targetLufs'], ['review.long-pause', 'longPauseSeconds'], ['review.subtitle-max-chars', 'subtitleMaxUnits'], ['review.subtitle-max-rate', 'subtitleMaxUnitsPerSecond']]) {
        const v = prefs.num(key, undefined);
        if (v !== undefined) limits[limit] = v;
      }
      if (args.targetLufs !== undefined) limits.targetLufs = Number(args.targetLufs);
      if (args.subtitleMaxChars !== undefined) limits.subtitleMaxUnits = Number(args.subtitleMaxChars);
      const style = args.style ? await readStyle(args.style) : null;
      const report = await runReview(dir, {
        video: args.video,
        reference: args.reference,
        every: args.every !== undefined ? Number(args.every) : 10,
        limits,
        extend: style ? async (r) => {
          if (!r.video) return;
          const own = await measureStyle(r.video.path);
          r.issues.push(...compareToStyle(own, style));
        } : undefined,
      });
      const { pauses, black, ...rest } = report;
      return rest;
    }
    case 'blahblah_render_audio': {
      const dir = requireDir(args);
      const start = numberOr(args.start, 0, 'start');
      const duration = numberOr(args.duration, NaN, 'duration');
      const payload = validateBridgeCommand({ type: 'render_audio', arg: { start, duration } });
      const sent = await sendFileCommand(dir, payload);
      const result = await waitForResult(dir, sent.id, { timeoutMs: Math.max(20000, duration * 2000), intervalMs: 50 });
      if (!result) throw new Error('The editor did not answer. Open this project in BlahBlah and try again.');
      if (!result.ok) throw new Error(result.error || 'The editor could not render the audio.');
      return {
        file: path.join(dir, '.aibridge', 'outbox', `${sent.id}.wav`),
        start,
        duration,
        loudness: result.loudness,
        fx: result.fx,
        note: 'YouTube plays at about -14 LUFS; keep the true peak at or below -1 dBFS.',
      };
    }
    case 'blahblah_timeline_ripple_insert': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) =>
        rippleInsert(project, { at: args.at, amount: args.amount, trackIds: args.trackIds || null })
      );
    }
    case 'blahblah_timeline_ripple_close': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) =>
        rippleClose(project, {
          start: args.start,
          end: args.end,
          trackIds: args.trackIds || null,
          removeInside: args.removeInside === true,
        })
      );
    }
    case 'blahblah_timeline_retime': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) =>
        retimeTimeline(project, { speed: args.speed, keepSpeedTracks: args.keepSpeedTracks || [] })
      );
    }
    case 'blahblah_cue_list': {
      const { project } = await loadProject(requireDir(args));
      return listCues(project, args.clip || null);
    }
    case 'blahblah_cue_set': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) => setCue(project, args.clip, { name: args.name, time: args.time, at: args.at }));
    }
    case 'blahblah_cue_remove': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) => removeCue(project, args.clip, args.name));
    }
    case 'blahblah_render_thumbnail': {
      const dir = requireDir(args);
      const out = resolveOutFile(dir, args.outFile || 'thumbnail.jpg', ['.jpg', '.jpeg']);
      const png = await requestEditorFramePng(dir, { time: args.time, maxSize: 0 });
      if (!png) throw new Error('The editor did not answer. Open this project in BlahBlah and try again.');
      return { time: args.time, ...(await writeThumbnailJpeg(png, out)) };
    }
    case 'blahblah_audio_fade': {
      const dir = requireDir(args);
      const clips = await updateProject(dir, (p) =>
        setClipFade(p, { id: args.clipId, fadeIn: args.fadeIn, fadeOut: args.fadeOut })
      );
      return { clips };
    }
    case 'blahblah_audio_duck': {
      const dir = requireDir(args);
      return await updateProject(dir, (p) =>
        setTrackDucking(p, {
          trackId: args.trackId,
          under: args.under,
          amountDb: args.amountDb,
          attack: args.attack,
          release: args.release,
          off: args.off === true,
        })
      );
    }
    case 'blahblah_timeline_cut_silence': {
      const dir = requireDir(args);
      const { project } = await loadProject(dir);
      const plan = await planClipSilenceCut(dir, project, {
        clipId: args.clipId,
        noiseDb: args.noiseDb ?? -35,
        minSilence: args.minSilence ?? 0.4,
        pad: args.pad ?? 0.1,
        minKeep: args.minKeep ?? 0.15,
      });
      if (args.dryRun === true) return plan;
      const res = await updateProject(dir, (p) =>
        cutClipSilence(p, {
          clipId: args.clipId,
          kept: plan.kept,
          ripple: args.ripple !== false,
          trackIds: Array.isArray(args.trackIds) && args.trackIds.length > 0 ? args.trackIds : null,
        })
      );
      return { ...plan, ...res };
    }
    case 'blahblah_timeline_cut_fillers': {
      const dir = requireDir(args);
      const { project } = await loadProject(dir);
      const plan = await planClipFillerCut(dir, project, {
        clipId: args.clipId, sensitivity: args.sensitivity ?? 0.5, skip: Array.isArray(args.skip) ? args.skip : [],
      });
      if (args.dryRun === true || !plan.fillers.some((f) => f.cut)) return plan;
      const res = await updateProject(dir, (p) =>
        cutClipSilence(p, { clipId: args.clipId, kept: plan.kept, ripple: args.ripple !== false, trackIds: args.trackIds })
      );
      return { ...plan, ...res };
    }
    case 'blahblah_clip_track_motion': {
      const dir = requireDir(args);
      const { project } = await loadProject(dir);
      const plan = await planMotionTrack(dir, project, {
        clipId: args.clipId, targetId: args.targetId, box: args.box, at: args.at, until: args.until,
        snap: args.center === true, followScale: args.followSize === true, followRotation: args.followTilt === true,
      });
      if (args.dryRun !== true) await updateProject(dir, (p) => applyMotionTrack(p, plan));
      const { keys: _keys, ...summary } = plan;
      return summary;
    }
    case 'blahblah_timeline_check': {
      const dir = requireDir(args);
      const { project } = await loadProject(dir);
      const problems = findChildrenOutsideParent(project);
      if (args.fix === true && problems.length > 0) {
        const res = await updateProject(dir, (p) =>
          detachChildren(p, problems.filter((x) => x.problem !== 'partly-outside').map((x) => x.id))
        );
        return { problems, ...res };
      }
      return { problems };
    }
    case 'blahblah_subtitle_export': {
      const dir = requireDir(args);
      const { project } = await loadProject(dir);
      const srt = subtitlesToSrt(project, { entityId: args.entityId });
      let srtFile = null;
      if (args.outFile) {
        srtFile = resolveOutFile(dir, args.outFile, ['.srt']);
        await atomicWriteFile(srtFile, srt);
      }
      return { srt, srtFile };
    }
    case 'blahblah_chapters': {
      const dir = requireDir(args);
      const { project } = await loadProject(dir);
      return buildChapters(project, {
        fromScripts: Array.isArray(args.fromScripts) ? args.fromScripts : [],
        ids: Array.isArray(args.ids) ? args.ids : [],
        intro: typeof args.intro === 'string' && args.intro ? args.intro : 'Intro',
      });
    }
    case 'blahblah_chapter_mark': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) => markChapter(project, args.clip, args.title));
    }
    case 'blahblah_history_list': {
      const dir = requireDir(args);
      return await listProjectHistory(dir);
    }
    case 'blahblah_history_restore': {
      const dir = requireDir(args);
      const snapshot = JSON.parse(await readProjectSnapshot(dir, args.file));
      currentEditLabel = `restore ${args.file}`;
      await updateProject(dir, (project) => {
        for (const key of Object.keys(project)) delete project[key];
        Object.assign(project, snapshot);
      });
      return { restored: args.file };
    }
    case 'blahblah_project_init': {
      const dir = requireDir(args);
      return await initProject({
        dir,
        name: args.name || 'Untitled Project',
        resolution: args.resolution || '1080p',
      });
    }
    case 'blahblah_project_inspect': {
      return await inspectProject(requireDir(args));
    }
    case 'blahblah_track_list': {
      const { project } = await loadProject(requireDir(args));
      return listTracks(project);
    }
    case 'blahblah_track_add': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) => addTrack(project, { name: args.name, id: args.id }));
    }
    case 'blahblah_track_remove': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) => {
        const before = (project.entities || []).length;
        const track = removeTrack(project, args.trackId);
        return { removedTrack: track, removedEntities: before - (project.entities || []).length };
      });
    }
    case 'blahblah_clip_add': {
      const dir = requireDir(args);
      const file = checkMediaPath(args.file);
      return await updateProject(dir, (project) => {
        const trackId = args.trackId || 'track-1';
        requireTrack(project, trackId);
        let audioTrackId = args.audioTrackId;
        if (audioTrackId) requireTrack(project, audioTrackId);
        else audioTrackId = (project.tracks || []).some((t) => t.id === 'track-2') ? 'track-2' : trackId;
        return addVideoClip(project, {
          file,
          name: args.name,
          trackId,
          audioTrackId,
          startTime: numberOr(args.startTime, 0, 'startTime'),
          duration: numberOr(args.duration, 5, 'duration'),
          includeAudio: args.includeAudio !== false,
        });
      });
    }
    case 'blahblah_audio_add': {
      const dir = requireDir(args);
      const file = checkMediaPath(args.file);
      return await updateProject(dir, (project) => {
        const trackId = args.trackId || 'track-3';
        requireTrack(project, trackId);
        return addAudioClip(project, {
          file,
          name: args.name,
          trackId,
          startTime: numberOr(args.startTime, 0, 'startTime'),
          duration: numberOr(args.duration, 5, 'duration'),
          volume: numberOr(args.volume, 1, 'volume'),
        });
      });
    }
    case 'blahblah_entity_add': {
      const dir = requireDir(args);
      const scriptName = sanitizeScriptName(args.scriptName);
      const schema = await loadScriptSchema(dir, scriptName);
      if (!schema) {
        throw new Error(
          `Script "${scriptName}" not found in scripts/. Create it first with blahblah_script_create or blahblah_script_write.`
        );
      }
      const props = args.props ?? {};
      if (typeof props !== 'object' || Array.isArray(props)) throw new Error('"props" must be an object.');
      const propErrors = validateEntityProps(schema, props);
      if (propErrors.length > 0) throw new Error(`Invalid props:\n${propErrors.join('\n')}`);

      return await updateProject(dir, (project) => {
        const trackId = args.trackId || 'track-1';
        requireTrack(project, trackId);
        return addScriptEntity(project, {
          name: args.name,
          scriptName,
          trackId,
          startTime: numberOr(args.startTime, 0, 'startTime'),
          duration: numberOr(args.duration, 5, 'duration'),
          props,
        });
      });
    }
    case 'blahblah_entity_set_prop': {
      const dir = requireDir(args);
      const { project: current } = await loadProject(dir);
      const target = findEntity(current, args.entityId);
      if (!target) throw new Error(`Entity "${args.entityId}" not found.`);
      const schema = await scriptSchemaForEntity(dir, target);

      const updatedProps = await updateProject(dir, (project) =>
        setEntityProp(project, target.id, args.propName, args.propValue, { schema })
      );
      return {
        entityId: target.id,
        updatedProps,
        ...(schema ? {} : { warning: 'The entity script was not found or declares no props, so the value was not checked.' }),
      };
    }
    case 'blahblah_entity_set_transform': {
      const dir = requireDir(args);
      const updates = {};
      for (const key of ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity']) {
        if (args[key] !== undefined) updates[key] = args[key];
      }
      if (Object.keys(updates).length === 0) throw new Error('Give at least one of x, y, scaleX, scaleY, rotation, opacity.');
      return await updateProject(dir, (project) => {
        const entity = findEntity(project, args.entityId);
        if (!entity) throw new Error(`Entity "${args.entityId}" not found.`);
        const transform = setEntityTransform(project, entity.id, updates);
        return { entityId: entity.id, transform };
      });
    }
    case 'blahblah_entity_remove': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) => removeEntity(project, args.entityId));
    }
    case 'blahblah_keyframe_add': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) =>
        addKeyframe(project, args.entityId, {
          trackKey: args.trackKey || 'Transform',
          field: args.field,
          time: args.time,
          value: args.value,
          ease: args.ease || 'linear',
        })
      );
    }
    case 'blahblah_keyframe_list': {
      const { project } = await loadProject(requireDir(args));
      return listKeyframes(project, args.entityId);
    }
    case 'blahblah_keyframe_remove': {
      const dir = requireDir(args);
      if (!Array.isArray(args.keyframeIds) || args.keyframeIds.length === 0) {
        throw new Error('"keyframeIds" must be a non-empty array of keyframe ids.');
      }
      return await updateProject(dir, (project) => {
        const entity = findEntity(project, args.entityId);
        if (!entity) throw new Error(`Entity "${args.entityId}" not found.`);
        return removeKeyframes(project, entity.id, args.keyframeIds);
      });
    }
    case 'blahblah_script_list': {
      return await listScripts(requireDir(args));
    }
    case 'blahblah_script_read': {
      return await readScript(requireDir(args), args.name);
    }
    case 'blahblah_script_create': {
      return await createScript({
        dir: requireDir(args),
        name: args.name,
        type: args.type || 'canvas',
        overwrite: args.overwrite === true,
      });
    }
    case 'blahblah_script_write': {
      return await writeScript({
        dir: requireDir(args),
        name: args.name,
        code: args.code,
        overwrite: args.overwrite === true,
      });
    }
    case 'blahblah_script_validate': {
      if (typeof args.code === 'string') {
        return await validateScript(args.code);
      }
      if (args.name) {
        const script = await readScript(requireDir(args), args.name);
        return await validateScript(script.filePath, { baseDir: requireDir(args) });
      }
      if (args.filePath) {
        const baseDir = args.dir ? requireDir(args) : projectDirFromScriptPath(args.filePath);
        return await validateScript(args.filePath, { baseDir });
      }
      throw new Error('Give `code`, or `dir` and `name`, or a `filePath` inside a scripts folder.');
    }
    case 'blahblah_render_frame': {
      const dir = requireDir(args);
      const time = args.time;
      if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
        throw new Error('"time" must be a number >= 0.');
      }
      const { project } = await loadProject(dir);
      const evaluated = evaluateTimelineAtTime(project, time);
      const diagnostics = diagnoseFrameLayout(project, time);
      const isExplicitSvg = args.format === 'svg' || (!args.format && /\.svg$/i.test(args.outFile || ''));
      const source = args.source || (isExplicitSvg ? 'schematic' : 'editor');
      const timeoutMs = Math.min(Math.max(numberOr(args.timeoutMs, 500, 'timeoutMs'), 50), 30000);

      if (source === 'editor') {
        try {
          const payload = validateBridgeCommand({
            type: 'render_frame',
            arg: { time, format: 'png', ...(args.maxSize !== undefined ? { maxSize: args.maxSize } : {}) },
          });
          const sent = await sendFileCommand(dir, payload);
          const port = Number(process.env.BLAHBLAH_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;
          sendHttpCommand(payload, port, { projectDir: dir }).catch(() => {});

          const result = await waitForResult(dir, sent.id, { timeoutMs, intervalMs: 30 });
          if (result && result.ok) {
            let pngBase64 = result.pngBase64;
            if (!pngBase64) {
              const pngPath = path.resolve(dir, '.aibridge', 'outbox', `${sent.id}.png`);
              try {
                const buf = await fs.readFile(pngPath);
                pngBase64 = buf.toString('base64');
              } catch {
                // unreadable
              }
            }
            if (pngBase64) {
              let pngFile = null;
              if (args.outFile) {
                pngFile = resolveOutFile(dir, args.outFile, ['.png']);
                await atomicWriteFile(pngFile, Buffer.from(pngBase64, 'base64'));
              }
              return {
                ...evaluated,
                fidelity: 'editor',
                note: 'Real composited frame rendered through open BlahBlah editor.',
                format: 'png',
                width: result.width,
                height: result.height,
                pngBase64,
                pngFile,
                diagnostics,
              };
            }
          }
        } catch {
          // Fall through to schematic frame
        }
      }

      const fidelity = {
        fidelity: 'schematic',
        note:
          source === 'schematic'
            ? 'Schematic preview: entities are drawn as boxes at their evaluated transform. Script output is not rendered.'
            : 'Editor did not respond within timeout; fell back to schematic preview: entities are drawn as boxes at their evaluated transform. Script output is not rendered.',
      };
      const wantsPng = args.format === 'png' || (!args.format && /\.png$/i.test(args.outFile || ''));
      if (wantsPng) {
        const buf = renderFramePng(project, time);
        let pngFile = null;
        if (args.outFile) {
          pngFile = resolveOutFile(dir, args.outFile, ['.png']);
          await atomicWriteFile(pngFile, buf);
        }
        return { ...evaluated, ...fidelity, format: 'png', pngBase64: buf.toString('base64'), pngFile, diagnostics };
      }
      const svg = renderFrameSvg(project, time);
      if (args.outFile) {
        const svgFile = resolveOutFile(dir, args.outFile, ['.svg']);
        await atomicWriteFile(svgFile, svg);
        return { ...evaluated, ...fidelity, format: 'svg', svgFile, diagnostics };
      }
      return { ...evaluated, ...fidelity, diagnostics };
    }
    case 'blahblah_export_plan': {
      const dir = requireDir(args);
      const outputPath = resolveOutFile(dir, args.outFile || 'output.mp4', ['.mp4']);
      return await exportWithFfmpeg({
        projectDir: dir,
        outputPath,
        quality: args.quality || 'high',
        fps: numberOr(args.fps, 60, 'fps'),
      });
    }
    case 'blahblah_live_control': {
      const dir = requireDir(args);
      const payload = validateBridgeCommand({ type: args.command, arg: args.arg });
      const waitMs = Math.min(Math.max(numberOr(args.waitMs, 0, 'waitMs'), 0), 30000);

      const sent = await sendFileCommand(dir, payload);
      const port = Number(process.env.BLAHBLAH_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;

      let http = null;
      let httpError = null;
      try {
        http = await sendHttpCommand(payload, port, { projectDir: dir });
      } catch (err) {
        httpError = err.message;
      }

      const applied = waitMs > 0 ? await waitForResult(dir, sent.id, { timeoutMs: waitMs }) : null;
      const delivered = Boolean(http && http.delivered) || applied !== null;

      return {
        status: delivered ? 'delivered' : 'queued',
        delivered,
        commandId: sent.id,
        payload,
        applied,
        ...(delivered
          ? {}
          : {
              note:
                'The command was written to .aibridge/inbox, but no running BlahBlah editor acknowledged it, so nothing has happened yet.' +
                (httpError ? ` (Live bridge: ${httpError})` : ''),
            }),
      };
    }
    case 'blahblah_subtitle_analyze': {
      const dir = requireDir(args);
      const rel = checkMediaPath(args.file);
      const mediaPath = path.join(dir, rel);
      assertAllowedPath(dir, mediaPath, 'mediaPath');
      return await analyzeAudioSpeechSpans(mediaPath, {
        startTime: numberOr(args.startTime, 0, 'startTime'),
        duration: args.duration !== undefined ? numberOr(args.duration, undefined, 'duration') : undefined,
        noiseDb: numberOr(args.noiseDb, -32, 'noiseDb'),
        minSilenceSeconds: numberOr(args.minSilenceSeconds, 0.25, 'minSilenceSeconds'),
        voiceOnly: args.voiceOnly !== false,
      });
    }
    case 'blahblah_subtitle_list': {
      const dir = requireDir(args);
      const { project } = await loadProject(dir);
      return listSubtitles(project, { entityId: args.entityId });
    }
    case 'blahblah_subtitle_set': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) =>
        setSubtitles(project, {
          entityId: args.entityId,
          phrases: args.phrases,
          srt: args.srt,
          mode: args.mode || 'replace',
          granularity: args.granularity || 'phrase',
          maxWords: args.maxWords !== undefined ? numberOr(args.maxWords, undefined, 'maxWords') : undefined,
          trackId: args.trackId,
          name: args.name || 'Subtitles',
          startTime: numberOr(args.startTime, 0, 'startTime'),
          duration: args.duration !== undefined ? numberOr(args.duration, undefined, 'duration') : undefined,
        })
      );
    }
    case 'blahblah_subtitle_add': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) =>
        addSubtitlePhrase(project, {
          entityId: args.entityId,
          startTime: numberOr(args.startTime, undefined, 'startTime'),
          endTime: numberOr(args.endTime, undefined, 'endTime'),
          text: args.text,
          language: args.language,
          emphasis: args.emphasis,
        })
      );
    }
    case 'blahblah_subtitle_clear': {
      const dir = requireDir(args);
      return await updateProject(dir, (project) =>
        clearSubtitles(project, { entityId: args.entityId })
      );
    }
    case 'blahblah_subtitle_snap': {
      const dir = requireDir(args);
      const rel = checkMediaPath(args.file);
      const mediaPath = path.join(dir, rel);
      assertAllowedPath(dir, mediaPath, 'mediaPath');
      const { project } = await loadProject(dir);
      const current = listSubtitles(project, { entityId: args.entityId });
      const snapped = await snapSubtitlesToAudio(mediaPath, current.phrases, {
        windowSeconds: numberOr(args.windowSeconds, 0.25, 'windowSeconds'),
        voiceOnly: args.voiceOnly !== false,
      });
      return await updateProject(dir, (p) =>
        setSubtitles(p, { entityId: args.entityId, phrases: snapped, mode: 'replace' })
      );
    }
    default: {
      const err = new Error(`Unknown tool: ${name}`);
      err.code = -32602;
      throw err;
    }
  }
}

/**
 * Converts a tool result into MCP content blocks. A PNG is sent as an image
 * block instead of base64 text inside the JSON (which costs far more tokens).
 */
export function toMcpContent(result) {
  const content = [];
  let data = result;
  if (result && typeof result === 'object' && typeof result.pngBase64 === 'string') {
    const { pngBase64, ...rest } = result;
    data = { ...rest, imageIncluded: true };
    content.push({ type: 'image', data: pngBase64, mimeType: 'image/png' });
  }
  content.unshift({ type: 'text', text: JSON.stringify(data, null, 2) });
  return content;
}

// ─── JSON-RPC server over stdio ─────────────────────────────────────────────

export function startMcpServer({ input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, output, terminal: false });

  const send = (message) => {
    output.write(JSON.stringify(message) + '\n');
  };

  const handleRequest = async (request) => {
    const { id, method, params } = request;
    const isRequest = id !== undefined && id !== null;

    try {
      if (method === 'initialize') {
        const requested = params?.protocolVersion;
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
            capabilities: { tools: {} },
            serverInfo: { name: 'blahblah-mcp-server', version: SERVER_VERSION },
          },
        });
        return;
      }

      if (method === 'ping') {
        if (isRequest) send({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (typeof method === 'string' && method.startsWith('notifications/')) return;

      if (method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;
      }

      if (method === 'tools/call') {
        const toolName = params?.name;
        if (typeof toolName !== 'string' || !TOOLS.some((t) => t.name === toolName)) {
          send({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          });
          return;
        }

        try {
          const result = await handleToolCall(toolName, params?.arguments ?? {});
          send({ jsonrpc: '2.0', id, result: { content: toMcpContent(result) } });
        } catch (err) {
          // Tool failures are reported inside the result so the model can read
          // the message and correct its next call.
          send({
            jsonrpc: '2.0',
            id,
            result: { isError: true, content: [{ type: 'text', text: `Error: ${err.message}` }] },
          });
        }
        return;
      }

      if (isRequest) {
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    } catch (err) {
      if (isRequest) {
        send({ jsonrpc: '2.0', id, error: { code: -32603, message: err.message } });
      }
    }
  };

  // Tool calls run strictly one after another, so two quick calls from a client
  // can never edit the same project at the same time.
  let toolQueue = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let request;
    try {
      request = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }

    if (request.method === 'tools/call') {
      toolQueue = toolQueue.then(() => handleRequest(request)).catch(() => {});
    } else {
      handleRequest(request).catch(() => {});
    }
  });

  return rl;
}