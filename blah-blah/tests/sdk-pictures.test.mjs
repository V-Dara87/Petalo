import test from 'node:test';
import assert from 'node:assert/strict';
import { DrawContext } from '../packages/blahblah-sdk/index.js';
import { DrawContext as DrawContextCopy } from '../packages/blahblah-sdk/drawContext.js';

/** Records drawImage calls in canvas pixels (translate / scale only). */
function fakeCtx(e = 0, f = 0) {
  let m = { e, f, a: 1, d: 1 };
  const stack = [];
  const calls = [];
  const ctx = new Proxy({ calls }, {
    get(target, key) {
      if (key === 'calls') return calls;
      if (key === 'save') return () => { stack.push({ ...m, smooth: target.imageSmoothingEnabled }); };
      if (key === 'restore') return () => { const s = stack.pop(); m = { ...s }; target.imageSmoothingEnabled = s.smooth; };
      if (key === 'translate') return (x, y) => { m.e += x * m.a; m.f += y * m.d; };
      if (key === 'scale') return (x, y) => { m.a *= x; m.d *= y; };
      if (key === 'getTransform') return () => m;
      if (key === 'drawImage') return (img, sx, sy, sw, sh, x, y, w, h) => {
        calls.push({ src: [sx, sy, sw, sh], box: [m.e + x * m.a, m.f + y * m.d, w * m.a, h * m.d], smooth: target.imageSmoothingEnabled });
      };
      if (key in target) return target[key];
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; },
  });
  ctx.imageSmoothingEnabled = true;
  return ctx;
}

const PIC = { width: 200, height: 100 };

for (const [name, Draw] of [['index.js', DrawContext], ['drawContext.js', DrawContextCopy]]) {
  const make = (ctx, host = {}) => new Draw(ctx, { width: 1000, height: 500, component: { __host: host } });

  test(`${name}: footage covers the frame from either origin`, () => {
    const host = { footage: { width: 500, height: 250 } };
    const topLeft = fakeCtx();
    make(topLeft, host).footage();
    const centered = fakeCtx(500, 250);
    make(centered, host).footage();
    const moved = fakeCtx(600, 250);
    const draw = make(moved, host);
    draw.centeredOrigin = true;
    draw.footage();
    assert.deepEqual(topLeft.calls[0].box, [0, 0, 1000, 500]);
    assert.deepEqual(topLeft.calls[0].src, [0, 0, 500, 250], 'the whole (half-size) bitmap');
    assert.deepEqual(centered.calls[0].box, [0, 0, 1000, 500]);
    assert.deepEqual(moved.calls[0].box, [100, 0, 1000, 500], "the script's own shift is kept");
  });

  test(`${name}: footage crop is in canvas pixels whatever the bitmap size`, () => {
    const ctx = fakeCtx();
    make(ctx, { footage: { width: 500, height: 250 } }).footage({ crop: { x: 100, y: 100, width: 200, height: 200 }, x: 300, y: 300, width: 100, height: 100 });
    assert.deepEqual(ctx.calls[0].src, [50, 50, 100, 100]);
    assert.deepEqual(ctx.calls[0].box, [250, 250, 100, 100]);
  });

  test(`${name}: images keep their shape, and pixel art stays sharp`, () => {
    const ctx = fakeCtx();
    const draw = make(ctx);
    draw.image(PIC, { x: 0, y: 0, width: 400 });
    draw.image(PIC, { x: 0, y: 0, width: 100, height: 100, pixelated: true });
    draw.image(PIC, { x: 0, y: 0, width: 100, height: 100, fit: 'cover' });
    assert.deepEqual(ctx.calls[0].box, [-200, -100, 400, 200]);
    assert.equal(ctx.calls[0].smooth, true);
    assert.deepEqual(ctx.calls[1].box, [-50, -25, 100, 50]);
    assert.equal(ctx.calls[1].smooth, false);
    assert.deepEqual(ctx.calls[2].src, [50, 0, 100, 100]);
    assert.equal(ctx.imageSmoothingEnabled, true, 'the setting does not leak');
  });

  test(`${name}: an image that is loading or missing draws nothing and does not throw`, () => {
    const ctx = fakeCtx();
    const draw = make(ctx, { image: () => null });
    assert.equal(draw.image('a.png').ready, false);
    assert.equal(draw.image(null).ready, false);
    assert.equal(draw.footage().ready, false);
    assert.equal(draw.shader('vec4 effect(vec2 uv) { return pixel(uv); }').ready, false);
    assert.equal(ctx.calls.length, 0);
  });
}
