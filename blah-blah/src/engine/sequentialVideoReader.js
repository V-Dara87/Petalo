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
 */
import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny';

// A jump further ahead than this restarts decoding at the new time (one
// keyframe seek) instead of decoding every frame in between.
const MAX_FORWARD_DECODE_SECONDS = 3;
// Frames within this distance of t count as "at t" (timestamps are rounded
// to the container's timebase).
const EPSILON = 1e-4;

/**
 * Open `src` for sequential reading. Resolves null when the file has no
 * video track or WebCodecs cannot decode it, so the caller falls back to a
 * <video> element.
 */
export async function openSequentialVideoReader(src) {
  if (typeof VideoDecoder === 'undefined') return null;
  const input = new Input({ source: new UrlSource(src), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) {
      input.dispose?.();
      return null;
    }
    const duration = await input.computeDuration();
    const sink = new VideoSampleSink(track);
    return new SequentialVideoReader(input, sink, duration);
  } catch (err) {
    console.warn('Export: sequential decode unavailable, using <video> seeking:', src, err);
    input.dispose?.();
    return null;
  }
}

class SequentialVideoReader {
  constructor(input, sink, duration) {
    this.input = input;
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

  async dispose() {
    await this.closeIterator();
    this.input.dispose?.();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
