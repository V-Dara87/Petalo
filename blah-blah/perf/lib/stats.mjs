/**
 * Shared numbers + reporting for the perf tools (bench and e2e).
 *
 * Results are written as JSON to perf/results/ (git-ignored). A baseline can be
 * saved to perf/baseline/ (committed), and every later run is compared with it
 * so a regression shows up as a red line instead of a feeling.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PERF_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RESULTS_DIR = path.join(PERF_ROOT, 'results');
export const BASELINE_DIR = path.join(PERF_ROOT, 'baseline');

/** Summary statistics for a list of samples (ms). */
export function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { n: 0, mean: 0, median: 0, p95: 0, p99: 0, min: 0, max: 0 };
  const pick = (q) => sorted[Math.min(n - 1, Math.floor(q * n))];
  const mean = sorted.reduce((s, v) => s + v, 0) / n;
  return { n, mean, median: pick(0.5), p95: pick(0.95), p99: pick(0.99), min: sorted[0], max: sorted[n - 1] };
}

export const fmtMs = (ms) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(3));

/** Parse `--flag`, `--key=value` and `--key value` arguments. */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const [key, inline] = arg.slice(2).split('=');
    if (inline !== undefined) out[key] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[key] = argv[++i];
    else out[key] = true;
  }
  return out;
}

/** Machine/runtime info stored with every result, so numbers from different machines are not compared blindly. */
export async function environmentInfo() {
  const os = await import('node:os');
  return {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cpu: os.cpus()[0]?.model?.trim() || 'unknown',
    cores: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 2 ** 30),
  };
}

/** Write `perf/results/<kind>-<timestamp>.json` and `<kind>-latest.json`. */
export async function saveResults(kind, data) {
  await fs.mkdir(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(RESULTS_DIR, `${kind}-${stamp}.json`);
  const body = JSON.stringify(data, null, 2);
  await fs.writeFile(file, body);
  await fs.writeFile(path.join(RESULTS_DIR, `${kind}-latest.json`), body);
  return file;
}

export async function saveBaseline(kind, data) {
  await fs.mkdir(BASELINE_DIR, { recursive: true });
  const file = path.join(BASELINE_DIR, `${kind}.json`);
  await fs.writeFile(file, JSON.stringify(data, null, 2));
  return file;
}

export async function loadBaseline(kind) {
  try {
    return JSON.parse(await fs.readFile(path.join(BASELINE_DIR, `${kind}.json`), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Compare `current` with `baseline`, both `{ [name]: number }` (lower is
 * better). A case regresses when it is both `threshold` (relative) AND
 * `minAbsMs` (absolute) slower — tiny cases jitter by large percentages.
 */
export function compareToBaseline(current, baseline, { threshold = 0.15, minAbsMs = 0.05 } = {}) {
  const rows = [];
  for (const [name, value] of Object.entries(current)) {
    const base = baseline?.[name];
    if (!Number.isFinite(base)) {
      rows.push({ name, value, base: null, delta: null, status: 'new' });
      continue;
    }
    const delta = base > 0 ? (value - base) / base : 0;
    let status = 'same';
    if (delta > threshold && value - base > minAbsMs) status = 'SLOWER';
    else if (delta < -threshold && base - value > minAbsMs) status = 'faster';
    rows.push({ name, value, base, delta, status });
  }
  return rows;
}

/** Print a comparison table; returns the number of regressions. */
export function printComparison(rows, { unit = 'ms' } = {}) {
  const width = Math.max(10, ...rows.map((r) => r.name.length));
  console.log(`\n${'case'.padEnd(width)}  ${'now'.padStart(10)}  ${'baseline'.padStart(10)}  ${'change'.padStart(8)}  status`);
  console.log('-'.repeat(width + 46));
  let regressions = 0;
  for (const r of rows) {
    const change = r.delta === null ? '' : `${r.delta >= 0 ? '+' : ''}${(r.delta * 100).toFixed(1)}%`;
    const base = r.base === null ? '-' : `${fmtMs(r.base)} ${unit}`;
    const mark = r.status === 'SLOWER' ? '  <-- regression' : '';
    if (r.status === 'SLOWER') regressions++;
    console.log(`${r.name.padEnd(width)}  ${`${fmtMs(r.value)} ${unit}`.padStart(10)}  ${base.padStart(10)}  ${change.padStart(8)}  ${r.status}${mark}`);
  }
  return regressions;
}
