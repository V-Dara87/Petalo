/**
 * Finds "umm / uhh / えー" in a clip for the Silence Remover panel. The
 * detection itself is packages/blahblah-core/src/fillers.js, shared with the
 * CLI; this file gets the voice samples and runs it in a worker.
 */

import { decodeAudio } from '../utils/audioWaveform';
import { exportTempFileName } from './exportFileStream';
import { isFfmpegAvailable, runFfmpeg } from './ffmpegRunner';
import { ensureDir, isTauri, joinPath, readFileChunks, removeFileIfExists } from './tauriFsAdapter';
import { toAnalysisRate } from '../../packages/blahblah-core/src/fillers.js';

export const VOICE_RATE = 8000;
const MAX_CACHED = 6;
const cache = new Map(); // key -> Promise<Float32Array>

async function samplesWithFfmpeg(filePath, start, duration) {
  const { tempDir } = await import('@tauri-apps/api/path');
  const dir = await tempDir();
  await ensureDir(dir);
  const temp = joinPath(dir, exportTempFileName('audio-window', filePath));
  try {
    await runFfmpeg(['-nostats', '-hide_banner', '-ss', String(start), '-t', String(duration), '-i', filePath,
      '-vn', '-ac', '1', '-ar', String(VOICE_RATE), '-f', 'f32le', '-acodec', 'pcm_f32le', '-y', temp]);
    const chunks = [];
    let bytes = 0;
    await readFileChunks(temp, 4 * 1024 * 1024, (chunk) => {
      chunks.push(chunk.slice());
      bytes += chunk.length;
    });
    const all = new Uint8Array(bytes - (bytes % 4));
    let at = 0;
    for (const c of chunks) {
      all.set(c.subarray(0, Math.min(c.length, all.length - at)), at);
      at += c.length;
    }
    return new Float32Array(all.buffer);
  } finally {
    await removeFileIfExists(temp).catch(() => {});
  }
}

async function samplesWithWebAudio(url, start, duration) {
  const buffer = await decodeAudio(url);
  const from = Math.floor(start * buffer.sampleRate);
  const mono = new Float32Array(Math.max(0, Math.min(buffer.length - from, Math.ceil(duration * buffer.sampleRate))));
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < mono.length; i += 1) mono[i] += data[from + i] / buffer.numberOfChannels;
  }
  return toAnalysisRate(mono, buffer.sampleRate);
}

/** The part of the source a clip plays, as 8 kHz mono. Cached. */
export function loadVoice({ url, filePath, mediaOffset = 0, sourceDuration }) {
  const key = [filePath || url, mediaOffset, sourceDuration].join('|');
  if (!cache.has(key)) {
    const pending = (async () => (isTauri() && filePath && (await isFfmpegAvailable())
      ? samplesWithFfmpeg(filePath, mediaOffset, sourceDuration)
      : samplesWithWebAudio(url, mediaOffset, sourceDuration)))();
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

let worker = null;
let nextId = 0;
const waiting = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('../engine/fillerWorker.js', import.meta.url), { type: 'module', name: 'petalo-fillers' });
    worker.onmessage = ({ data }) => {
      const job = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) job?.reject(new Error(data.error));
      else job?.resolve(data.fillers);
    };
    worker.onerror = (err) => {
      for (const job of waiting.values()) job.reject(new Error(err.message || 'Filler detection failed'));
      waiting.clear();
      worker = null;
    };
  }
  return worker;
}

/** @returns {Promise<{start:number,end:number,duration:number,confidence:number}[]>} clip-local seconds */
export async function findClipFillers(source, { sensitivity }) {
  const samples = await loadVoice(source);
  const fillers = await new Promise((resolve, reject) => {
    nextId += 1;
    waiting.set(nextId, { resolve, reject });
    getWorker().postMessage({ id: nextId, samples, sampleRate: VOICE_RATE, options: { sensitivity } });
  });
  const speed = source.speed || 1;
  return speed === 1 ? fillers : fillers.map((f) => ({ ...f, start: f.start / speed, end: f.end / speed, duration: f.duration / speed }));
}

let playing = null;
/** Plays one find with a little sound around it, to decide by ear. */
export async function playFiller(source, filler) {
  const samples = await loadVoice(source);
  const speed = source.speed || 1;
  const from = Math.max(0, Math.floor((filler.start * speed - 0.35) * VOICE_RATE));
  const part = samples.slice(from, Math.ceil((filler.end * speed + 0.35) * VOICE_RATE));
  if (part.length === 0) return;
  playing?.close().catch(() => {});
  const ctx = new AudioContext();
  playing = ctx;
  const buffer = ctx.createBuffer(1, part.length, VOICE_RATE);
  buffer.copyToChannel(part, 0);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  node.onended = () => {
    if (playing === ctx) playing = null;
    ctx.close().catch(() => {});
  };
  node.start();
}
