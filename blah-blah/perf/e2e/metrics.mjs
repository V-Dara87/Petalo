/**
 * In-page frame recorder + CDP main-thread metrics for one scenario.
 *
 * Frame times come from a requestAnimationFrame loop running in the page (the
 * gap between consecutive frames is what the user feels as smooth or janky).
 * Long tasks (>50 ms of blocked main thread) come from PerformanceObserver.
 * Script / layout / style time come from CDP's Performance.getMetrics, read
 * before and after the scenario.
 */
import { summarize } from '../lib/stats.mjs';

const CDP_METRICS = ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration', 'LayoutCount', 'RecalcStyleCount'];

/** Start recording. Returns `stop()`, which resolves to the scenario's metrics. */
export async function startRecording(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const readMetrics = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(metrics.filter((m) => CDP_METRICS.includes(m.name)).map((m) => [m.name, m.value]));
  };
  const before = await readMetrics();

  await page.evaluate(() => {
    const rec = { frames: [], longTasks: [], running: true, last: performance.now() };
    const tick = (now) => {
      if (!rec.running) return;
      rec.frames.push(now - rec.last);
      rec.last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame((now) => { rec.last = now; requestAnimationFrame(tick); });
    try {
      rec.observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) rec.longTasks.push(entry.duration);
      });
      rec.observer.observe({ type: 'longtask' });
    } catch { /* longtask not supported */ }
    window.__perfRecorder = rec;
  });

  return async function stop() {
    const raw = await page.evaluate(() => {
      const rec = window.__perfRecorder;
      rec.running = false;
      rec.observer?.disconnect();
      delete window.__perfRecorder;
      return { frames: rec.frames, longTasks: rec.longTasks };
    });
    const after = await readMetrics();
    await cdp.detach().catch(() => {});

    const frames = summarize(raw.frames);
    const totalMs = raw.frames.reduce((s, v) => s + v, 0);
    const delta = (key, scale = 1000) => Math.max(0, ((after[key] ?? 0) - (before[key] ?? 0)) * scale);
    return {
      frames: raw.frames.length,
      fps: totalMs > 0 ? (raw.frames.length / totalMs) * 1000 : 0,
      frameMedianMs: frames.median,
      frameP95Ms: frames.p95,
      frameMaxMs: frames.max,
      // A frame over ~2 vsyncs is a visible hitch.
      jankyFrames: raw.frames.filter((f) => f > 34).length,
      longTasks: raw.longTasks.length,
      longTaskTotalMs: raw.longTasks.reduce((s, v) => s + v, 0),
      scriptMs: delta('ScriptDuration'),
      layoutMs: delta('LayoutDuration'),
      styleMs: delta('RecalcStyleDuration'),
      taskMs: delta('TaskDuration'),
      layouts: delta('LayoutCount', 1),
      styleRecalcs: delta('RecalcStyleCount', 1),
    };
  };
}
