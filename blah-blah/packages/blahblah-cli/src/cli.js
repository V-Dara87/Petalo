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
  requireTrack,
  validateEntityProps,
  loadScriptSchema,
  sanitizeScriptName,
  addVideoClip,
  addAudioClip,
  addScriptEntity,
  removeEntity,
  setEntityProp,
  setEntityTransform,
  findEntity,
  addKeyframe,
  listKeyframes,
  removeKeyframes,
  createScript,
  listScripts,
  validateScript,
  evaluateTimelineAtTime,
  renderFrameSvg,
  renderFramePng,
  diagnoseFrameLayout,
  exportWithFfmpeg,
  atomicWriteFile,
  sendFileCommand,
  sendHttpCommand,
  waitForResult,
  startBridgeServer,
  validateBridgeCommand,
  DEFAULT_BRIDGE_PORT,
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
  defaultLibraryDir,
  initLibrary,
  refreshLibraryTemplates,
  listLibrarySkills,
  linkLibrarySkills,
  libraryStatus,
  libraryDiff,
  acceptLibraryChanges,
  rejectLibraryChanges,
  createLibrarySkill,
  addLesson,
  removeLesson,
  listLessons,
  loadPreferences,
  promoteScript,
  importLibraryScript,
  readCatalog,
  extractFrame,
  analyzeStyle,
  readStyle,
  listStyles,
  updateStyleLook,
  measureStyle,
  compareToStyle,
} from '../../blahblah-core/src/index.js';

// Label of the command being run, recorded with every project.json backup
// (.blahblah-history/) so `blahblah history list` says what each edit was.
let currentEditLabel = 'cli edit';
// --dry-run (or a destructive command without --yes): the edit runs on a
// copy, and what it would change is printed instead of saved.
class DryRunStop extends Error {
  constructor(preview, needsYes) {
    super('dry run');
    this.preview = preview;
    this.needsYes = needsYes;
  }
}
let dryRunMode = null; // null | 'dry-run' | 'needs-yes'
const updateProject = async (dir, mutator, options = {}) => {
  if (dryRunMode) throw new DryRunStop(await previewProjectUpdate(dir, mutator), dryRunMode === 'needs-yes');
  return updateProjectFile(dir, mutator, { label: currentEditLabel, ...options });
};

// Edits that remove or replace work: they show what they would do and wait
// for the same command again with --yes.
function isDestructive(command, subcommand, options) {
  const key = `${command} ${subcommand}`;
  if (['entity remove', 'track remove', 'subtitle clear', 'history restore'].includes(key)) return true;
  return key === 'timeline ripple-close' && options['remove-inside'] === true;
}

function printDryRun(stop, options) {
  const { changes, problems } = stop.preview;
  if (options.json) {
    printOutput({ dryRun: true, needsYes: stop.needsYes, changes, problems }, options);
  } else {
    console.log(stop.needsYes
      ? 'This edit removes or replaces work, so nothing was changed yet. It would do:'
      : 'Dry run: nothing was changed. The edit would do:');
    console.log(formatProjectChange(changes).replace(/^/gm, '  '));
    if (problems.length) console.log(`⚠ It would also break project.json:\n  - ${problems.join('\n  - ')}`);
    if (stop.needsYes) console.log('Run the same command again with --yes to apply it.');
  }
  process.exitCode = stop.needsYes ? 2 : 0;
}

function listOption(options, key) {
  const v = options[key];
  if (v === undefined || v === true) return [];
  return String(v).split(',').map((x) => x.trim()).filter(Boolean);
}

const round2 = (n) => Math.round(n * 100) / 100;

/** A bridge arg from the command line: JSON when it looks like JSON. */
function parseBridgeArg(raw) {
  if (typeof raw !== 'string') return raw;
  const t = raw.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      return JSON.parse(t);
    } catch (err) {
      throw new Error(`--arg looks like JSON but does not parse: ${err.message}`);
    }
  }
  return raw;
}

/** Send a command to the open editor and wait for its answer. */
async function askEditor(projectDir, command, { timeoutMs = 10000 } = {}) {
  const payload = validateBridgeCommand(command);
  const sent = await sendFileCommand(projectDir, payload);
  const result = await waitForResult(projectDir, sent.id, { timeoutMs, intervalMs: 50 });
  if (!result) {
    throw new Error('The editor did not answer. Open this project in BlahBlah and try again.');
  }
  if (!result.ok) throw new Error(result.error || 'The editor reported an error.');
  return { id: sent.id, result };
}

function parseArgs(args) {
  const options = {};
  const positional = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] === '-m' ? '--m' : args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      if (key.startsWith('no-')) {
        options[key.slice(3)] = false;
      } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        options[key] = args[i + 1];
        i++;
      } else {
        options[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  return { positional, options };
}

function numberOption(options, key, fallback) {
  if (options[key] === undefined) return fallback;
  const n = Number(options[key]);
  if (options[key] === true || !Number.isFinite(n)) {
    throw new Error(`--${key} must be a number (got ${JSON.stringify(options[key])}).`);
  }
  return n;
}

function printOutput(data, options, message = '') {
  if (options.json) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    if (message) console.log(message);
    if (data !== undefined && data !== null && typeof data === 'object') {
      console.log(JSON.stringify(data, null, 2));
    } else if (data) {
      console.log(data);
    }
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const { positional, options } = parseArgs(argv);
  const command = positional[0];
  const subcommand = positional[1];
  const projectDir = path.resolve(options.dir || process.cwd());
  currentEditLabel = [command, subcommand].filter(Boolean).join(' ') || 'cli edit';
  dryRunMode = options['dry-run'] === true ? 'dry-run'
    : (options.yes !== true && isDestructive(command, subcommand, options) ? 'needs-yes' : null);

  if (!command || command === 'help' || options.help) {
    console.log(`
blahblah CLI — Automation & Tooling for BlahBlah Video Editor

Usage:
  blahblah project init [name] [--dir <path>] [--res <1080p|4k|reels|square>] [--json]
  blahblah project inspect [--dir <path>] [--json]

  blahblah track list [--dir <path>] [--json]
  blahblah track add <name> [--dir <path>] [--json]
  blahblah track remove <id> [--dir <path>] [--json]

  blahblah clip add --file <path> [--name <name>] [--track <id>] [--start <sec>] [--duration <sec>] [--dir <path>] [--json]
  blahblah clip track-motion --id <video clip> --target <clip> --box <x,y,w,h> [--at <sec>] [--until <sec>]
                             [--center] [--follow-size] [--follow-tilt] [--dry-run] [--dir <path>] [--json]
      (makes the target clip follow what is inside the box, e.g. a face; box in project pixels from the
       top-left of the frame at --at. Track after cutting pauses: cuts do not move the keyframes)
  blahblah entity add --name <name> --script <scriptName> [--track <id>] [--start <sec>] [--duration <sec>] [--props <json>] [--dir <path>] [--json]
  blahblah entity remove <id> [--dir <path>] [--json]
  blahblah entity set-prop --id <id> --prop <key=val> [--dir <path>] [--json]
  blahblah entity set-transform --id <id> [--x <n>] [--y <n>] [--scale <n>] [--rot <deg>] [--opacity <n>] [--dir <path>] [--json]

  blahblah keyframe add --id <id> --field <name> --time <sec> --value <val> [--ease <ease>] [--track-key <key>] [--dir <path>] [--json]
  blahblah keyframe list --id <id> [--dir <path>] [--json]

  blahblah subtitle list [--id <entityId>] [--dir <path>] [--json]
  blahblah subtitle analyze --file <mediaPath> [--start <sec>] [--duration <sec>] [--noise-db <-32>] [--min-silence <0.25>] [--json]
  blahblah subtitle set [--id <entityId>] [--phrases <json>] [--file <json|srt>] [--mode <replace|append>] [--granularity <phrase|short|word>] [--max-words <n>] [--track <id>] [--name <name>] [--start <sec>] [--duration <sec>] [--dir <path>] [--json]
  blahblah subtitle add --id <entityId> --start <sec> --end <sec> --text <text> [--lang <code>] [--emphasis] [--dir <path>] [--json]
  blahblah subtitle clear --id <entityId> [--dir <path>] [--json]

  blahblah script new <name> [--type <canvas|motion|react|codesnippet>] [--force] [--dir <path>] [--json]
  blahblah script list [--dir <path>] [--json]
  blahblah script check <file> [--json]
  blahblah script promote <Name> [--description <text>] [--time <sec>] [--image <png>] [--force] [--dir <path>]
      (proposes the project's Script for the Library, with a sample frame from the open app)
  blahblah catalog [--dir <path>] [--json]        (the Script Catalog: reuse before writing a new Script)
  blahblah catalog import <Name> [--force] [--dir <path>]
  blahblah style analyze --name <style> --file <ref.mp4[,ref2.mp4]> [--frames 8]
      (Style Profile from References: cut tempo, loudness, pacing, plus a sheet, waveform and frames
       to study; the References themselves are not copied)
  blahblah style list | style show <name> | style set <name> --look '<json>' [--rules '<json array>']
      (look fields: subtitles, titles, emphasis, music, sfx, layout)
  blahblah review --video <file> --style <name>   (also compares cut tempo and pacing with the style)
  blahblah reference frame --file <video> --time <sec> [--out <png>]   (one Reference frame to study)

  blahblah render frame --time <sec> [--out <file>] [--format <png|svg>] [--source <editor|schematic|auto>] [--max-size <px, 0=full>] [--dir <path>] [--json]
  blahblah render export [--out <file.mp4>] [--quality <high|ultra>] [--dir <path>] [--json]

  blahblah render thumbnail --time <sec> [--out <file.jpg>] [--dir <path>] [--json]
      (YouTube thumbnail: the real frame, cropped to 1280x720 JPG under 2 MB; the app must be open)

  blahblah render audio --start <sec> --duration <sec> [--out <file.wav>] [--dir <path>] [--json]
      (renders the mix in the open editor and reports its loudness in LUFS)

  blahblah timeline ripple-insert --at <sec> --amount <sec> [--tracks <id,id>] [--dir <path>] [--json]
  blahblah timeline ripple-close --start <sec> --end <sec> [--tracks <id,id>] [--remove-inside] [--dir <path>] [--json]
  blahblah timeline retime --speed <1.2> [--keep-speed <musicTrack,...>] [--dir <path>] [--json]
      (the whole video faster/slower: clips, media, keyframes, cues, subtitles and fades together)
  blahblah cue list [--id <clip>] [--dir <path>] [--json]
  blahblah cue set --id <clip> --name <name> (--time <sec from clip start> | --at <timeline sec>) [--dir <path>]
  blahblah cue remove --id <clip> --name <name> [--dir <path>]
      (a Cue is a named moment a script reads: cue.progress('grass', 0.35); a flag on the clip in the app)
  blahblah audio fade --id <clip> [--in <sec>] [--out <sec>] [--dir <path>] [--json]
  blahblah audio duck --track <musicTrack> --under <voiceTrack,...> [--amount <-12 dB>] [--attack <0.25>] [--release <0.6>] [--dir <path>] [--json]
  blahblah audio duck --track <musicTrack> --off
      (fades and ducking are heard in the preview and the export)

  blahblah timeline cut-silence --id <clip> [--noise-db <-35>] [--min-silence <0.4>] [--pad <0.1>] [--min-keep <0.15>]
                                [--no-ripple] [--tracks <id,id>] [--dry-run] [--dir <path>] [--json]
      (cuts the pauses out of a voice/video clip, closes the gaps, cuts its subtitle clips too)
  blahblah timeline cut-fillers --id <clip> [--sensitivity <0.5>] [--skip <n,n>]
                                [--no-ripple] [--tracks <id,id>] [--dry-run] [--dir <path>] [--json]
      (cuts held "umm / uhh / えー" sounds, found by sound in any language; list them with --dry-run,
       then leave some in with --skip 2,5)
  blahblah timeline check [--fix] [--dir <path>] [--json]
      (children outside their parent clip are silent/invisible there; --fix detaches them)

  blahblah subtitle export [--id <entityId>] [--out <file.srt>] [--dir <path>]
  blahblah chapters [--from <scriptName,...>] [--ids <id,...>] [--intro <title>] [--dir <path>] [--json]
  blahblah chapters mark --id <clip> --title <text>   (empty --title unmarks)

  blahblah history list [--dir <path>] [--json]
  blahblah history restore <snapshot-file> [--dir <path>]
      (every CLI/MCP edit keeps the project.json it replaced in .blahblah-history/)

  blahblah checkpoint create [--label <text>] [--dir <path>]
  blahblah checkpoint list [--dir <path>] [--json]
  blahblah checkpoint restore [<name>|latest] [--yes] [--dir <path>]
      (take one before an AI editing session; restore undoes the whole session, scripts included)

  blahblah review [--video <exported.mp4>] [--reference <file>] [--every <sec>] [--target-lufs <-14>]
                  [--long-pause <1.5>] [--subtitle-max-chars <28>] [--dir <path>] [--json]
      (Quality Check: loudness, long pauses, black frames, subtitles, clip structure,
       plus a contact sheet of frames; writes .blahblah-review/<time>/REPORT.md)

  blahblah library init [--library <path>] [--no-git] [--no-link]
      (the Library: Skills, Lessons, Styles, Scripts for every project; default Documents/Petalo Library,
       or PETALO_LIBRARY; Skills are linked into ~/.claude/skills)
  blahblah library status | diff [paths] | accept [-m <why>] [paths] | reject --yes [paths] | link | refresh | path
      (a Skill/Script/Style change is a proposal until library accept)
  blahblah skill list | skill new <name> --description "<what>. Use when <trigger>."
  blahblah lesson add --text "<what to do>" [--key <pref> --value <v>] [--skill <name>] [--project] [--dir <path>]
  blahblah lesson list [--dir <path>] [--json]  |  lesson remove <id> [--project]
      (preference keys become CLI defaults: cut-silence.noise-db/.min-silence/.pad/.min-keep,
       duck.amount/.attack/.release, fade.in/.out, review.target-lufs/.subtitle-max-chars/.long-pause)

  Every edit takes --dry-run (show what would change, save nothing). Edits that remove or
  replace work (entity remove, track remove, subtitle clear, history restore,
  ripple-close --remove-inside) only show what they would do until run again with --yes.

  blahblah bridge send --cmd <seek|reload|select|render_frame|reload_project|render_audio> [--arg <val|json>] [--dir <path>]
  blahblah bridge start [--port <9876>]

  After editing project.json from the CLI, the open editor loads it on its own
  (as one Ctrl+Z-able step); 'bridge send --cmd reload_project' forces it now.
`);
    return;
  }

  // Preferred values the user taught through Lessons are the defaults below.
  const libDir = typeof options.library === 'string' ? path.resolve(options.library) : defaultLibraryDir();
  const prefs = await loadPreferences({ projectDir, libraryDir: libDir });

  try {
    // ─── PROJECT COMMANDS ──────────────────────────────────────────────────
    if (command === 'project') {
      if (subcommand === 'init') {
        const name = positional[2] || 'Untitled Project';
        const res = await initProject({
          dir: projectDir,
          name,
          resolution: options.res || '1080p',
        });
        printOutput(res.project, options, `✓ Initialized project "${name}" at ${res.projectDir}`);
        return;
      }
      if (subcommand === 'inspect') {
        const inspected = await inspectProject(projectDir);
        printOutput(inspected, options);
        return;
      }
      throw new Error(`Unknown project subcommand: "${subcommand}"`);
    }

    // ─── TRACK COMMANDS ────────────────────────────────────────────────────
    if (command === 'track') {
      if (subcommand === 'list') {
        const { project } = await loadProject(projectDir);
        const tracks = listTracks(project);
        printOutput(tracks, options);
        return;
      }
      if (subcommand === 'add') {
        const name = positional[2] || options.name;
        const newTrack = await updateProject(projectDir, (project) => addTrack(project, { name, id: options.id }));
        printOutput(newTrack, options, `✓ Added track "${newTrack.name}" (${newTrack.id})`);
        return;
      }
      if (subcommand === 'remove') {
        const trackId = positional[2] || options.id;
        const removed = await updateProject(projectDir, (project) => removeTrack(project, trackId));
        printOutput(removed, options, `✓ Removed track "${trackId}"`);
        return;
      }
      throw new Error(`Unknown track subcommand: "${subcommand}"`);
    }

    // ─── CLIP COMMANDS ─────────────────────────────────────────────────────
    if (command === 'clip') {
      if (subcommand === 'add') {
        const file = options.file;
        if (!file || file === true) throw new Error('--file is required for clip add');
        const startTime = numberOption(options, 'start', 0);
        const duration = numberOption(options, 'duration', 5);
        const clipRes = await updateProject(projectDir, (project) => {
          const trackId = options.track || 'track-1';
          requireTrack(project, trackId);
          return addVideoClip(project, {
            file,
            name: options.name,
            trackId,
            startTime,
            duration,
            includeAudio: options.audio !== false,
          });
        });
        printOutput(clipRes, options, `✓ Added clip "${clipRes.video.name}"`);
        return;
      }
      if (subcommand === 'track-motion') {
        const clipId = options.id || positional[2];
        if (!clipId || clipId === true) throw new Error('--id <video clip> is required.');
        if (!options.target || options.target === true) throw new Error('--target <clip> is required: the clip that should follow.');
        const box = listOption(options, 'box').map(Number);
        if (box.length !== 4 || !box.every(Number.isFinite)) throw new Error('--box must be x,y,w,h in project pixels, e.g. --box 800,200,240,300.');
        const { project } = await loadProject(projectDir);
        const plan = await planMotionTrack(projectDir, project, {
          clipId,
          targetId: options.target,
          box: { x: box[0], y: box[1], w: box[2], h: box[3] },
          at: options.at === undefined ? undefined : numberOption(options, 'at', 0),
          until: options.until === undefined ? undefined : numberOption(options, 'until', 0),
          snap: options.center === true,
          followScale: options['follow-size'] === true,
          followRotation: options['follow-tilt'] === true,
        });
        const dry = options['dry-run'] === true;
        if (!dry) await updateProject(projectDir, (p) => applyMotionTrack(p, plan));
        let msg = `${dry ? 'Would make' : '✓'} "${plan.targetName}" follow${dry ? '' : 's'} the box from ${plan.from}s to ${plan.to}s (${plan.keyframes.x} position keys).`;
        if (plan.lostAt !== null) msg += `\n⚠ Lost it at ${plan.lostAt}s and did not find it again; draw a new box there and track again with --at.`;
        else if (plan.lostFrames > 0) msg += `\n  Hidden for ${plan.lostFrames} frame(s); the path was drawn straight across.`;
        const { keys: _keys, ...summary } = plan; // hundreds of lines; they are in project.json
        printOutput(summary, options, msg);
        return;
      }
      throw new Error(`Unknown clip subcommand: "${subcommand}"`);
    }

    // ─── ENTITY COMMANDS ───────────────────────────────────────────────────
    if (command === 'entity') {
      if (subcommand === 'add') {
        let props = {};
        if (options.props) {
          try {
            props = JSON.parse(options.props);
          } catch (err) {
            throw new Error(`--props must be valid JSON: ${err.message}`);
          }
          if (!props || typeof props !== 'object' || Array.isArray(props)) {
            throw new Error('--props must be a JSON object, e.g. \'{"title":"Hi"}\'.');
          }
        }
        const scriptName = options.script || positional[2];
        const startTime = numberOption(options, 'start', 0);
        const duration = numberOption(options, 'duration', 5);

        // If the script exists, check the props against what it declares.
        // (A script that does not exist yet is allowed so it can be written afterwards.)
        const schema = scriptName ? await loadScriptSchema(projectDir, scriptName) : null;
        if (schema) {
          const propErrors = validateEntityProps(schema, props);
          if (propErrors.length > 0) throw new Error(`Invalid props:\n${propErrors.join('\n')}`);
        } else if (scriptName) {
          console.error(`Warning: script "${sanitizeScriptName(scriptName)}" was not found in scripts/ (create it with 'blahblah script new').`);
        }

        const entity = await updateProject(projectDir, (project) => {
          const trackId = options.track || 'track-1';
          requireTrack(project, trackId);
          return addScriptEntity(project, {
            name: options.name || positional[2],
            scriptName,
            trackId,
            startTime,
            duration,
            props,
          });
        });
        printOutput(entity, options, `✓ Added entity "${entity.name}" (${entity.id})`);
        return;
      }
      if (subcommand === 'remove') {
        const entityId = positional[2] || options.id;
        const rm = await updateProject(projectDir, (project) => removeEntity(project, entityId));
        printOutput(rm, options, `✓ Removed entity "${entityId}"`);
        return;
      }
      if (subcommand === 'set-prop') {
        const entityId = options.id || positional[2];
        const propArg = options.prop;
        if (!propArg || !propArg.includes('=')) {
          throw new Error('--prop <name=value> is required');
        }
        const [propName, ...valParts] = propArg.split('=');
        const valStr = valParts.join('=');
        let parsedVal = valStr;
        try {
          parsedVal = JSON.parse(valStr);
        } catch {
          // keep as string
        }
        const { project: current } = await loadProject(projectDir);
        const target = findEntity(current, entityId);
        if (!target) throw new Error(`Entity "${entityId}" not found.`);
        const scriptComp = (target.components || []).find((c) => c.type === 'ScriptComponent');
        const schema = scriptComp?.scriptName ? await loadScriptSchema(projectDir, scriptComp.scriptName) : null;
        const updatedProps = await updateProject(projectDir, (project) =>
          setEntityProp(project, target.id, propName, parsedVal, { schema })
        );
        printOutput(updatedProps, options, `✓ Updated prop "${propName}" on entity "${entityId}"`);
        return;
      }
      if (subcommand === 'set-transform') {
        const entityId = options.id || positional[2];
        const updates = {};
        if (options.x !== undefined) updates.x = numberOption(options, 'x');
        if (options.y !== undefined) updates.y = numberOption(options, 'y');
        if (options.scale !== undefined) {
          updates.scaleX = numberOption(options, 'scale');
          updates.scaleY = updates.scaleX;
        }
        if (options.rot !== undefined) updates.rotation = numberOption(options, 'rot');
        if (options.opacity !== undefined) updates.opacity = numberOption(options, 'opacity');
        if (Object.keys(updates).length === 0) {
          throw new Error('Give at least one of --x, --y, --scale, --rot, --opacity.');
        }

        const updated = await updateProject(projectDir, (project) => setEntityTransform(project, entityId, updates));
        printOutput(updated, options, `✓ Updated transform on entity "${entityId}"`);
        return;
      }
      throw new Error(`Unknown entity subcommand: "${subcommand}"`);
    }

    // ─── KEYFRAME COMMANDS ─────────────────────────────────────────────────
    if (command === 'keyframe') {
      if (subcommand === 'add') {
        const entityId = options.id || positional[2];
        const field = options.field;
        const time = numberOption(options, 'time', 0);
        const value = options.value;
        const ease = options.ease || 'linear';
        const trackKey = options['track-key'] || 'Transform';

        const kf = await updateProject(projectDir, (project) =>
          addKeyframe(project, entityId, { trackKey, field, time, value, ease })
        );
        printOutput(kf, options, `✓ Added keyframe for ${field} at ${time}s on entity "${entityId}"`);
        return;
      }
      if (subcommand === 'list') {
        const { project } = await loadProject(projectDir);
        const entityId = options.id || positional[2];
        const kfs = listKeyframes(project, entityId);
        printOutput(kfs, options);
        return;
      }
      throw new Error(`Unknown keyframe subcommand: "${subcommand}"`);
    }

    // ─── SCRIPT COMMANDS ───────────────────────────────────────────────────
    if (command === 'script') {
      if (subcommand === 'promote') {
        const name = positional[2] || options.name;
        if (!name) throw new Error('Give the Script name: script promote <Name>.');
        const res = await promoteScript(projectDir, name, {
          libraryDir: libDir,
          description: typeof options.description === 'string' ? options.description : '',
          time: options.time === undefined ? undefined : numberOption(options, 'time'),
          image: typeof options.image === 'string' ? options.image : undefined,
          force: options.force === true,
        });
        printOutput(res, options,
          `✓ ${res.meta.name} copied into the Library as a proposal (${res.target}).`
          + (res.meta.sample ? `\n  Sample image: scripts/${res.meta.sample}` : '')
          + (res.sampleNote ? `\n⚠ ${res.sampleNote}` : '')
          + '\nShow library diff to the user; library accept after their yes.');
        return;
      }
      if (subcommand === 'new') {
        const name = positional[2] || options.name || 'NewScript';
        const type = options.type || 'canvas';
        const script = await createScript({
          dir: projectDir,
          name,
          type,
          overwrite: options.force === true,
        });
        printOutput(script, options, `✓ Created script "${script.fileName}" (${type}) at ${script.filePath}`);
        return;
      }
      if (subcommand === 'list') {
        const scripts = await listScripts(projectDir);
        printOutput(scripts, options);
        return;
      }
      if (subcommand === 'check') {
        const target = positional[2] || options.file;
        if (!target || target === true) throw new Error('Give the script file to check: blahblah script check <file>');
        const filePath = path.resolve(projectDir, target);
        // The user runs the CLI on their own machine, so any path is allowed here.
        const checkRes = await validateScript(filePath, { unrestricted: true });
        printOutput(checkRes, options, checkRes.valid ? `✓ Script "${target}" is valid.` : `✗ Script "${target}" has errors.`);
        if (!checkRes.valid) process.exitCode = 1;
        return;
      }
      throw new Error(`Unknown script subcommand: "${subcommand}"`);
    }

    // ─── RENDER COMMANDS ───────────────────────────────────────────────────
    if (command === 'render') {
      const { project } = await loadProject(projectDir);

      if (subcommand === 'thumbnail') {
        const time = numberOption(options, 'time', 0);
        let out = path.resolve(options.out || path.join(projectDir, 'thumbnail.jpg'));
        if (!/\.jpe?g$/i.test(out)) out += '.jpg';
        const png = await requestEditorFramePng(projectDir, { time, maxSize: 0, timeoutMs: numberOption(options, 'timeout', 15000) });
        if (!png) throw new Error('The editor did not answer. Open this project in BlahBlah and try again (a thumbnail needs the real frame).');
        const res = await writeThumbnailJpeg(png, out);
        printOutput({ time, ...res }, options,
          `✓ Thumbnail at ${time}s: ${out} (1280x720, ${Math.round(res.bytes / 1024)} KB)` +
          (res.fits ? '' : '\n⚠ Still over 2 MB: YouTube will refuse it. Simplify the image.'));
        return;
      }

      if (subcommand === 'frame') {
        const time = numberOption(options, 'time', 0);
        const evaluated = evaluateTimelineAtTime(project, time);
        const diagnostics = diagnoseFrameLayout(project, time);
        const format = options.format ? String(options.format).toLowerCase() : (options.out && /\.png$/i.test(options.out) ? 'png' : 'svg');
        const source = options.source ? String(options.source).toLowerCase() : 'auto';

        let actualPngBuf = null;
        let fidelity = 'schematic';

        if (format === 'png' && source !== 'schematic') {
          // Attempt to query the running editor via AI bridge for an actual composited screen frame
          try {
            const maxSize = options['max-size'] !== undefined ? numberOption(options, 'max-size') : undefined;
            const payload = validateBridgeCommand({
              type: 'render_frame',
              arg: { time, format: 'png', ...(maxSize !== undefined ? { maxSize } : {}) },
            });
            const sent = await sendFileCommand(projectDir, payload);
            const port = Number(process.env.BLAHBLAH_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;
            sendHttpCommand(payload, port, { projectDir }).catch(() => {});

            const timeoutMs = options.timeout ? Number(options.timeout) : 800;
            const result = await waitForResult(projectDir, sent.id, { timeoutMs, intervalMs: 30 });
            if (result && result.ok) {
              let b64 = result.pngBase64;
              if (!b64) {
                const p = path.resolve(projectDir, '.aibridge', 'outbox', `${sent.id}.png`);
                try {
                  const b = await fs.readFile(p);
                  b64 = b.toString('base64');
                } catch {}
              }
              if (b64) {
                actualPngBuf = Buffer.from(b64, 'base64');
                fidelity = 'editor';
              }
            }
          } catch {
            // editor bridge not responding or timeout
          }

          if (source === 'editor' && !actualPngBuf) {
            throw new Error('Editor did not respond within timeout. Make sure BlahBlah editor is open and running.');
          }
        }

        const pngBuf = actualPngBuf || (format === 'png' ? renderFramePng(project, time) : null);

        if (options.out) {
          let outPath = path.resolve(options.out);
          if (format === 'png' && !/\.png$/i.test(outPath)) outPath += '.png';
          if (format === 'svg' && !/\.svg$/i.test(outPath)) outPath += '.svg';

          if (format === 'png') {
            await atomicWriteFile(outPath, pngBuf);
            let msg = fidelity === 'editor'
              ? `✓ Actual composited screen frame at ${time}s rendered to ${outPath}`
              : `✓ Frame at ${time}s rendered as PNG to ${outPath} (schematic preview)`;
            if (diagnostics.warnings.length > 0) {
              msg += `\n⚠ Layout diagnostics (${diagnostics.warnings.length} warning${diagnostics.warnings.length > 1 ? 's' : ''}):\n  - ` + diagnostics.warnings.join('\n  - ');
            }
            printOutput(
              { ...evaluated, out: outPath, format: 'png', fidelity, diagnostics },
              options,
              msg
            );
          } else {
            const svg = renderFrameSvg(project, time);
            await atomicWriteFile(outPath, svg);
            let msg = `✓ Frame at ${time}s rendered to ${outPath}`;
            if (diagnostics.warnings.length > 0) {
              msg += `\n⚠ Layout diagnostics (${diagnostics.warnings.length} warning${diagnostics.warnings.length > 1 ? 's' : ''}):\n  - ` + diagnostics.warnings.join('\n  - ');
            }
            printOutput(
              { ...evaluated, out: outPath, format: 'svg', diagnostics },
              options,
              msg
            );
          }
        } else {
          if (format === 'png') {
            printOutput({ ...evaluated, format: 'png', fidelity, pngBase64: pngBuf.toString('base64'), diagnostics }, options);
          } else {
            printOutput({ ...evaluated, format: 'svg', diagnostics }, options);
          }
        }
        return;
      }
      if (subcommand === 'audio') {
        const start = numberOption(options, 'start', 0);
        const duration = numberOption(options, 'duration');
        const timeoutMs = Math.max(20000, duration * 2000);
        const { id, result } = await askEditor(projectDir, { type: 'render_audio', arg: { start, duration } }, { timeoutMs });
        const rendered = path.resolve(projectDir, '.aibridge', 'outbox', `${id}.wav`);
        let file = rendered;
        if (options.out && options.out !== true) {
          file = path.resolve(options.out);
          await fs.copyFile(rendered, file);
        }
        const l = result.loudness || {};
        printOutput(
          { file, start, duration, loudness: result.loudness, fx: result.fx },
          options,
          `✓ Rendered ${start}–${start + duration}s to ${file}\n` +
            `  Integrated ${l.integratedLufs ?? '?'} LUFS, true peak ${l.truePeakDb ?? '?'} dBFS, range ${l.loudnessRangeLu ?? '?'} LU` +
            `\n  (${result.fx}; YouTube plays at about -14 LUFS)`
        );
        return;
      }
      if (subcommand === 'export') {
        const exportRes = await exportWithFfmpeg({
          projectDir,
          outputPath: options.out || 'output.mp4',
          quality: options.quality || 'high',
          fps: numberOption(options, 'fps', 60),
        });
        printOutput(
          exportRes,
          options,
          `✓ Export plan created (plan only: this command renders a black placeholder, not the timeline):\n  ${exportRes.command}`
        );
        return;
      }
      throw new Error(`Unknown render subcommand: "${subcommand}"`);
    }

    // ─── AUDIO COMMANDS ────────────────────────────────────────────────────
    if (command === 'audio') {
      if (subcommand === 'fade') {
        const id = options.id || positional[2];
        if (!id) throw new Error('--id <clipId> is required.');
        // Neither given: the lengths from Lessons (fade.in / fade.out), else 2 s / 3 s.
        const neither = options.in === undefined && options.out === undefined;
        const res = await updateProject(projectDir, (project) =>
          setClipFade(project, {
            id,
            fadeIn: neither ? prefs.num('fade.in', 2) : options.in === undefined ? undefined : numberOption(options, 'in'),
            fadeOut: neither ? prefs.num('fade.out', 3) : options.out === undefined ? undefined : numberOption(options, 'out'),
          })
        );
        printOutput(res, options, res.map((r) => `✓ ${r.name || r.id}: fade in ${r.fadeIn}s, fade out ${r.fadeOut}s`).join('\n'));
        return;
      }
      if (subcommand === 'duck') {
        const trackId = options.track || positional[2];
        if (!trackId) throw new Error('--track <trackId> is required (the music track).');
        const res = await updateProject(projectDir, (project) =>
          setTrackDucking(project, {
            trackId,
            under: listOption(options, 'under'),
            amountDb: options.amount === undefined ? prefs.num('duck.amount', undefined) : numberOption(options, 'amount'),
            attack: options.attack === undefined ? prefs.num('duck.attack', undefined) : numberOption(options, 'attack'),
            release: options.release === undefined ? prefs.num('duck.release', undefined) : numberOption(options, 'release'),
            off: options.off === true,
          })
        );
        printOutput(res, options, res.ducking
          ? `✓ ${trackId} ducks ${res.ducking.amountDb} dB under ${res.ducking.by.join(', ')} (attack ${res.ducking.attack}s, release ${res.ducking.release}s).`
          : `✓ ${trackId} no longer ducks.`);
        return;
      }
      throw new Error(`Unknown audio subcommand: ${subcommand}`);
    }

    // ─── TIMELINE COMMANDS ─────────────────────────────────────────────────
    if (command === 'timeline') {
      if (subcommand === 'ripple-insert') {
        const at = numberOption(options, 'at');
        const amount = numberOption(options, 'amount');
        const res = await updateProject(projectDir, (project) =>
          rippleInsert(project, { at, amount, trackIds: listOption(options, 'tracks') })
        );
        let msg = `✓ Opened ${amount}s at ${at}s: moved ${res.moved} clip(s).`;
        if (res.straddling.length > 0) {
          msg += `\n⚠ Running across ${at}s (not moved, not split):\n  - ` +
            res.straddling.map((c) => `${c.name || c.id} (${c.startTime}–${c.endTime}s)`).join('\n  - ');
        }
        printOutput(res, options, msg);
        return;
      }
      if (subcommand === 'ripple-close') {
        const start = numberOption(options, 'start');
        const end = numberOption(options, 'end');
        const res = await updateProject(projectDir, (project) =>
          rippleClose(project, {
            start,
            end,
            trackIds: listOption(options, 'tracks'),
            removeInside: options['remove-inside'] === true,
          })
        );
        printOutput(res, options, `✓ Closed ${start}–${end}s: moved ${res.moved} clip(s), removed ${res.removed.length}.`);
        return;
      }
      if (subcommand === 'retime') {
        const speed = numberOption(options, 'speed');
        const res = await updateProject(projectDir, (project) =>
          retimeTimeline(project, { speed, keepSpeedTracks: listOption(options, 'keep-speed') || [] })
        );
        const loose = res.scriptClips.filter((c) => c.cues === 0);
        let msg = `✓ ${speed}x: ${res.clips} clip(s), the video is now ${res.duration}s long.`;
        if (loose.length > 0) {
          msg += `\n⚠ These scripts have no cues; times written in their code do not change:\n  - ` +
            loose.map((c) => `${c.name} (${c.script})`).join('\n  - ');
        }
        printOutput(res, options, msg);
        return;
      }
      if (subcommand === 'cut-silence') {
        const clipId = options.id || positional[2];
        if (!clipId) throw new Error('--id <clipId> is required.');
        const { project } = await loadProject(projectDir);
        const plan = await planClipSilenceCut(projectDir, project, {
          clipId,
          noiseDb: numberOption(options, 'noise-db', prefs.num('cut-silence.noise-db', -35)),
          minSilence: numberOption(options, 'min-silence', prefs.num('cut-silence.min-silence', 0.4)),
          pad: numberOption(options, 'pad', prefs.num('cut-silence.pad', 0.1)),
          minKeep: numberOption(options, 'min-keep', prefs.num('cut-silence.min-keep', 0.15)),
          voiceOnly: options['voice-only'] !== false,
        });
        if (options['dry-run'] === true) {
          printOutput(plan, options,
            `Would keep ${plan.kept.length} piece(s) of "${plan.clipName}" and remove ${plan.removedSeconds}s of ${plan.duration}s.`);
          return;
        }
        const res = await updateProject(projectDir, (p) =>
          cutClipSilence(p, {
            clipId,
            kept: plan.kept,
            ripple: options.ripple !== false,
            trackIds: listOption(options, 'tracks'),
          })
        );
        let msg = `✓ Cut ${res.removedSeconds}s of silence from "${plan.clipName}": ${res.pieces} piece(s), moved ${res.moved.length} later clip(s).`;
        if (res.subtitleClips.length > 0) msg += `\n  Subtitle clips cut along with it: ${res.subtitleClips.length} piece(s).`;
        if (res.overlapping.length > 0) {
          msg += `\n⚠ These clips play during the cut clip and did not move; check them: ${res.overlapping.join(', ')}`;
        }
        printOutput({ ...plan, ...res }, options, msg);
        return;
      }
      if (subcommand === 'cut-fillers') {
        const clipId = options.id || positional[2];
        if (!clipId) throw new Error('--id <clipId> is required.');
        const { project } = await loadProject(projectDir);
        const plan = await planClipFillerCut(projectDir, project, {
          clipId,
          sensitivity: numberOption(options, 'sensitivity', prefs.num('cut-fillers.sensitivity', 0.5)),
          skip: listOption(options, 'skip').map(Number),
        });
        const list = plan.fillers.map((f) => `  ${f.number}. ${f.at}s  ${round2(f.end - f.start)}s${f.cut ? '' : '  (kept)'}`).join('\n');
        const cuts = plan.fillers.filter((f) => f.cut).length;
        if (options['dry-run'] === true || cuts === 0) {
          printOutput(plan, options, cuts === 0
            ? `No filler sounds to cut in "${plan.clipName}".`
            : `Would cut ${cuts} filler sound(s), ${plan.removedSeconds}s, from "${plan.clipName}":\n${list}`);
          return;
        }
        const res = await updateProject(projectDir, (p) =>
          cutClipSilence(p, { clipId, kept: plan.kept, ripple: options.ripple !== false, trackIds: listOption(options, 'tracks') })
        );
        let msg = `✓ Cut ${cuts} filler sound(s), ${res.removedSeconds}s, from "${plan.clipName}":\n${list}`;
        if (res.overlapping.length > 0) {
          msg += `\n⚠ These clips play during the cut clip and did not move; check them: ${res.overlapping.join(', ')}`;
        }
        printOutput({ ...plan, ...res }, options, msg);
        return;
      }
      if (subcommand === 'check') {
        const { project } = await loadProject(projectDir);
        const problems = findChildrenOutsideParent(project);
        if (problems.length > 0 && options.fix === true) {
          const res = await updateProject(projectDir, (p) =>
            detachChildren(p, problems.filter((x) => x.problem !== 'partly-outside').map((x) => x.id))
          );
          printOutput({ problems, ...res }, options,
            `✓ Detached ${res.detached} clip(s) that were entirely outside their parent (they now play on their own).`);
          return;
        }
        const msg = problems.length === 0
          ? '✓ Every child clip is inside its parent.'
          : `⚠ ${problems.length} child clip(s) outside their parent (silent/invisible there):\n  - ` +
            problems.map((x) => `${x.name || x.id}: ${x.problem}${x.parentName ? ` of "${x.parentName}"` : ''}`).join('\n  - ') +
            '\nRun with --fix to detach the ones entirely outside.';
        printOutput(problems, options, msg);
        if (problems.length > 0) process.exitCode = 1;
        return;
      }
      throw new Error(`Unknown timeline subcommand: "${subcommand}"`);
    }

    // ─── CUES ──────────────────────────────────────────────────────────────
    if (command === 'cue') {
      const id = options.id;
      if (subcommand === 'list') {
        const { project } = await loadProject(projectDir);
        const cues = listCues(project, id || null);
        printOutput(cues, options, cues.length === 0
          ? 'No cues.'
          : cues.map((c) => `${String(c.at).padStart(8)}s  ${c.name}  (${c.clip}, ${c.time}s in)`).join('\n'));
        return;
      }
      if (!id) throw new Error('--id <clip> is required.');
      if (subcommand === 'set') {
        const res = await updateProject(projectDir, (project) => setCue(project, id, {
          name: options.name,
          time: numberOption(options, 'time'),
          at: numberOption(options, 'at'),
        }));
        printOutput(res, options, `✓ Cue "${res.name}" ${res.moved ? 'moved to' : 'added at'} ${res.time}s in "${res.clip}" (${res.at}s on the timeline).`);
        return;
      }
      if (subcommand === 'remove') {
        const res = await updateProject(projectDir, (project) => removeCue(project, id, options.name));
        printOutput(res, options, `✓ Removed cue "${res.name}" from "${res.clip}".`);
        return;
      }
      throw new Error(`Unknown cue subcommand: ${subcommand}`);
    }

    // ─── CHAPTERS ──────────────────────────────────────────────────────────
    if (command === 'chapters') {
      if (subcommand === 'mark') {
        const id = options.id || positional[2];
        const title = options.title === true ? '' : (options.title ?? '');
        const res = await updateProject(projectDir, (project) => markChapter(project, id, title));
        printOutput(res, options, res.chapter ? `✓ "${res.name}" starts chapter "${res.chapter}"` : `✓ "${res.name}" is no longer a chapter start`);
        return;
      }
      const { project } = await loadProject(projectDir);
      const res = buildChapters(project, {
        fromScripts: listOption(options, 'from'),
        ids: listOption(options, 'ids'),
        intro: typeof options.intro === 'string' ? options.intro : 'Intro',
      });
      if (options.json) {
        printOutput(res, options);
      } else {
        console.log(res.text);
        for (const w of res.warnings) console.error(`⚠ ${w}`);
      }
      return;
    }

    // ─── HISTORY ───────────────────────────────────────────────────────────
    if (command === 'history') {
      if (subcommand === 'list') {
        const list = await listProjectHistory(projectDir);
        if (options.json) printOutput(list, options);
        else if (list.length === 0) console.log('No history yet (it starts with the next CLI/MCP edit).');
        else console.log(list.map((h) => `${h.at}  ${h.label.padEnd(24)}  ${h.file}`).join('\n'));
        return;
      }
      if (subcommand === 'restore') {
        const file = positional[2] || options.file;
        if (!file || file === true) throw new Error('Give the snapshot file: blahblah history restore <file> (see history list).');
        const text = await readProjectSnapshot(projectDir, file);
        const snapshot = JSON.parse(text);
        currentEditLabel = `restore ${file}`;
        await updateProject(projectDir, (project) => {
          for (const key of Object.keys(project)) delete project[key];
          Object.assign(project, snapshot);
        });
        printOutput({ restored: file }, options, `✓ Restored ${file} (the version it replaced is in history too).`);
        return;
      }
      throw new Error(`Unknown history subcommand: "${subcommand}"`);
    }

    // ─── CHECKPOINTS ───────────────────────────────────────────────────────
    if (command === 'checkpoint') {
      if (subcommand === 'create') {
        const label = typeof options.label === 'string' ? options.label : (positional[2] || 'checkpoint');
        const cp = await createCheckpoint(projectDir, { label });
        printOutput(cp, options, `✓ Checkpoint ${cp.name} (project.json + ${cp.scripts} script file(s)). Undo everything since with: checkpoint restore`);
        return;
      }
      if (subcommand === 'list') {
        const list = await listCheckpoints(projectDir);
        if (options.json) printOutput(list, options);
        else if (list.length === 0) console.log('No checkpoints yet (checkpoint create --label <what you are about to do>).');
        else console.log(list.map((c) => `${c.at}  ${c.label.padEnd(28)}  ${c.name}`).join('\n'));
        return;
      }
      if (subcommand === 'restore') {
        const name = positional[2] || (typeof options.name === 'string' ? options.name : 'latest');
        const res = await restoreCheckpoint(projectDir, name, { dryRun: options.yes !== true });
        if (options.json) {
          printOutput({ ...res, needsYes: res.dryRun }, options);
        } else {
          console.log(res.dryRun
            ? `Restoring checkpoint ${res.checkpoint.name} ("${res.checkpoint.label}") would undo:`
            : `✓ Restored checkpoint ${res.checkpoint.name} ("${res.checkpoint.label}"). Undone:`);
          console.log(formatProjectChange(res.changes).replace(/^/gm, '  '));
          if (res.scriptsChanged.length) console.log(`  scripts put back: ${res.scriptsChanged.join(', ')}`);
          if (res.scriptsAddedSince.length) console.log(`  scripts made after the checkpoint (kept, unused now): ${res.scriptsAddedSince.join(', ')}`);
          if (res.dryRun) console.log('Run again with --yes to restore it (the current state stays in history).');
        }
        if (res.dryRun) process.exitCode = 2;
        return;
      }
      throw new Error(`Unknown checkpoint subcommand: "${subcommand}"`);
    }

    // ─── REVIEW (Quality Check) ────────────────────────────────────────────
    if (command === 'review') {
      const limits = {};
      for (const [opt, key] of [['target-lufs', 'targetLufs'], ['long-pause', 'longPauseSeconds'], ['subtitle-max-chars', 'subtitleMaxUnits'], ['subtitle-max-rate', 'subtitleMaxUnitsPerSecond']]) {
        const fromLesson = prefs.num(`review.${opt}`, undefined);
        if (options[opt] !== undefined) limits[key] = numberOption(options, opt, undefined);
        else if (fromLesson !== undefined) limits[key] = fromLesson;
      }
      const styleName = typeof options.style === 'string' ? options.style : null;
      const style = styleName ? await readStyle(styleName, { libraryDir: libDir }) : null;
      const report = await runReview(projectDir, {
        video: typeof options.video === 'string' ? options.video : undefined,
        reference: typeof options.reference === 'string' ? options.reference : undefined,
        every: numberOption(options, 'every', 10),
        limits,
        extend: style ? async (r) => {
          if (!r.video) {
            r.extra.push(`Style "${style.name}": give --video to compare cut tempo and pacing.`);
            return;
          }
          const own = await measureStyle(r.video.path);
          r.style = { name: style.name, own: { cuts: { ...own.cuts, times: undefined }, pauses: own.pauses } };
          r.issues.push(...compareToStyle(own, style));
          r.extra.push(`## Style "${style.name}"`, '', `Yours: shot ${own.cuts?.shotMedian ?? '?'} s, ${own.pauses?.pausesPerMinute ?? '?'} pauses/min. Style: shot ${style.measured.shotMedian ?? '?'} s, ${style.measured.pausesPerMinute ?? '?'} pauses/min.`, 'Compare the look by eye: the style\'s STYLE.md and frames against your contact sheet.');
        } : undefined,
      });
      if (options.json) {
        printOutput(report, options);
      } else {
        const count = (s) => report.issues.filter((i) => i.severity === s).length;
        console.log(`Review: ${count('error')} error, ${count('warn')} warning, ${count('info')} note`);
        for (const i of report.issues.filter((x) => x.severity !== 'info').slice(0, 15)) console.log(`  [${i.severity}] ${i.message}`);
        if (report.sheet) console.log(`Contact sheet: ${report.sheet.path}`);
        if (report.referenceSheet) console.log(`Reference sheet: ${report.referenceSheet.path}`);
        console.log(`Full report: ${report.markdownPath}`);
      }
      return;
    }

    // ─── LIBRARY (Skills, Lessons, Styles, Scripts shared by all projects) ──
    if (command === 'library') {
      if (subcommand === 'init') {
        const res = await initLibrary({ dir: libDir, useGit: options.git !== false });
        const link = options.link === false ? null : await linkLibrarySkills({ dir: libDir });
        printOutput({ ...res, link }, options,
          `✓ Library at ${res.dir}${res.created.length ? ` (added ${res.created.length} file(s))` : ' (already complete)'}`
          + (link ? `\n  Claude Code skills linked: ${[...link.linked, ...link.already].join(', ') || 'none'}` : '')
          + (link?.conflicts.length ? `\n⚠ Not linked, the name is taken in ${link.target}: ${link.conflicts.map((c) => c.name).join(', ')}` : ''));
        return;
      }
      if (subcommand === 'path') {
        console.log(libDir);
        return;
      }
      if (subcommand === 'link') {
        const res = await linkLibrarySkills({ dir: libDir });
        printOutput(res, options, `✓ Linked: ${res.linked.join(', ') || 'nothing new'}${res.conflicts.length ? `\n⚠ Name taken: ${res.conflicts.map((c) => c.name).join(', ')}` : ''}`);
        return;
      }
      if (subcommand === 'status') {
        const res = await libraryStatus({ dir: libDir });
        printOutput(res, options, res.changes.length === 0
          ? `✓ Library is clean (${res.dir}).`
          : `Proposed changes waiting for the user's yes:\n  ${res.changes.map((c) => `${c.status} ${c.file}`).join('\n  ')}\nShow them with: library diff`);
        return;
      }
      if (subcommand === 'diff') {
        const text = await libraryDiff({ dir: libDir, paths: positional.slice(2) });
        console.log(text || 'No proposed changes.');
        return;
      }
      if (subcommand === 'accept') {
        const message = typeof options.m === 'string' ? options.m : typeof options.message === 'string' ? options.message : 'library: accept changes';
        const res = await acceptLibraryChanges({ dir: libDir, message, paths: positional.slice(2) });
        printOutput(res, options, res.committed ? `✓ Accepted: ${res.files.join(', ')}` : 'Nothing to accept.');
        return;
      }
      if (subcommand === 'reject') {
        if (options.yes !== true) {
          const res = await libraryStatus({ dir: libDir });
          console.log(`Would throw away:\n  ${res.changes.map((c) => c.file).join('\n  ') || '(nothing)'}\nRun again with --yes.`);
          process.exitCode = 2;
          return;
        }
        const res = await rejectLibraryChanges({ dir: libDir, paths: positional.slice(2) });
        printOutput(res, options, `✓ Thrown away: ${res.discarded.join(', ') || 'nothing'}`);
        return;
      }
      if (subcommand === 'refresh') {
        const res = await refreshLibraryTemplates({ dir: libDir });
        printOutput(res, options, res.changed.length
          ? `Templates updated as proposals: ${res.changed.join(', ')}\nReview with library diff, then library accept / library reject --yes.`
          : '✓ Templates are up to date.');
        return;
      }
      throw new Error(`Unknown library subcommand: "${subcommand}"`);
    }

    if (command === 'catalog') {
      if (subcommand === 'import') {
        const res = await importLibraryScript(projectDir, positional[2] || options.name, { libraryDir: libDir, force: options.force === true });
        printOutput(res, options, res.copied ? `✓ Copied ${res.name} into ${res.target}` : `✓ ${res.note}`);
        return;
      }
      const res = await readCatalog({ libraryDir: libDir, projectDir });
      if (options.json) {
        printOutput(res, options);
      } else {
        console.log(`Script Catalog (${res.file}):`);
        if (res.library.length === 0) console.log('  (empty)');
        for (const sc of res.library) {
          console.log(`  ${sc.name}: ${sc.description || '(no description)'}${sc.sample ? `  [sample: scripts/${sc.sample}]` : ''}`);
          if (sc.props?.length) console.log(`      props: ${sc.props.map((pr) => pr.name).join(', ')}`);
        }
        if (res.prefabs.length) console.log(`Prefabs: ${res.prefabs.map((pf) => pf.name).join(', ')}`);
        if (res.project.length) console.log(`Already in this project: ${res.project.map((sc) => sc.name).join(', ')}`);
        console.log('Open CATALOG.md to see the sample images.');
      }
      return;
    }

    if (command === 'reference') {
      if (subcommand === 'frame') {
        const file = typeof options.file === 'string' ? path.resolve(projectDir, options.file) : null;
        if (!file) throw new Error('--file <reference video> is required.');
        const out = path.resolve(projectDir, typeof options.out === 'string' ? options.out : `reference-${numberOption(options, 'time', 0)}s.png`);
        await extractFrame(file, numberOption(options, 'time', 0), out);
        printOutput({ out }, options, `✓ Reference frame: ${out}`);
        return;
      }
      throw new Error(`Unknown reference subcommand: "${subcommand}"`);
    }

    if (command === 'style') {
      if (subcommand === 'analyze') {
        const name = typeof options.name === 'string' ? options.name : positional[2];
        const files = (listOption(options, 'file') || []).map((f) => path.resolve(projectDir, f));
        const { dir, style } = await analyzeStyle({ name, files, libraryDir: libDir, frames: numberOption(options, 'frames', 8) });
        const m = style.measured;
        printOutput(options.json ? style : undefined, options,
          `✓ Style Profile "${style.name}" measured (a proposal until library accept): ${dir}\n`
          + `  cuts ${m.cutsPerMinute ?? '?'}/min (first minute ${m.hookCutsPerMinute ?? '?'}), typical shot ${m.shotMedian ?? '?'} s\n`
          + `  loudness ${m.loudnessLufs ?? '?'} LUFS, ${m.pausesPerMinute ?? '?'} pauses/min, typical pause ${m.pauseMedian ?? '?'} s\n`
          + `Next: look at sheet.jpg and frames/, then fill the look with style set ${style.name} --look '<json>'.`);
        return;
      }
      if (subcommand === 'list') {
        const list = await listStyles({ libraryDir: libDir });
        if (options.json) printOutput(list, options);
        else console.log(list.map((st) => `${st.name}  (${st.references} Reference(s); look filled: ${st.lookFilled.join(', ') || 'nothing yet'})`).join('\n') || 'No Style Profiles yet.');
        return;
      }
      if (subcommand === 'show') {
        const st = await readStyle(positional[2] || options.name, { libraryDir: libDir });
        if (options.json) printOutput(st, options);
        else console.log(await fs.readFile(path.join(libDir, 'styles', st.name, 'STYLE.md'), 'utf8'));
        return;
      }
      if (subcommand === 'set') {
        const name = positional[2] || options.name;
        const look = typeof options.look === 'string' ? JSON.parse(options.look) : {};
        const rules = typeof options.rules === 'string' ? JSON.parse(options.rules) : undefined;
        const st = await updateStyleLook(name, { look, rules, libraryDir: libDir });
        printOutput(options.json ? st : undefined, options, `✓ Style "${st.name}" updated; look filled: ${Object.keys(st.look).join(', ') || 'nothing'}.`);
        return;
      }
      throw new Error(`Unknown style subcommand: "${subcommand}"`);
    }

    if (command === 'skill') {
      if (subcommand === 'list') {
        const list = await listLibrarySkills({ dir: libDir });
        if (options.json) printOutput(list, options);
        else console.log(list.map((k) => `${k.name}\n    ${k.description}`).join('\n') || 'No Skills yet.');
        return;
      }
      if (subcommand === 'new') {
        const res = await createLibrarySkill({ dir: libDir, name: positional[2] || options.name, description: typeof options.description === 'string' ? options.description : '' });
        printOutput(res, options, `✓ New Skill (a proposal until accepted): ${res.file}\nWrite it, then show library diff to the user.`);
        return;
      }
      throw new Error(`Unknown skill subcommand: "${subcommand}"`);
    }

    if (command === 'lesson') {
      const scope = options.project === true ? 'project' : 'library';
      if (subcommand === 'add') {
        const res = await addLesson({
          text: typeof options.text === 'string' ? options.text : positional.slice(2).join(' '),
          key: typeof options.key === 'string' ? options.key : undefined,
          value: options.value === undefined ? undefined : String(options.value),
          skill: typeof options.skill === 'string' ? options.skill : undefined,
          scope,
          projectDir,
          libraryDir: libDir,
          from: path.basename(projectDir),
        });
        printOutput(res, options, `✓ ${scope === 'project' ? 'Project' : 'Library'} Lesson ${res.lesson.id}: ${res.lesson.text}`
          + (res.lesson.key ? ` (${res.lesson.key} = ${JSON.stringify(res.lesson.value)})` : '')
          + (res.replaced.length ? `\n  replaces ${res.replaced.join(', ')}` : ''));
        return;
      }
      if (subcommand === 'list') {
        const res = await listLessons({ projectDir, libraryDir: libDir });
        if (options.json) printOutput(res, options);
        else if (res.lessons.length === 0) console.log('No Lessons yet.');
        else console.log(res.lessons.map((l) => `${l.id} [${l.scope}]${l.skill ? ` (${l.skill})` : ''} ${l.text}${l.key ? `  {${l.key} = ${JSON.stringify(l.value)}}` : ''}`).join('\n'));
        return;
      }
      if (subcommand === 'remove') {
        const res = await removeLesson(positional[2] || options.id, { scope, projectDir, libraryDir: libDir });
        printOutput(res, options, `✓ Removed ${res.removed}`);
        return;
      }
      throw new Error(`Unknown lesson subcommand: "${subcommand}"`);
    }

    // ─── BRIDGE COMMANDS ───────────────────────────────────────────────────
    if (command === 'bridge') {
      if (subcommand === 'send') {
        const cmdType = options.cmd || positional[2];
        const arg = parseBridgeArg(options.arg !== undefined ? options.arg : positional[3]);
        const payload = validateBridgeCommand({ type: cmdType, arg });

        // Write file IPC
        const queued = await sendFileCommand(projectDir, payload);

        // Also attempt HTTP IPC if live server is running
        let delivered = false;
        try {
          const res = await sendHttpCommand(payload, options.port || DEFAULT_BRIDGE_PORT, { projectDir });
          delivered = Boolean(res.delivered);
        } catch {
          // file IPC is the fallback
        }

        printOutput(
          { ...queued, delivered },
          options,
          delivered
            ? `✓ Bridge command delivered: ${JSON.stringify(payload)}`
            : `✓ Bridge command queued (no running editor acknowledged it yet): ${JSON.stringify(payload)}`
        );
        return;
      }
      if (subcommand === 'start') {
        const port = Number(options.port || DEFAULT_BRIDGE_PORT);
        const bridge = await startBridgeServer({
          port,
          projectDir,
          onCommand: (c) => console.log(`[Bridge Recv] ${JSON.stringify(c)}`),
        });
        console.log(`✓ BlahBlah Live Bridge server listening on http://127.0.0.1:${bridge.port}`);
        console.log(`  Token (also saved to ${path.join(projectDir, '.aibridge', 'token')}): ${bridge.token}`);
        return;
      }
      throw new Error(`Unknown bridge subcommand: "${subcommand}"`);
    }

    // ─── SUBTITLE COMMANDS ─────────────────────────────────────────────────
    if (command === 'subtitle') {
      if (subcommand === 'export') {
        const { project } = await loadProject(projectDir);
        const srt = subtitlesToSrt(project, { entityId: options.id });
        if (options.out && options.out !== true) {
          const outPath = path.resolve(options.out);
          await atomicWriteFile(outPath, srt);
          console.log(`✓ Wrote ${srt ? srt.split('\n\n').length : 0} subtitle cue(s) to ${outPath}`);
        } else {
          process.stdout.write(srt);
        }
        return;
      }
      if (subcommand === 'list') {
        const entityId = options.id || positional[2];
        const { project } = await loadProject(projectDir);
        const res = listSubtitles(project, { entityId });
        printOutput(res, options);
        return;
      }
      if (subcommand === 'analyze') {
        const fileArg = options.file || positional[2];
        if (!fileArg) {
          throw new Error('--file <mediaPath> is required.');
        }
        const mediaPath = path.isAbsolute(fileArg) ? fileArg : path.resolve(projectDir, fileArg);
        const res = await analyzeAudioSpeechSpans(mediaPath, {
          startTime: numberOption(options, 'start', 0),
          duration: options.duration !== undefined ? numberOption(options, 'duration') : undefined,
          noiseDb: numberOption(options, 'noise-db', -32),
          minSilenceSeconds: numberOption(options, 'min-silence', 0.25),
          voiceOnly: options['voice-only'] !== false,
        });
        printOutput(res, options, `✓ Found ${res.speechSpans.length} speech span(s) in ${res.duration}s`);
        return;
      }
      if (subcommand === 'set') {
        const entityId = options.id || positional[2];
        let phrases;
        let srt;
        if (options.file) {
          const raw = await fs.readFile(path.resolve(options.file), 'utf8');
          if (options.file.toLowerCase().endsWith('.srt')) {
            srt = raw;
          } else {
            phrases = JSON.parse(raw);
          }
        } else if (options.srt) {
          srt = await fs.readFile(path.resolve(options.srt), 'utf8');
        } else if (options.phrases) {
          phrases = JSON.parse(options.phrases);
        } else {
          throw new Error('Provide --phrases <json>, --file <path>, or --srt <path>.');
        }

        const res = await updateProject(projectDir, (project) =>
          setSubtitles(project, {
            entityId,
            phrases,
            srt,
            mode: options.mode || 'replace',
            granularity: options.granularity || 'phrase',
            maxWords: options['max-words'] !== undefined ? numberOption(options, 'max-words') : undefined,
            trackId: options.track,
            name: options.name || 'Subtitles',
            startTime: numberOption(options, 'start', 0),
            duration: options.duration !== undefined ? numberOption(options, 'duration') : undefined,
          })
        );
        printOutput(res, options, `✓ Set ${res.count} subtitle phrase(s) on "${res.entityName}" (${res.entityId})`);
        return;
      }
      if (subcommand === 'add') {
        const entityId = options.id || positional[2];
        const res = await updateProject(projectDir, (project) =>
          addSubtitlePhrase(project, {
            entityId,
            startTime: numberOption(options, 'start'),
            endTime: numberOption(options, 'end'),
            text: options.text,
            language: options.lang,
            emphasis: options.emphasis === true ? true : undefined,
          })
        );
        printOutput(res, options, `✓ Added subtitle phrase (${res.count} total) on "${entityId}"`);
        return;
      }
      if (subcommand === 'clear') {
        const entityId = options.id || positional[2];
        const res = await updateProject(projectDir, (project) =>
          clearSubtitles(project, { entityId })
        );
        printOutput(res, options, `✓ Cleared ${res.removed} subtitle phrase(s) on "${entityId}"`);
        return;
      }
      if (subcommand === 'snap') {
        const entityId = options.id || positional[2];
        const fileArg = options.file;
        if (!entityId || !fileArg) {
          throw new Error('--id <entityId> and --file <mediaPath> are required.');
        }
        const mediaPath = path.isAbsolute(fileArg) ? fileArg : path.resolve(projectDir, fileArg);
        const { project } = await loadProject(projectDir);
        const current = listSubtitles(project, { entityId });
        const snapped = await snapSubtitlesToAudio(mediaPath, current.phrases, {
          windowSeconds: numberOption(options, 'window', 0.25),
          voiceOnly: options['voice-only'] !== false,
        });
        const res = await updateProject(projectDir, (p) =>
          setSubtitles(p, { entityId, phrases: snapped, mode: 'replace' })
        );
        printOutput(res, options, `✓ Snapped ${res.count} subtitle phrase(s) to audio valleys`);
        return;
      }
      throw new Error(`Unknown subtitle subcommand: "${subcommand}"`);
    }

    throw new Error(`Unknown command "${command}". Run 'blahblah help' for usage.`);
  } catch (err) {
    if (err instanceof DryRunStop) {
      printDryRun(err, options);
      return;
    }
    if (options.json) {
      console.error(JSON.stringify({ error: err.message, stack: err.stack }));
    } else {
      console.error(`Error: ${err.message}`);
    }
    process.exit(1);
  }
}