import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMotionTracker, smoothTrack, followKeyframes, followProblem, mergeFollowKeyframes, simplifyCurve,
  videoPointToProject, projectPointToVideo, projectBoxToVideo, samplesToProject,
} from '../src/motionTracker.js';
import { detectFillers, mergeCuts, keptFromCuts } from '../src/fillers.js';
import { clipMediaPath, cutClipSilence } from '../src/silence.js';

const W = 320;
const H = 180;

/** A noisy picture with one textured disc; `hide` covers the disc. */
function scene(cx, cy, r, { hide = false } = {}) {
  let seed = Math.round(cx * 1000) + 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const data = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let v = 110 + 30 * Math.sin(x / 23) * Math.cos(y / 17);
      const u = (x + 0.5 - cx) / r;
      const w = (y + 0.5 - cy) / r;
      if (u * u + w * w < 1) {
        v = 190;
        if ((Math.abs(Math.abs(u) - 0.35) < 0.14 && Math.abs(w + 0.2) < 0.14) || (Math.abs(u) < 0.35 && Math.abs(w - 0.45) < 0.09)) v = 40;
      }
      if (hide && Math.abs(x - cx) < r * 1.4 && Math.abs(y - cy) < r * 1.4) v = 120 + 20 * Math.sin(y / 5);
      data[y * W + x] = v + (rnd() - 0.5) * 8;
    }
  }
  return { data, width: W, height: H };
}

const at = (i) => ({ x: 90 + i * 2.3, y: 90 + 25 * Math.sin(i / 9), r: 24 * (1 + i * 0.006) });

function run(frames, hidden = () => false) {
  const p = at(0);
  const tracker = createMotionTracker(scene(p.x, p.y, p.r), { x: p.x - 24, y: p.y - 24, w: 48, h: 48 });
  const out = [{ x: p.x, y: p.y, scale: 1, lost: false }];
  for (let i = 1; i < frames; i += 1) {
    const q = at(i);
    out.push(tracker.step(scene(q.x, q.y, q.r, { hide: hidden(i) })));
  }
  return out;
}

test('the tracker follows a moving, growing subject', () => {
  run(60).forEach((s, i) => {
    assert.ok(!s.lost, `frame ${i} lost`);
    assert.ok(Math.hypot(s.x - at(i).x, s.y - at(i).y) < 2, `frame ${i} is off`);
    assert.ok(Math.abs(s.scale - at(i).r / 24) < 0.08, `frame ${i} size is off`);
  });
});

test('a covered subject is found again and the gap is a straight line', () => {
  const raw = run(60, (i) => i >= 25 && i < 33);
  assert.ok(raw.slice(25, 33).every((s) => s.lost));
  assert.ok(Math.hypot(raw[59].x - at(59).x, raw[59].y - at(59).y) < 2);
  const smooth = smoothTrack(raw);
  smooth.forEach((s, i) => assert.ok(Math.hypot(s.x - at(i).x, s.y - at(i).y) < 6, `frame ${i} jumped`));
});

/** A textured square turned by `angle`, with an optional hand-like bar over it. */
function turned(cx, cy, angle, { bar = null, gone = false } = {}) {
  const data = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let v = y < 110 ? 170 : 90; // a wall over a table: large shapes, no detail
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const u = dx * Math.cos(angle) + dy * Math.sin(angle);
      const w = -dx * Math.sin(angle) + dy * Math.cos(angle);
      if (!gone && Math.abs(u) < 30 && Math.abs(w) < 30) {
        v = 128 + 50 * Math.sin(u / 3.1 + 1) * Math.cos(w / 4.3) + 40 * Math.sin((u + 2 * w) / 7);
      }
      if (bar !== null && Math.abs(x - bar) < 11) v = 205 + 6 * Math.sin(y / 3);
      data[y * W + x] = v + ((x * 7 + y * 13) % 5);
    }
  }
  return { data, width: W, height: H };
}
const square = { x: 130, y: 70, w: 60, h: 60 }; // centred on 160, 100

test('a subject that tilts is followed, and the tilt is measured', () => {
  const tracker = createMotionTracker(turned(160, 100, 0), square);
  for (let i = 1; i <= 40; i += 1) {
    const s = tracker.step(turned(160 + i, 100, i * 0.02));
    assert.ok(!s.lost, `frame ${i} lost`);
    assert.ok(Math.hypot(s.x - 160 - i, s.y - 100) < 1.5, `frame ${i} is off`);
    assert.ok(Math.abs(s.angle - i * 0.02) < 0.04, `frame ${i} tilt is off`);
  }
});

test('something passing in front does not carry the box away', () => {
  for (const speed of [1, 2.4, 5]) {
    const tracker = createMotionTracker(turned(160, 100, 0), square);
    let s;
    for (let bar = 90; bar < 240; bar += speed) {
      s = tracker.step(turned(160, 100, 0, { bar }));
      assert.ok(Math.hypot(s.x - 160, s.y - 100) < 8, `speed ${speed}: pulled along at ${bar}`);
    }
    assert.ok(!s.lost && Math.hypot(s.x - 160, s.y - 100) < 1, `speed ${speed}: did not settle back`);
  }
});

test('a subject that vanishes or leaves the picture is reported lost', () => {
  const taken = createMotionTracker(turned(160, 100, 0), square);
  for (let i = 1; i < 10; i += 1) assert.ok(!taken.step(turned(160, 100, 0)).lost);
  for (let i = 0; i < 30; i += 1) assert.ok(taken.step(turned(160, 100, 0, { gone: true })).lost, `ghost at ${i}`);

  const leaving = createMotionTracker(turned(160, 100, 0), square);
  const path = Array.from({ length: 60 }, (_, i) => leaving.step(turned(160 - (i + 1) * 5, 100, 0)));
  assert.ok(path.slice(0, 24).every((s) => !s.lost), 'lost while it was all there');
  assert.ok(path.slice(40).every((s) => s.lost), 'still found after it left');
});

test('a sighting of a few frames between two losses is not used', () => {
  const s = (x, lost) => ({ x, y: 0, scale: 1, angle: 0, lost });
  const out = smoothTrack([s(0, false), s(0, false), s(0, true), s(0, true), s(90, false), s(90, false), s(0, true), s(0, true), s(0, true)]);
  assert.ok(out.every((p) => p.x === 0));
  assert.equal(out.filter((p) => p.lost).length, 7);
});

test('a flat area is refused', () => {
  const flat = { data: new Uint8Array(W * H).fill(120), width: W, height: H };
  assert.throws(() => createMotionTracker(flat, { x: 50, y: 50, w: 40, h: 40 }), /no detail/);
});

test('video and project positions convert both ways through a moved, turned, zoomed clip', () => {
  const g = {
    mediaWidth: 1080, mediaHeight: 1920, projectWidth: 1920, projectHeight: 1080,
    transform: { x: 40, y: -10, rotation: 20, scaleX: 1.5, scaleY: 1.5, pivotX: 0.1, pivotY: 0.2 },
  };
  const back = projectPointToVideo(videoPointToProject({ x: 300, y: 700 }, g), g);
  assert.ok(Math.abs(back.x - 300) < 1e-6 && Math.abs(back.y - 700) < 1e-6);
  // A portrait video leaves bars at the sides; a box there is not on the video.
  assert.equal(projectBoxToVideo({ x: 0, y: 500, w: 50, h: 50 }, { ...g, transform: {} }), null);
});

const clip = { id: 'v', name: 'cam', startTime: 10, duration: 8, components: [{ type: 'Transform' }, { type: 'VideoRenderer', src: 'a.mp4' }] };
const text = { id: 't', name: 'name', startTime: 12, duration: 4, components: [{ type: 'Transform', x: 100, y: 50, scaleX: 2, scaleY: 2 }, { type: 'TextRenderer' }] };

test('follow keys are clip-local, keep the distance or centre, and cover only the shared time', () => {
  const samples = Array.from({ length: 9 }, (_, i) => ({ time: 10 + i, x: i * 10, y: 0, scale: 1 + i * 0.1 }));
  const keep = followKeyframes(samples, text);
  assert.deepEqual(keep.x.map((k) => [k.time, k.value]), [[0, 100], [4, 140]]);
  const centred = followKeyframes(samples, text, { snap: true, followScale: true });
  assert.deepEqual(centred.x.map((k) => k.value), [20, 60]);
  assert.equal(centred.scaleX[0].value, 2);
  assert.ok(Math.abs(centred.scaleX.at(-1).value - 2 * (1.6 / 1.2)) < 1e-3);
  // Something 100 px above a head that tilts 90 degrees ends up beside it.
  const above = { ...text, components: [{ type: 'Transform', x: 20, y: -100, rotation: 5 }] };
  const tilt = followKeyframes(samples.map((q) => ({ ...q, x: 20, rotation: Math.max(0, q.time - 12) * 22.5 })), above, { followRotation: true });
  assert.ok(Math.abs(tilt.x.at(-1).value - 120) < 0.1 && Math.abs(tilt.y.at(-1).value) < 0.1);
  assert.deepEqual([tilt.rotation[0].value, tilt.rotation.at(-1).value], [5, 95]);
  assert.equal(keep.rotation, undefined);
  // Redoing it from the middle keeps the first half.
  const merged = mergeFollowKeyframes({ ...text, keyframes: { Transform: { x: [{ id: 'a', time: 0, value: 1 }, { id: 'b', time: 3, value: 2 }], opacity: [] } } },
    { x: [{ id: 'c', time: 2, value: 9 }] });
  assert.deepEqual(merged.Transform.x.map((k) => k.id), ['a', 'c']);
  assert.ok(merged.Transform.opacity);
});

test('a child of the video does not get the video move twice', () => {
  const zoomed = { ...clip, components: [{ type: 'Transform', x: 500, scaleX: 2, scaleY: 2 }, clip.components[1]] };
  const o = { clip: zoomed, mediaWidth: 1920, mediaHeight: 1080, projectWidth: 1920, projectHeight: 1080 };
  const s = [{ local: 0, x: 1060, y: 540, scale: 1 }];
  assert.equal(samplesToProject(s, { ...o, target: text })[0].x, 700);
  assert.equal(samplesToProject(s, { ...o, target: { ...text, parentId: 'v' } })[0].x, 100);
});

test('impossible pairs are explained', () => {
  assert.equal(followProblem(clip, text), null);
  assert.match(followProblem(text, clip), /needs a video/);
  assert.match(followProblem(clip, clip), /itself/);
  assert.match(followProblem(clip, { ...text, parentId: 'x' }), /child of another/);
  assert.match(followProblem(clip, { ...text, startTime: 30 }), /same time/);
});

test('a straight line needs two keys', () => {
  assert.equal(simplifyCurve(Array.from({ length: 50 }, (_, i) => ({ time: i, value: i * 3 })), 0.5).length, 2);
});

/** Buzz through two resonances: steady = a held vowel, moving = speech-like. */
function voice(seconds, f0, formants, rate = 8000) {
  const out = new Float32Array(seconds * rate);
  const st = [[0, 0], [0, 0]];
  let ph = 0;
  for (let i = 0; i < out.length; i += 1) {
    ph += f0 / rate;
    const pulse = ph >= 1 ? 1 : 0;
    if (ph >= 1) ph -= 1;
    formants(i / rate).forEach((f, k) => {
      const r = Math.exp((-Math.PI * 90) / rate);
      const y = pulse + 2 * r * Math.cos((2 * Math.PI * f) / rate) * st[k][0] - r * r * st[k][1];
      st[k][1] = st[k][0];
      st[k][0] = y;
      out[i] += y * 0.05;
    });
    out[i] *= Math.min(1, i / 300, (out.length - i) / 400);
  }
  return out;
}
const join = (parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const pause = (s) => new Float32Array(s * 8000);
const speech = (s) => voice(s, 130, (t) => [450 + 250 * Math.sin(t * 31), 1500 + 700 * Math.sin(t * 23)]);

test('a held vowel is found, changing speech is not', () => {
  const audio = join([speech(1.2), pause(0.3), voice(0.6, 120, () => [500, 1700]), pause(0.3), speech(1.5)]);
  const found = detectFillers(audio, 8000);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].start - 1.5) < 0.08 && Math.abs(found[0].end - 2.1) < 0.08, JSON.stringify(found));
  assert.deepEqual(detectFillers(pause(3), 8000), []);
  assert.deepEqual(detectFillers(new Float32Array(10), 8000), []);
});

test('cuts next to each other join, and what is left is the inverse', () => {
  const cuts = mergeCuts([{ start: 1, end: 2 }, { start: 5, end: 6 }], [{ start: 2.1, end: 2.6 }]);
  assert.deepEqual(cuts.map((c) => [c.start, c.end]), [[1, 2.6], [5, 6]]);
  assert.deepEqual(keptFromCuts(cuts, 8), [{ start: 0, duration: 1 }, { start: 2.6, duration: 2.4 }, { start: 6, duration: 2 }]);
  assert.deepEqual(keptFromCuts([{ start: 0, end: 8 }], 8), []);
});

test('media paths: absolute, project-relative and the app asset URL', () => {
  assert.match(clipMediaPath('/p', 'media/a.wav').replace(/\\/g, '/'), /\/p\/media\/a\.wav$/);
  if (process.platform === 'win32') {
    assert.equal(clipMediaPath('D:\\p', 'http://asset.localhost/D%3A%5Cmy%20clips%5Ca.wav'), 'D:\\my clips\\a.wav');
  }
});

test('an empty track list means every track moves left', () => {
  const p = { entities: [
    { id: 'v', name: 'v', type: 'audio', trackId: 'a', startTime: 0, duration: 10, components: [{ type: 'AudioSource', src: 'x' }] },
    { id: 'z', name: 'z', type: 'text', trackId: 'b', startTime: 10, duration: 1, components: [] },
  ] };
  cutClipSilence(p, { clipId: 'v', kept: [{ start: 0, duration: 7 }], trackIds: [] });
  assert.equal(p.entities.find((e) => e.id === 'z').startTime, 7);
});
