/**
 * Frame-accurate video frames for export without seeking a <video> per frame.
 *
 * Export asks for a media time per clip per frame, almost always a little
 * later than the last one. Seeking a <video> element makes the browser decode
 * from the previous keyframe every time: screen recordings put a keyframe
 * every few seconds, so each export frame decoded ~60 frames (measured: 56 ms
 * per frame on a 1080p30 recording with a 4.3 s GOP). This reader demuxes the
 * file (Mediabunny) and decodes it in order with WebCodecs, so every source
 * frame is decoded once.
 *
 * `frameAt(t)` gives the frame the <video> element would show at `t`: the last
 * frame whose start time is <= t. It is drawn into `canvas` (sized to the
 * video's display size), which the export draws exactly like a <video>.
 *
 * Memory: clips that use the same file share one demuxer (its byte cache is
 * capped), and a reader that is not on screen gives its decoder and queued
 * frames back (`release()`); it restarts at the next `frameAt`. Holding a
 * demuxer (64 MiB cache) and a hardware decoder per clip for the whole export
 * took WebView2 down about seven minutes into a 10-minute export.
 */
import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny';

// A jump further ahead than this restarts decoding at the new time (one
// keyframe seek) instead of decoding every frame in between.
const MAX_FORWARD_DECODE_SECONDS = 3;
// Frames within this distance of t count as "at t" (timestamps are rounded
// to the container's timebase).
const EPSILON = 1e-4;
// Bytes of the file each demuxer keeps in memory (Mediabunny's default is 64 MiB).
const SOURCE_CACHE_BYTES = 16 * 1024 * 1024;

/**
 * Demuxers shared by source URL for one export. `open(src)` resolves a new
 * reader (one per clip: each clip decodes its own position), or null when the
 * file has no video track or WebCodecs cannot decode it, so the caller falls
 * back to a <video> element.
 */
export function createSequentialSourcePool() {
  const sources = new Map(); // src -> Promise<{ input, track, duration } | null>

  const openSource = (src) => {
    if (!sources.has(src)) {
      sources.set(src, (async () => {
        if (typeof VideoDecoder === 'undefined') return null;
        const input = new Input({ source: new UrlSource(src, { maxCacheSize: SOURCE_CACHE_BYTES }), formats: ALL_FORMATS });
        try {
          const track = await input.getPrimaryVideoTrack();
          if (!track || !(await track.canDecode())) {
            input.dispose?.();
            return null;
          }
          return { input, track, duration: await input.computeDuration() };
        } catch (err) {
          console.warn('Export: sequential decode unavailable, using <video> seeking:', src, err);
          input.dispose?.();
          return null;
        }
      })());
    }
    return sources.get(src);
  };

  return {
    async open(src) {
      const source = await openSource(src);
      return source ? new SequentialVideoReader(new VideoSampleSink(source.track), source.duration) : null;
    },
    async dispose() {
      for (const pending of sources.values()) {
        const source = await pending;
        source?.input.dispose?.();
      }
      sources.clear();
    },
  };
}

class SequentialVideoReader {
  constructor(sink, duration) {
    this.sink = sink;
    this.duration = duration;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.iterator = null;
    this.current = null; // last sample with timestamp <= requested time
    this.next = null; // one sample of look-ahead
    this.drawn = null; // the sample currently in `canvas`
    this.ended = false;
  }

  /** Like the <video> element's videoWidth/videoHeight. */
  get videoWidth() {
    return this.canvas.width;
  }

  get videoHeight() {
    return this.canvas.height;
  }

  async restart(t) {
    await this.closeIterator();
    this.iterator = this.sink.samples(Math.max(0, t));
    this.ended = false;
  }

  async pull() {
    if (this.ended) return null;
    const { value, done } = await this.iterator.next();
    if (done) {
      this.ended = true;
      return null;
    }
    return value;
  }

  /** Make `canvas` show the frame at media time `t` (seconds). */
  async frameAt(t) {
    const time = Math.max(0, Math.min(t, this.duration || t));
    const cur = this.current;
    const needsRestart =
      !this.iterator ||
      (cur && time < cur.timestamp - EPSILON) ||
      (cur && time - cur.timestamp > MAX_FORWARD_DECODE_SECONDS);
    if (needsRestart) await this.restart(time);

    if (!this.next && !this.ended) this.next = await this.pull();
    // Advance while the look-ahead frame has started by `time`.
    while (this.next && this.next.timestamp <= time + EPSILON) {
      if (this.current && this.current !== this.drawn) this.current.close();
      this.current = this.next;
      this.next = await this.pull();
    }
    // Restarted at a time before the first frame the iterator gives: show
    // that first frame, as a <video> does at time 0.
    if (!this.current && this.next) {
      this.current = this.next;
      this.next = await this.pull();
    }
    this.draw(this.current);
  }

  draw(sample) {
    if (!sample || sample === this.drawn) return;
    const w = sample.displayWidth;
    const h = sample.displayHeight;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    sample.draw(this.ctx, 0, 0, w, h);
    if (this.drawn && this.drawn !== this.current) this.drawn.close();
    this.drawn = sample;
  }

  async closeIterator() {
    const samples = new Set([this.current, this.next, this.drawn].filter(Boolean));
    // Keep the drawn sample's pixels: they are already in `canvas`.
    for (const s of samples) s.close();
    this.current = null;
    this.next = null;
    this.drawn = null;
    if (this.iterator) {
      try {
        await this.iterator.return();
      } catch {
        // already finished
      }
    }
    this.iterator = null;
  }

  /** Give the decoder and queued frames back; `canvas` keeps the last frame. */
  release() {
    if (!this.iterator) return Promise.resolve();
    return this.closeIterator();
  }

  async dispose() {
    await this.closeIterator();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
