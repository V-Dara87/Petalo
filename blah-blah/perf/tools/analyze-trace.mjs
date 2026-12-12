#!/usr/bin/env node
/**
 * Summarize a DevTools trace (from `npm run perf:e2e -- --trace`) in the
 * terminal: where the main thread's time went, by event type, by source file
 * and by function.
 *
 *   npm run trace -- perf/results/trace-medium-playback-1.json
 *   npm run trace -- <file> --top 40            more rows
 *   npm run trace -- <file> --filter src/       only frames whose URL contains "src/"
 *
 * "self" = time spent in the function itself; "total" = itself plus everything
 * it called. Both come from the V8 CPU profiler samples in the trace, so they
 * are statistical (sampled every ~0.1–1 ms), not exact.
 */
import { readFileSync } from 'node:fs';
import { parseArgs, fmtMs } from '../lib/stats.mjs';

const args = parseArgs();
const file = args._[0];
if (!file) {
  console.error('Usage: npm run trace -- <trace.json> [--top 25] [--filter text]');
  process.exit(1);
}
const TOP = Number(args.top) || 25;
const FILTER = args.filter ? String(args.filter) : null;

const raw = JSON.parse(readFileSync(file, 'utf8'));
const events = Array.isArray(raw) ? raw : raw.traceEvents || [];

// ── Find the renderer main thread (the page's JS + layout + paint).
const threadNames = new Map();
for (const e of events) {
  if (e.ph === 'M' && e.name === 'thread_name') threadNames.set(`${e.pid}:${e.tid}`, e.args?.name);
}
const mainThreads = new Set([...threadNames].filter(([, name]) => name === 'CrRendererMain').map(([key]) => key));

// ── Wall time spent per top-level main-thread event type.
// Only events NOT nested in another event of the same thread are summed, so
// the column adds up instead of double counting.
const byThread = new Map();
for (const e of events) {
  if (e.ph !== 'X' || !mainThreads.has(`${e.pid}:${e.tid}`) || !e.dur) continue;
  const key = `${e.pid}:${e.tid}`;
  if (!byThread.has(key)) byThread.set(key, []);
  byThread.get(key).push(e);
}
const typeTotals = new Map();
let traceStart = Infinity;
let traceEnd = 0;
let busy = 0;
for (const list of byThread.values()) {
  list.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  // Top-level tasks (RunTask etc.): busy time + their direct children by name.
  const stack = [];
  for (const e of list) {
    while (stack.length && stack[stack.length - 1].ts + stack[stack.length - 1].dur <= e.ts) stack.pop();
    traceStart = Math.min(traceStart, e.ts);
    traceEnd = Math.max(traceEnd, e.ts + e.dur);
    if (stack.length === 0) busy += e.dur;
    if (stack.length === 1) typeTotals.set(e.name, (typeTotals.get(e.name) || 0) + e.dur);
    stack.push(e);
  }
}

// ── CPU profile: self/total time per function.
const profiles = new Map(); // id -> { nodes: Map, samples: [], deltas: [] }
for (const e of events) {
  if (e.name !== 'ProfileChunk') continue;
  const id = `${e.pid}:${e.id}`;
  if (!profiles.has(id)) profiles.set(id, { nodes: new Map(), samples: [], deltas: [], pidTid: `${e.pid}:${e.tid}` });
  const p = profiles.get(id);
  const data = e.args?.data || {};
  for (const node of data.cpuProfile?.nodes || []) p.nodes.set(node.id, node);
  p.samples.push(...(data.cpuProfile?.samples || []));
  p.deltas.push(...(data.timeDeltas || []));
}

const shortUrl = (url) => {
  if (!url) return '';
  return url.replace(/^https?:\/\/[^/]+\//, '').replace(/\?.*$/, '').replace(/^node_modules\/\.vite\/deps\//, 'deps/');
};
const IDLE = new Set(['(idle)', '(program)', '(root)']);

const selfByFn = new Map();
const totalByFn = new Map();
const selfByFile = new Map();
let sampledMs = 0;
let gcMs = 0;
for (const p of profiles.values()) {
  const keyOf = (node) => {
    const cf = node.callFrame || {};
    const name = cf.functionName || '(anonymous)';
    const url = shortUrl(cf.url);
    return url ? `${name}  ${url}:${(cf.lineNumber ?? 0) + 1}` : name;
  };
  for (let i = 0; i < p.samples.length; i++) {
    const ms = (p.deltas[i + 1] ?? 0) / 1000;
    if (ms <= 0) continue;
    const node = p.nodes.get(p.samples[i]);
    if (!node) continue;
    const name = node.callFrame?.functionName;
    if (IDLE.has(name)) continue;
    if (name === '(garbage collector)') gcMs += ms;
    sampledMs += ms;
    const url = shortUrl(node.callFrame?.url);
    if (FILTER && !(url || '').includes(FILTER)) {
      // Still walk up for totals: an app function may sit above a library frame.
    } else {
      const key = keyOf(node);
      selfByFn.set(key, (selfByFn.get(key) || 0) + ms);
      const fileKey = url || '(native / browser)';
      selfByFile.set(fileKey, (selfByFile.get(fileKey) || 0) + ms);
    }
    const seen = new Set();
    for (let n = node; n; n = n.parent ? p.nodes.get(n.parent) : null) {
      if (IDLE.has(n.callFrame?.functionName)) continue;
      const key = keyOf(n);
      if (seen.has(key)) continue;
      seen.add(key);
      if (FILTER && !(shortUrl(n.callFrame?.url) || '').includes(FILTER)) continue;
      totalByFn.set(key, (totalByFn.get(key) || 0) + ms);
    }
  }
}

// ── Report.
const table = (title, map, limit = TOP) => {
  console.log(`\n${title}`);
  const rows = [...map].sort((a, b) => b[1] - a[1]).slice(0, limit);
  for (const [name, ms] of rows) {
    const pct = sampledMs > 0 ? ((ms / sampledMs) * 100).toFixed(1) : '0';
    console.log(`  ${fmtMs(ms).padStart(9)} ms ${`${pct}%`.padStart(6)}  ${name}`);
  }
};

const wallMs = (traceEnd - traceStart) / 1000;
console.log(`Trace: ${file}`);
console.log(`Main thread: ${fmtMs(busy / 1000)} ms busy of ${fmtMs(wallMs)} ms (${wallMs > 0 ? ((busy / 1000 / wallMs) * 100).toFixed(0) : 0}%)`);
console.log(`JS samples: ${fmtMs(sampledMs)} ms on ${profiles.size} profiled thread(s), of which GC ${fmtMs(gcMs)} ms`);

console.log('\nMain-thread time by event type (direct children of top-level tasks)');
for (const [name, us] of [...typeTotals].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
  console.log(`  ${fmtMs(us / 1000).padStart(9)} ms  ${name}`);
}
table('Self time by file', selfByFile, 20);
table('Self time by function', selfByFn);
table('Total time by function (self + callees)', totalByFn);
