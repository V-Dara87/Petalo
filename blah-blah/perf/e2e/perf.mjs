#!/usr/bin/env node
/**
 * In-app performance run: launches the real Tauri app on a synthetic project,
 * replays user gestures (perf/e2e/scenarios.mjs) and records frame times,
 * long tasks and main-thread time for each.
 *
 *   npm run perf:e2e                              medium project, every scenario
 *   npm run perf:e2e -- --preset large
 *   npm run perf:e2e -- --scenario zoom,lasso
 *   npm run perf:e2e -- --repeat 3                each scenario 3x, median kept
 *   npm run perf:e2e -- --trace                   also save a DevTools trace per scenario
 *   npm run perf:e2e -- --save-baseline
 *   npm run perf:e2e -- --check                   exit 1 on regression
 *   npm run perf:e2e -- --build                   cargo build the debug app first
 *   npm run perf:e2e -- --prod                    measure a production bundle (React prod build)
 *
 * Close Petalo before running (see perf/e2e/app.mjs).
 */
import path from 'node:path';
import { launchApp } from './app.mjs';
import { startRecording } from './metrics.mjs';
import { SCENARIOS, prepareScenario } from './scenarios.mjs';
import {
  parseArgs, environmentInfo, fmtMs, RESULTS_DIR,
  saveResults, saveBaseline, loadBaseline, compareToBaseline, printComparison,
} from '../lib/stats.mjs';

const args = parseArgs();
const preset = String(args.preset || 'medium');
const repeat = Math.max(1, Number(args.repeat) || 1);
const names = args.scenario ? String(args.scenario).split(',') : Object.keys(SCENARIOS);
const prod = Boolean(args.prod);
const kind = `e2e-${preset}${prod ? '-prod' : ''}`;

for (const name of names) {
  if (!SCENARIOS[name]) {
    console.error(`Unknown scenario "${name}". Available: ${Object.keys(SCENARIOS).join(', ')}`);
    process.exit(1);
  }
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function main() {
  const env = await environmentInfo();
  const { page, browser, project, close } = await launchApp({ preset, build: Boolean(args.build), prod, port: Number(args.port) || 9333 });
  const results = {};

  try {
    for (const name of names) {
      const runs = [];
      for (let r = 0; r < repeat; r++) {
        await prepareScenario(page);
        if (args.trace) {
          await browser.startTracing(page, {
            path: path.join(RESULTS_DIR, `trace-${preset}${prod ? '-prod' : ''}-${name}-${r + 1}.json`),
            screenshots: false,
          }).catch((err) => console.warn(`  (tracing unavailable: ${err.message})`));
        }
        const stop = await startRecording(page);
        await SCENARIOS[name](page);
        await page.waitForTimeout(250); // let the last frames land
        runs.push(await stop());
        if (args.trace) await browser.stopTracing().catch(() => {});
      }
      // Median of each metric across repeats.
      const merged = Object.fromEntries(Object.keys(runs[0]).map((k) => [k, median(runs.map((run) => run[k]))]));
      results[name] = merged;
      console.log(
        `  ${name.padEnd(18)} ${merged.fps.toFixed(0).padStart(3)} fps   frame p95 ${fmtMs(merged.frameP95Ms).padStart(6)} ms   max ${fmtMs(merged.frameMaxMs).padStart(6)} ms   ` +
        `janky ${String(merged.jankyFrames).padStart(3)}   long tasks ${String(merged.longTasks).padStart(2)} (${fmtMs(merged.longTaskTotalMs)} ms)   script ${fmtMs(merged.scriptMs)} ms`,
      );
    }
  } finally {
    await close();
  }

  const result = { kind, date: new Date().toISOString(), env, preset, prod, project: project.stats, repeat, scenarios: results };
  const file = await saveResults(kind, result);
  console.log(`\nSaved ${file}`);
  if (args.trace) console.log(`Traces: ${RESULTS_DIR} (open in Chrome DevTools > Performance > Load profile)`);

  // Baseline comparison on the two numbers that matter most per scenario.
  const keyed = {};
  for (const [name, m] of Object.entries(results)) {
    keyed[`${name}.frameP95`] = m.frameP95Ms;
    keyed[`${name}.script`] = m.scriptMs;
  }
  if (args['save-baseline']) {
    console.log(`Baseline saved: ${await saveBaseline(kind, { ...result, keyed })}`);
    return;
  }
  const baseline = await loadBaseline(kind);
  if (!baseline) {
    console.log('No baseline yet. Save one with: npm run perf:e2e -- --save-baseline');
    return;
  }
  // In-app numbers are noisier than the Node benches: a wider threshold.
  const regressions = printComparison(compareToBaseline(keyed, baseline.keyed, { threshold: Number(args.threshold) || 0.25, minAbsMs: 2 }));
  if (regressions > 0) {
    console.log(`\n${regressions} metric(s) worse than the baseline.`);
    if (args.check) process.exitCode = 1;
  } else {
    console.log('\nNo regressions.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
