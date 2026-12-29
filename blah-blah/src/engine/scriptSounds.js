/**
 * Sounds a script places on the timeline.
 *
 *   sounds({ props, cue, duration }) {
 *     return [{ at: cue('grass', 1), sound: props.pop, volume: 0.6 }];
 *   }
 *
 * `playOneShot()` fires while a frame is drawn, so only the live preview ever
 * hears it. `sounds()` instead returns WHEN each sound plays, for the whole
 * clip, before anything is drawn. The app turns the list into ordinary audio
 * clips that exist only in memory, so everything that handles audio clips
 * handles these too: preview, export, mixer volume / mute / solo, ducking,
 * Insert Chains and loudness.
 */
import { compileScriptModule, extractScriptProps, formatRuntimeError } from './scriptRunner.js';
import { resolveScriptProps } from './referenceTypes.js';
import { pushRuntimeError } from './scriptConsole.js';
import { findScriptDef } from './scriptLookup.js';
import { resolveAudibleWindow } from './audioRenderPlan.js';
import { makeCueReader } from './cues.js';
import { MathUtils } from './motionTween.js';

/** More than this from one clip is a runaway loop, not sound design. */
export const MAX_SOUNDS_PER_CLIP = 1000;
/** Length used for a file whose duration the media library does not know. */
const UNKNOWN_DURATION = 10;
const NO_TRANSITIONS = new Map();

const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);

/** The script's `sounds`: a static, a key of canvasScript(), or a method. */
function soundsFunctionOf(compiled) {
  if (typeof compiled?.sounds === 'function') return (args) => compiled.sounds(args);
  const method = compiled?.prototype?.sounds;
  // No constructor call: the list must not depend on a mounted canvas.
  return typeof method === 'function' ? (args) => method.call(Object.create(compiled.prototype), args) : null;
}

const reported = new Set(); // one Console line per script and message
function report(script, message) {
  const key = `${script.code}|${message}`;
  if (reported.has(key)) return;
  if (reported.size > 200) reported.clear();
  reported.add(key);
  pushRuntimeError(message, script.name || 'script');
}

function clipSounds({ entity, comp, script, entities, tracks, mediaAssets, entityMap, trackMap }) {
  const window = resolveAudibleWindow(entity, entityMap, trackMap, NO_TRANSITIONS);
  if (!window) return [];
  const sounds = soundsFunctionOf(compileScriptModule(script.code, script.name));
  if (!sounds) return [];

  let list;
  try {
    list = sounds({
      props: resolveScriptProps(comp.props || {}, extractScriptProps(script.code), entities, mediaAssets),
      cue: makeCueReader(entity.cues, 0),
      startTime: entity.startTime,
      duration: entity.duration,
      random: MathUtils.random,
    });
  } catch (err) {
    report(script, formatRuntimeError(err, 'error in sounds()', script.name));
    return [];
  }
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list)) {
    report(script, 'sounds() must return a list, e.g. [{ at: 1, sound: props.pop }].');
    return [];
  }
  if (list.length > MAX_SOUNDS_PER_CLIP) {
    report(script, `sounds() returned ${list.length} sounds; only the first ${MAX_SOUNDS_PER_CLIP} are used.`);
  }

  const out = [];
  list.slice(0, MAX_SOUNDS_PER_CLIP).forEach((item, index) => {
    const ref = item?.sound;
    const src = ref?.src || ref?.audioSrc;
    if (!src || !Number.isFinite(item.at)) return; // an empty slot is silent
    const startTime = entity.startTime + item.at;
    if (startTime < window.start || startTime >= window.end) return;

    const speed = Math.min(16, Math.max(0.0625, finite(item.speed, 1)));
    const offset = Math.max(0, finite(item.offset, 0));
    const fileLength = finite(ref.duration > 0 && ref.src ? ref.duration : ref.audioDuration, UNKNOWN_DURATION);
    const available = (fileLength - offset) / speed;
    const duration = Math.min(available, finite(item.duration, available));
    if (!(duration > 0)) return;

    // `track` sends the sound to a named track ("SFX"), so its fader applies.
    const wanted = item.track ? String(item.track).toLowerCase() : null;
    const track = wanted && tracks.find((t) => String(t.name || '').toLowerCase() === wanted);
    out.push({
      id: `sound:${entity.id}:${comp.scriptId || comp.scriptName}:${index}`,
      name: `${entity.name || script.name} sound ${index + 1}`,
      type: 'audio',
      active: true,
      parentId: null, // a tail may ring on after the clip ends
      trackId: track ? track.id : entity.trackId,
      startTime,
      duration,
      src,
      isScriptSound: true,
      soundOf: entity.id,
      components: [{ type: 'AudioSource', src, volume: Math.max(0, finite(item.volume, 1)), speed, mediaOffset: offset }],
    });
  });
  return out;
}

/** The audio clips declared by every script's `sounds()`. */
export function scriptSoundEntities({ entities = [], tracks = [], scripts = [], mediaAssets = [] }) {
  const out = [];
  let maps = null;
  for (const entity of entities || []) {
    for (const comp of entity.components || []) {
      if (comp.type !== 'ScriptComponent' || comp.enabled === false) continue;
      const script = findScriptDef(scripts, comp);
      if (!script?.code || !/\bsounds\b/.test(script.code)) continue;
      maps ||= {
        entityMap: new Map(entities.map((e) => [e.id, e])),
        trackMap: new Map((tracks || []).map((t) => [t.id, t])),
      };
      out.push(...clipSounds({ entity, comp, script, entities, tracks: tracks || [], mediaAssets, ...maps }));
    }
  }
  return out;
}

/**
 * When each clip's scripts make a sound: Map(clip id -> seconds from the clip's
 * start, ascending). The timeline marks them on the card.
 */
export function scriptSoundMarks(args) {
  const marks = new Map();
  const starts = new Map((args.entities || []).map((e) => [e.id, e.startTime]));
  for (const sound of scriptSoundEntities(args)) {
    const time = sound.startTime - starts.get(sound.soundOf);
    if (marks.has(sound.soundOf)) marks.get(sound.soundOf).push(time);
    else marks.set(sound.soundOf, [time]);
  }
  for (const times of marks.values()) times.sort((a, b) => a - b);
  return marks;
}

/**
 * `entities` plus the scripts' sounds, for code that plays or mixes audio.
 * The same array comes back when no script declares any.
 */
export function withScriptSounds({ entities, ...rest }) {
  const sounds = scriptSoundEntities({ entities, ...rest });
  return sounds.length > 0 ? [...entities, ...sounds] : entities;
}
