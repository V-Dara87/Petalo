/**
 * Synthetic projects for benchmarks and E2E tests.
 *
 * One generator, used by both the Node benchmarks (perf/bench) and the in-app
 * E2E runs (perf/e2e), so a number from one can be traced to the same project
 * shape in the other. Deterministic: the same preset + seed always produces
 * the same clips (ids included), so results are comparable run to run.
 *
 * The shape is meant to look like a real edit, not a grid of identical boxes:
 *   - video clips with a linked audio child on the track below (parentId),
 *   - standalone audio clips,
 *   - empty/prefab clips, some overlapping (sub-lane packing),
 *   - transitions sitting on cuts,
 *   - subtitle clips with many phrases (the on-card phrase strip).
 *
 * Presets are sized so that "small" is a short video, "large" is a long
 * project that should still feel fast, and "huge" is a stress case.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const PRESETS = Object.freeze({
  small: { videos: 40, audios: 20, empties: 20, subtitleClips: 2, phrasesPerClip: 20, transitions: 10, tracks: 6 },
  medium: { videos: 300, audios: 150, empties: 150, subtitleClips: 6, phrasesPerClip: 80, transitions: 60, tracks: 10 },
  large: { videos: 1200, audios: 500, empties: 500, subtitleClips: 12, phrasesPerClip: 200, transitions: 200, tracks: 16 },
  huge: { videos: 3000, audios: 1500, empties: 1500, subtitleClips: 20, phrasesPerClip: 400, transitions: 500, tracks: 24 },
});

/** Small, fast, seedable PRNG (mulberry32), same one tests/bench-active-index.mjs uses. */
export function makeRng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round1 = (n) => Math.round(n * 10) / 10;

function transform() {
  return {
    type: 'Transform',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    opacity: 1,
    speed: 1,
  };
}

function baseEntity(id, name, trackId, startTime, duration, type, extra = {}) {
  return {
    id,
    name,
    tag: 'Untagged',
    layer: 'Default',
    active: true,
    parentId: null,
    trackId,
    startTime,
    duration,
    type,
    src: '',
    color: '#6366f1',
    components: [transform()],
    keyframes: {},
    ...extra,
  };
}

/**
 * Build tracks + entities in memory.
 *
 * @param {object} [options]
 * @param {keyof PRESETS | object} [options.preset='medium'] preset name or explicit counts
 * @param {number} [options.seed=7]
 * @param {string} [options.audioSrc=''] media path for audio-carrying clips ('' = no media)
 * @returns {{ tracks: object[], entities: object[], duration: number, stats: object }}
 */
export function makeSyntheticProject({ preset = 'medium', seed = 7, audioSrc = '' } = {}) {
  const counts = typeof preset === 'string' ? PRESETS[preset] : preset;
  if (!counts) throw new Error(`Unknown preset "${preset}". Use one of: ${Object.keys(PRESETS).join(', ')}`);
  const rng = makeRng(seed);

  // Track layout: pairs of (video, linked audio) tracks, then audio, layer and
  // subtitle tracks. At least 6 tracks so every kind has a home.
  const trackCount = Math.max(6, counts.tracks);
  const tracks = [];
  for (let i = 0; i < trackCount; i++) {
    tracks.push({
      id: `track-${i + 1}`,
      name: `Track ${i + 1}`,
      type: 'layer',
      parentTrackId: null,
      muted: false,
      solo: false,
      locked: false,
      visible: true,
      volume: 1,
      fx: [],
      fxBypassAll: false,
    });
  }
  const videoTracks = [];
  const linkedAudioTracks = [];
  const pairCount = Math.max(1, Math.floor(trackCount / 4));
  for (let p = 0; p < pairCount; p++) {
    videoTracks.push(tracks[p * 2].id);
    linkedAudioTracks.push(tracks[p * 2 + 1].id);
  }
  const rest = tracks.slice(pairCount * 2).map((t) => t.id);
  const audioTracks = rest.slice(0, Math.max(1, Math.floor(rest.length / 3)));
  const subtitleTrack = rest[rest.length - 1];
  const emptyTracks = rest.slice(audioTracks.length, rest.length - 1);
  if (emptyTracks.length === 0) emptyTracks.push(subtitleTrack);

  const entities = [];
  let idCounter = 0;
  const nextId = (kind) => `go-${kind}-${String(++idCounter).padStart(6, '0')}`;

  // ── Video clips: laid end to end per video track (real cuts, so the
  // transitions below have neighbours), each with a linked audio child.
  const cutsByTrack = new Map();
  const perVideoTrack = Math.ceil(counts.videos / videoTracks.length);
  let projectEnd = 0;
  let videosMade = 0;
  videoTracks.forEach((trackId, pairIndex) => {
    let t = round1(rng() * 2);
    const cuts = [];
    for (let i = 0; i < perVideoTrack && videosMade < counts.videos; i++, videosMade++) {
      const duration = round1(2 + rng() * 10);
      const videoId = nextId('video');
      entities.push(baseEntity(videoId, `Shot ${idCounter}`, trackId, t, duration, 'video', {
        src: audioSrc,
        components: [
          transform(),
          { type: 'VideoRenderer', src: audioSrc, volume: 0, speed: 1, mediaOffset: round1(rng() * 5) },
        ],
      }));
      entities.push(baseEntity(nextId('vaudio'), `Shot ${idCounter} (Audio)`, linkedAudioTracks[pairIndex], t, duration, 'audio', {
        parentId: videoId,
        src: audioSrc,
        color: '#38bdf8',
        components: [
          transform(),
          { type: 'AudioSource', src: audioSrc, volume: 1, speed: 1, mediaOffset: round1(rng() * 5) },
        ],
      }));
      t = round1(t + duration);
      cuts.push(t);
    }
    cutsByTrack.set(trackId, cuts);
    projectEnd = Math.max(projectEnd, t);
  });

  // ── Transitions on real cuts.
  const transitionTrackIds = [...cutsByTrack.keys()];
  for (let i = 0; i < counts.transitions; i++) {
    const trackId = transitionTrackIds[i % transitionTrackIds.length];
    const cuts = cutsByTrack.get(trackId);
    if (!cuts?.length) continue;
    const cut = cuts[Math.floor(rng() * (cuts.length - 1))];
    const duration = 0.8;
    entities.push(baseEntity(nextId('transition'), 'Transition', trackId, round1(cut - duration / 2), duration, 'transition', {
      color: '#f59e0b',
      components: [{ type: 'TransitionClipComponent', enabled: true, preset: 'crossfade', params: {} }],
    }));
  }

  const spread = Math.max(60, projectEnd);

  // ── Standalone audio (music/sfx): random placement, some overlaps.
  for (let i = 0; i < counts.audios; i++) {
    const trackId = audioTracks[i % audioTracks.length];
    entities.push(baseEntity(nextId('audio'), `Audio ${i + 1}`, trackId, round1(rng() * spread), round1(1 + rng() * 15), 'audio', {
      src: audioSrc,
      color: '#38bdf8',
      components: [
        transform(),
        { type: 'AudioSource', src: audioSrc, volume: 1, speed: 1, mediaOffset: 0 },
      ],
    }));
  }

  // ── Empty/prefab clips: random, overlapping (exercises sub-lane packing).
  for (let i = 0; i < counts.empties; i++) {
    const trackId = emptyTracks[i % emptyTracks.length];
    entities.push(baseEntity(nextId('empty'), `Clip ${i + 1}`, trackId, round1(rng() * spread), round1(0.5 + rng() * 8), 'empty', {
      color: '#8b5cf6',
    }));
  }

  // ── Subtitle clips with dense phrases.
  const subtitleLength = spread / Math.max(1, counts.subtitleClips);
  for (let s = 0; s < counts.subtitleClips; s++) {
    const start = round1(s * subtitleLength);
    const duration = round1(Math.max(5, subtitleLength - 1));
    const phrases = [];
    const step = duration / counts.phrasesPerClip;
    for (let p = 0; p < counts.phrasesPerClip; p++) {
      const ps = round1(p * step);
      const pe = round1(Math.min(duration, ps + Math.max(0.2, step * 0.85)));
      if (pe <= ps) continue;
      phrases.push({ id: `ph-${s}-${p}`, startTime: ps, endTime: pe, text: `phrase ${p + 1} lorem ipsum` });
    }
    entities.push(baseEntity(nextId('subs'), `Subtitles ${s + 1}`, subtitleTrack, start, duration, 'empty', {
      color: '#f59e0b',
      components: [
        transform(),
        { type: 'SubtitleTrack', phrases, timingMode: 'range', displayMode: 'set' },
      ],
    }));
  }

  // Taller subtitle row, so the phrase strip is visible.
  const subtitleTrackRecord = tracks.find((t) => t.id === subtitleTrack);
  if (subtitleTrackRecord) subtitleTrackRecord.height = 72;

  const duration = entities.reduce((max, e) => Math.max(max, e.startTime + e.duration), 0);
  const stats = {
    tracks: tracks.length,
    entities: entities.length,
    byType: entities.reduce((acc, e) => ({ ...acc, [e.type]: (acc[e.type] || 0) + 1 }), {}),
    durationSec: Math.round(duration),
  };
  return { tracks, entities, duration, stats };
}

/** A short mono 16-bit PCM WAV (quiet noise + tone), so audio clips have real peaks. */
export function makeWavBuffer({ seconds = 30, sampleRate = 22050, seed = 3 } = {}) {
  const rng = makeRng(seed);
  const samples = Math.floor(seconds * sampleRate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate;
    const envelope = 0.5 + 0.5 * Math.sin(t * 1.3);
    const value = envelope * (0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * (rng() * 2 - 1));
    buffer.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(value * 32767))), 44 + i * 2);
  }
  return buffer;
}

/**
 * Write a complete, openable project folder:
 *   <dir>/project.json, <dir>/<name>.blahblah, scripts/, prefabs/, media/tone.wav
 *
 * @returns {Promise<{ projectDir: string, projectFile: string, stats: object }>}
 */
export async function writeSyntheticProject(dir, { preset = 'medium', seed = 7, name = `perf-${preset}`, withAudio = true } = {}) {
  const projectDir = path.resolve(dir);
  await fs.mkdir(path.join(projectDir, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'prefabs'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'media'), { recursive: true });

  const audioSrc = withAudio ? 'media/tone.wav' : '';
  if (withAudio) await fs.writeFile(path.join(projectDir, 'media', 'tone.wav'), makeWavBuffer());

  const { tracks, entities, stats } = makeSyntheticProject({ preset, seed, audioSrc });
  const now = Date.now();
  const project = {
    name,
    version: '1.0',
    schemaVersion: 1,
    createdAt: now,
    lastModified: now,
    resolution: { width: 1920, height: 1080 },
    tracks,
    entities,
    scriptIndex: [],
  };
  await fs.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(project, null, 2));

  const projectFile = path.join(projectDir, `${name}.blahblah`);
  await fs.writeFile(projectFile, JSON.stringify({
    blahblah: 'project',
    format: 1,
    note: 'Synthetic project generated by perf/fixtures/syntheticProject.mjs.',
  }, null, 2));

  return { projectDir, projectFile, stats };
}
