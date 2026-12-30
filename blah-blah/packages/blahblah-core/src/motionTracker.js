/**
 * Motion tracking: follows one patch of a video (a face, a hand, a product)
 * from frame to frame and turns the path into keyframes for another clip.
 *
 * Pure maths on grey frames, no Node and no DOM, so the app (frames from
 * WebCodecs) and the CLI (frames from ffmpeg) run the very same tracker.
 *
 * Method, per frame:
 * 1. Up to 60 small details inside the box are followed on their own (pyramidal
 *    Lucas-Kanade, checked forwards and backwards). The move, turn and zoom most
 *    of them agree on is the guess (RANSAC).
 * 2. The guess is polished by comparing the picture in the box with how the
 *    subject looked at first and how it looked lately. When there is no good
 *    guess, the area around it is searched.
 * 3. The box is judged in 4 x 4 cells, so a hand over a part of the subject
 *    only takes those cells out. Too few good cells, no contrast left, or a box
 *    outside the picture means it is lost, and it says so.
 */

const PATCH = 32; // the box is always compared at PATCH x PATCH samples
const COARSE = 16;
const CELLS = 4;
const CELL_COUNT = CELLS * CELLS;
const ALL_CELLS = new Float32Array(CELL_COUNT).fill(1);
const MAX_POINTS = 60;
const MAX_VIEWS = 8;
const MIN_RUN = 10; // frames it must stay found to count after it was lost

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** RGBA pixels (canvas ImageData) -> grey frame. */
export function greyFromRgba(rgba, width, height) {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 1, p += 4) {
    data[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  }
  return { data, width, height };
}

/** Bilinear grey value; the caller keeps x and y inside the frame. */
function pixel({ data, width }, x, y) {
  const x0 = x | 0;
  const y0 = y | 0;
  const fx = x - x0;
  const p = y0 * width + x0;
  const top = data[p] + (data[p + 1] - data[p]) * fx;
  const low = data[p + width] + (data[p + width + 1] - data[p + width]) * fx;
  return top + (low - top) * (y - y0);
}

/** N x N samples of the turned box; -1 marks samples outside the picture. */
function samplePatch(frame, pose, w0, h0, n) {
  const v = new Float32Array(n * n);
  const c = Math.cos(pose.angle) * pose.scale;
  const s = Math.sin(pose.angle) * pose.scale;
  const maxX = frame.width - 1.001;
  const maxY = frame.height - 1.001;
  let inside = 0;
  for (let j = 0; j < n; j += 1) {
    const oy = ((j + 0.5) / n - 0.5) * h0;
    for (let i = 0; i < n; i += 1) {
      const ox = ((i + 0.5) / n - 0.5) * w0;
      const x = pose.x + ox * c - oy * s - 0.5;
      const y = pose.y + ox * s + oy * c - 0.5;
      if (x < 0 || y < 0 || x > maxX || y > maxY) v[j * n + i] = -1;
      else {
        v[j * n + i] = pixel(frame, x, y);
        inside += 1;
      }
    }
  }
  return { v, n, inside: inside / v.length };
}

/**
 * How alike two patches are (-1..1, brightness and contrast do not matter),
 * looking only at the cells that have weight. `gain`: contrast of `p` compared
 * with `t`.
 */
function compare(p, t, cells = ALL_CELLS) {
  const { v, n } = p;
  const u = t.v;
  const size = n / CELLS;
  let W = 0; let A = 0; let B = 0; let AA = 0; let BB = 0; let AB = 0;
  for (let j = 0; j < n; j += 1) {
    const row = ((j / size) | 0) * CELLS;
    for (let i = 0; i < n; i += 1) {
      const k = cells[row + ((i / size) | 0)];
      const a = v[j * n + i];
      const b = u[j * n + i];
      if (k === 0 || a < 0 || b < 0) continue;
      W += k; A += k * a; B += k * b; AA += k * a * a; BB += k * b * b; AB += k * a * b;
    }
  }
  if (W < 1) return { score: 0, gain: 0, ma: 0, mb: 0 };
  const va = AA / W - (A / W) ** 2;
  const vb = BB / W - (B / W) ** 2;
  if (va < 0.5 || vb < 0.5) return { score: 0, gain: Math.sqrt(Math.max(0, va) / Math.max(0.5, vb)), ma: A / W, mb: B / W };
  return { score: (AB / W - (A / W) * (B / W)) / Math.sqrt(va * vb), gain: Math.sqrt(va / vb), ma: A / W, mb: B / W };
}

/** 0..1 for each cell: does it still show the same thing as the template? */
function cellMatch(p, t, fit) {
  const { v, n } = p;
  const u = t.v;
  const size = n / CELLS;
  const out = new Float32Array(CELL_COUNT);
  let all = 0;
  let count = 0;
  for (let i = 0; i < u.length; i += 1) if (u[i] >= 0) { all += (u[i] - fit.mb) ** 2; count += 1; }
  const spread = Math.max(4, all / Math.max(1, count)); // the subject's own contrast
  for (let c = 0; c < CELL_COUNT; c += 1) {
    const x0 = (c % CELLS) * size;
    const y0 = ((c / CELLS) | 0) * size;
    let err = 0;
    let m = 0;
    for (let j = y0; j < y0 + size; j += 1) {
      for (let i = x0; i < x0 + size; i += 1) {
        const a = v[j * n + i];
        const b = u[j * n + i];
        if (a < 0 || b < 0) continue;
        err += ((a - fit.ma) / Math.max(0.2, fit.gain) - (b - fit.mb)) ** 2;
        m += 1;
      }
    }
    if (m > (size * size) / 2) out[c] = clamp((1.3 - err / m / spread) / 0.7, 0, 1);
  }
  return out;
}

/**
 * Likeness of the fine detail alone (-1..1): every cell is compared without its
 * own brightness. A bright wall over a dark floor can look like the subject as
 * a whole; its detail does not.
 */
function detailMatch(p, t, cells = ALL_CELLS) {
  const { v, n } = p;
  const u = t.v;
  const size = n / CELLS;
  let ab = 0; let aa = 0; let bb = 0;
  for (let c = 0; c < CELL_COUNT; c += 1) {
    if (cells[c] < 0.3) continue;
    let m = 0; let A = 0; let B = 0; let AA = 0; let BB = 0; let AB = 0;
    for (let j = 0; j < size; j += 1) {
      for (let i = 0; i < size; i += 1) {
        const q = (((c / CELLS) | 0) * size + j) * n + (c % CELLS) * size + i;
        const a = v[q];
        const b = u[q];
        if (a < 0 || b < 0) continue;
        m += 1; A += a; B += b; AA += a * a; BB += b * b; AB += a * b;
      }
    }
    if (m < size) continue;
    ab += AB - (A * B) / m;
    aa += AA - (A * A) / m;
    bb += BB - (B * B) / m;
  }
  return aa < 1 || bb < 1 ? 0 : ab / Math.sqrt(aa * bb);
}

/** Zero mean, length 1: two of these multiply to their likeness. Outside samples count as average. */
function normalized({ v }) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < v.length; i += 1) if (v[i] >= 0) { sum += v[i]; count += 1; }
  const m = sum / Math.max(1, count);
  let len = 0;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 1) if (v[i] >= 0) { out[i] = v[i] - m; len += out[i] * out[i]; }
  len = Math.sqrt(len) || 1;
  for (let i = 0; i < v.length; i += 1) out[i] /= len;
  return out;
}

const mean = (list) => list.reduce((s, x) => s + x, 0) / list.length;

/** Peak position between samples from three neighbouring scores. */
function parabola(l, c, r) {
  const d = l - 2 * c + r;
  return Math.abs(d) < 1e-9 ? 0 : clamp((l - r) / (2 * d), -0.5, 0.5);
}

/** The frame and its half and quarter size, for details that move far. */
function pyramid(frame) {
  const levels = [frame];
  while (levels.length < 4) {
    const f = levels[levels.length - 1];
    const width = f.width >> 1;
    const height = f.height >> 1;
    if (width < 24 || height < 24) break;
    const data = new Float32Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = y * 2 * f.width + x * 2;
        data[y * width + x] = (f.data[p] + f.data[p + 1] + f.data[p + f.width] + f.data[p + f.width + 1]) / 4;
      }
    }
    levels.push({ data, width, height });
  }
  return levels;
}

const WIN = 4; // half the window a detail is recognised by
const SIDE = WIN * 2 + 1;
const winV = new Float32Array(SIDE * SIDE);
const winX = new Float32Array(SIDE * SIDE);
const winY = new Float32Array(SIDE * SIDE);

/** Reads a detail's window with slopes; returns the slope matrix or null at the edge. */
function readWindow(f, x, y) {
  if (x < WIN + 1 || y < WIN + 1 || x > f.width - WIN - 3 || y > f.height - WIN - 3) return null;
  let xx = 0; let yy = 0; let xy = 0;
  for (let j = 0, k = 0; j < SIDE; j += 1) {
    for (let i = 0; i < SIDE; i += 1, k += 1) {
      const px = x + i - WIN;
      const py = y + j - WIN;
      const gx = (pixel(f, px + 1, py) - pixel(f, px - 1, py)) / 2;
      const gy = (pixel(f, px, py + 1) - pixel(f, px, py - 1)) / 2;
      winV[k] = pixel(f, px, py);
      winX[k] = gx;
      winY[k] = gy;
      xx += gx * gx; yy += gy * gy; xy += gx * gy;
    }
  }
  return { xx, yy, xy, det: xx * yy - xy * xy, strength: (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2 };
}

/** Where the detail at (x, y) of `from` is in `to` (Lucas-Kanade), or null. */
function followPoint(from, to, x, y, gx, gy) {
  let dx = 0;
  let dy = 0;
  const top = from.length - 1;
  dx = (gx - x) / 2 ** top;
  dy = (gy - y) / 2 ** top;
  for (let l = top; l >= 0; l -= 1) {
    const f = from[l];
    const t = to[l];
    const px = (x + 0.5) / 2 ** l - 0.5;
    const py = (y + 0.5) / 2 ** l - 0.5;
    const m = readWindow(f, px, py);
    if (m && m.det > 1) {
      for (let it = 0; it < 8; it += 1) {
        const qx = px + dx;
        const qy = py + dy;
        if (qx < WIN || qy < WIN || qx > t.width - WIN - 2 || qy > t.height - WIN - 2) {
          if (l === 0) return null;
          break;
        }
        let bx = 0; let by = 0; let off = 0;
        // The window's mean difference is taken out: a shadow is not a move.
        for (let k = 0; k < winV.length; k += 1) off += winV[k] - pixel(t, qx + (k % SIDE) - WIN, qy + ((k / SIDE) | 0) - WIN);
        off /= winV.length;
        for (let k = 0; k < winV.length; k += 1) {
          const d = winV[k] - pixel(t, qx + (k % SIDE) - WIN, qy + ((k / SIDE) | 0) - WIN) - off;
          bx += d * winX[k];
          by += d * winY[k];
        }
        const ux = (m.yy * bx - m.xy * by) / m.det;
        const uy = (m.xx * by - m.xy * bx) / m.det;
        dx += clamp(ux, -3, 3);
        dy += clamp(uy, -3, 3);
        if (ux * ux + uy * uy < 0.0009) break;
      }
    } else if (l === 0) return null;
    if (l > 0) { dx *= 2; dy *= 2; }
  }
  const out = { x: x + dx, y: y + dy };
  return out.x > 0 && out.y > 0 && out.x < to[0].width - 1 && out.y < to[0].height - 1 ? out : null;
}

/** Best move + turn + zoom for the pairs (least squares): q = m * p + t. */
function fitSimilarity(pairs) {
  const n = pairs.length;
  let px = 0; let py = 0; let qx = 0; let qy = 0;
  for (const p of pairs) { px += p.x; py += p.y; qx += p.qx; qy += p.qy; }
  px /= n; py /= n; qx /= n; qy /= n;
  let a = 0; let b = 0; let d = 0;
  for (const p of pairs) {
    const ux = p.x - px; const uy = p.y - py; const vx = p.qx - qx; const vy = p.qy - qy;
    a += ux * vx + uy * vy;
    b += ux * vy - uy * vx;
    d += ux * ux + uy * uy;
  }
  if (d < 1e-6) return null;
  a /= d; b /= d;
  return { a, b, tx: qx - a * px + b * py, ty: qy - b * px - a * py };
}

const inliersOf = (m, pairs, limit) => pairs.filter((p) =>
  Math.hypot(m.a * p.x - m.b * p.y + m.tx - p.qx, m.b * p.x + m.a * p.y + m.ty - p.qy) < limit);

/** The move most pairs agree on (RANSAC with a fixed sequence, so a rerun gives the same track). */
function agreeOnMove(pairs, limit) {
  if (pairs.length < 5) return null;
  let seed = 12345;
  const pick = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return pairs[(seed >> 8) % pairs.length];
  };
  let best = [];
  for (let k = 0; k < 80; k += 1) {
    const p = pick();
    const q = pick();
    if (Math.hypot(p.x - q.x, p.y - q.y) < limit * 4) continue;
    const m = fitSimilarity([p, q]);
    const zoom = m ? Math.hypot(m.a, m.b) : 0;
    if (zoom < 0.8 || zoom > 1.25 || Math.abs(Math.atan2(m.b, m.a)) > 0.5) continue;
    const hit = inliersOf(m, pairs, limit);
    if (hit.length > best.length) best = hit;
  }
  if (best.length < 5) return null;
  const m = fitSimilarity(best);
  return m && { ...m, share: best.length / pairs.length, count: best.length };
}

/**
 * @param {{data:Uint8Array,width:number,height:number}} firstFrame
 * @param {{x:number,y:number,w:number,h:number}} box top-left box in frame pixels
 */
export function createMotionTracker(firstFrame, box) {
  const w0 = Math.max(6, box.w);
  const h0 = Math.max(6, box.h);
  let pose = { x: box.x + box.w / 2, y: box.y + box.h / 2, scale: 1, angle: 0 };
  let held = pose; // where it was surely seen last, while it is lost
  let steady = MIN_RUN; // frames in a row it has been seen
  const sizes = []; // the last few scales: a box that collapses has slipped off
  let speed = { x: 0, y: 0 };
  let lostFrames = 0;
  let hopeful = 0; // frames in a row it seems to be back
  let cells = ALL_CELLS; // how well each part of the box is seen right now
  let before = pyramid(firstFrame);

  const viewAt = (frame, p) => ({ fine: samplePatch(frame, p, w0, h0, PATCH), coarse: samplePatch(frame, p, w0, h0, COARSE) });
  const first = viewAt(firstFrame, pose);
  const own = compare(first.fine, first.fine);
  if (own.score === 0 || patchContrast(first.fine) < 1.6) {
    throw new Error('This area has no detail to follow. Draw the box around something with edges or texture.');
  }
  let live = { fine: { ...first.fine, v: first.fine.v.slice() }, coarse: { ...first.coarse, v: first.coarse.v.slice() } };
  const views = [first]; // clear looks from other sides, to recognise it again

  const rate = (frame, p, weights) => {
    const patch = samplePatch(frame, p, w0, h0, PATCH);
    const a = compare(patch, live.fine, weights);
    const b = compare(patch, first.fine, weights);
    return { ...p, patch, score: Math.max(a.score, b.score), fit: a };
  };

  /** Hill-climb on position, zoom and turn with a shrinking step. */
  const polish = (frame, start, reach, weights) => {
    let best = rate(frame, start, weights);
    const radius = Math.max(8, (Math.hypot(w0, h0) / 2) * start.scale);
    for (let st = reach; st >= 0.2; st /= 2) {
      const zoom = Math.min(0.05, st / radius);
      const turn = Math.min(0.08, st / radius);
      for (let guard = 0, moved = true; moved && guard < 4; guard += 1) {
        moved = false;
        for (const [ox, oy, oz, ot] of [[st, 0, 0, 0], [-st, 0, 0, 0], [0, st, 0, 0], [0, -st, 0, 0], [0, 0, zoom, 0], [0, 0, -zoom, 0], [0, 0, 0, turn], [0, 0, 0, -turn]]) {
          const c = rate(frame, { x: best.x + ox, y: best.y + oy, scale: clamp(best.scale * (1 + oz), 0.15, 8), angle: best.angle + ot }, weights);
          if (c.score > best.score + 1e-5) {
            best = c;
            moved = true;
          }
        }
      }
    }
    return best;
  };

  /** Follows the details in the box; null when they do not agree on a move. */
  const guessFromDetails = (now) => {
    const c = Math.cos(pose.angle) * pose.scale;
    const s = Math.sin(pose.angle) * pose.scale;
    const found = [];
    const N = 12;
    for (let j = 0; j < N; j += 1) {
      for (let i = 0; i < N; i += 1) {
        if (cells[((j * CELLS / N) | 0) * CELLS + ((i * CELLS / N) | 0)] < 0.35) continue;
        const u = ((i + 0.5) / N - 0.5) * 0.94;
        const v = ((j + 0.5) / N - 0.5) * 0.94;
        if (u * u + v * v > 0.27) continue; // the corners of a box are mostly background
        const x = pose.x + u * w0 * c - v * h0 * s - 0.5;
        const y = pose.y + u * w0 * s + v * h0 * c - 0.5;
        const m = readWindow(before[0], x, y);
        if (m && m.strength > SIDE * SIDE * 0.6) found.push({ x, y, strength: m.strength });
      }
    }
    found.sort((p, q) => q.strength - p.strength);
    const pairs = [];
    const asked = found.slice(0, MAX_POINTS);
    for (const p of asked) {
      const q = followPoint(before, now, p.x, p.y, p.x + speed.x, p.y + speed.y);
      if (!q) continue;
      const back = followPoint(now, before, q.x, q.y, p.x, p.y);
      if (back && Math.hypot(back.x - p.x, back.y - p.y) < 0.8) pairs.push({ ...p, qx: q.x, qy: q.y });
    }
    const m = agreeOnMove(pairs, Math.max(1, Math.min(w0, h0) * pose.scale * 0.03));
    if (!m) return null;
    const x = pose.x - 0.5;
    const y = pose.y - 0.5;
    return {
      pose: {
        x: m.a * x - m.b * y + m.tx + 0.5,
        y: m.b * x + m.a * y + m.ty + 0.5,
        scale: clamp(pose.scale * Math.hypot(m.a, m.b), 0.15, 8),
        angle: pose.angle + Math.atan2(m.b, m.a),
      },
      share: m.count / asked.length,
      count: m.count,
    };
  };

  /** Looks around the last place, comparing small pictures. */
  const search = (frame, angles) => {
    const w = w0 * pose.scale;
    const h = h0 * pose.scale;
    const px = pose.x + speed.x;
    const py = pose.y + speed.y;
    const reach = Math.min(1 + lostFrames * 0.25, 3);
    const rx = clamp(w * 0.75, 10, frame.width / 4) * reach;
    const ry = clamp(h * 0.75, 10, frame.height / 4) * reach;
    // The further it looks, the wider the steps, so a long search stays quick.
    const wide = lostFrames ? 1.5 : 1;
    const stepX = Math.max(1, (w / COARSE) * wide, rx / 16);
    const stepY = Math.max(1, (h / COARSE) * wide, ry / 16);
    const looks = lostFrames ? views.map((t) => normalized(t.coarse)) : null;
    let best = { score: -2, x: px, y: py, scale: pose.scale, angle: pose.angle };
    for (const angle of angles) {
      for (let dy = -ry; dy <= ry; dy += stepY) {
        for (let dx = -rx; dx <= rx; dx += stepX) {
          const p = { x: px + dx, y: py + dy, scale: pose.scale, angle };
          if (p.x < 0 || p.y < 0 || p.x > frame.width || p.y > frame.height) continue;
          const patch = samplePatch(frame, p, w0, h0, COARSE);
          if (patch.inside < 0.5) continue;
          let score = -1;
          if (looks) {
            const v = normalized(patch);
            for (const t of looks) {
              let dot = 0;
              for (let i = 0; i < v.length; i += 1) dot += v[i] * t[i];
              if (dot > score) score = dot;
            }
          } else score = Math.max(compare(patch, live.coarse, cells).score, compare(patch, first.coarse, cells).score);
          if (score > best.score) best = { ...p, score };
        }
      }
    }
    return best;
  };

  return {
    /** Follow the subject into the next frame. `angle` is in radians, clockwise on screen. */
    step(frame) {
      const now = pyramid(frame);
      const stepSize = Math.max(1, Math.max(w0, h0) * pose.scale / COARSE);
      const seen = cells.map((k) => Math.max(0.05, k));
      let found = null;
      let guess = null;

      if (!lostFrames) {
        guess = guessFromDetails(now);
        if (guess) found = polish(frame, guess.pose, Math.min(1.5, stepSize / 2), seen);
        if (!found || found.score < 0.75) {
          const c = search(frame, [pose.angle]);
          const other = polish(frame, c, stepSize / 2, seen);
          // Details that agree are better evidence than a slightly better look elsewhere.
          if (!found || other.score > found.score + (guess && guess.share > 0.4 ? 0.2 : 0.05)) {
            found = other;
            guess = null;
          }
        }
      } else {
        // Turned while it was covered? Try one other angle in each frame.
        const turn = [0.35, -0.35, -pose.angle][lostFrames % 3];
        const c = search(frame, turn === 0 ? [pose.angle] : [pose.angle, pose.angle + turn]);
        found = polish(frame, c, stepSize / 2, ALL_CELLS);
      }

      let state = null;
      if (found.patch.inside >= 0.45) {
        const near = compare(found.patch, live.fine, seen);
        const old = compare(found.patch, first.fine, seen);
        const [look, fit] = near.score >= old.score ? [live.fine, near] : [first.fine, old];
        const match = cellMatch(found.patch, look, fit);
        const visible = mean(match);
        if (lostFrames) {
          // After losing it, only a clear match with a look it had counts;
          // "something similar nearby" is how a tracker jumps to the wrong thing.
          const back = views.some((t) => {
            const m = compare(found.patch, t.fine);
            return m.score >= 0.75 && m.gain > 0.5 && m.gain < 2 && detailMatch(found.patch, t.fine) >= 0.55;
          });
          if (back) state = { match, visible };
        } else {
          const moving = guess && guess.count >= 8 && guess.share >= 0.35;
          const contrast = fit.gain > 0.35 && fit.gain < 3;
          const detail = detailMatch(found.patch, look, match);
          if (contrast && visible >= 0.3 && fit.score >= (moving ? 0.45 : 0.65) && detail >= (moving ? 0.2 : 0.4)) state = { match, visible };
        }
      }

      const was = sizes[0] || found.scale;
      if (found.scale / was < 0.6 || found.scale / was > 1.7) state = null;

      before = now;
      if (state && lostFrames) {
        // Back? Only when it is seen there a few frames in a row.
        const near = hopeful === 0 || Math.hypot(found.x - pose.x, found.y - pose.y) < Math.max(w0, h0) * pose.scale * 0.5;
        hopeful = near ? hopeful + 1 : 0;
        if (hopeful > 0 && hopeful < 3) {
          pose = { x: found.x, y: found.y, scale: found.scale, angle: found.angle };
          return { ...held, score: found.score, lost: true };
        }
      }
      if (!state) {
        // Covered, gone or out of the picture: hold still and keep looking.
        // Lost again right after it seemed to be back: that was something else,
        // so go on looking from the last sure place.
        if (!lostFrames && steady >= MIN_RUN) held = pose;
        pose = held;
        steady = 0;
        sizes.length = 0;
        hopeful = 0;
        lostFrames += 1;
        speed = { x: 0, y: 0 };
        return { ...held, score: found.score, lost: true };
      }

      const e = 0.5;
      const at = (ox, oy) => rate(frame, { x: found.x + ox, y: found.y + oy, scale: found.scale, angle: found.angle }, seen).score;
      const next = {
        x: found.x + parabola(at(-e, 0), found.score, at(e, 0)) * e,
        y: found.y + parabola(at(0, -e), found.score, at(0, e)) * e,
        scale: found.scale,
        angle: found.angle,
      };
      speed = lostFrames ? { x: 0, y: 0 } : { x: (next.x - pose.x) * 0.8, y: (next.y - pose.y) * 0.8 };
      cells = lostFrames ? state.match : cells.map((k, i) => k * 0.5 + state.match[i] * 0.5);
      pose = next;
      lostFrames = 0;
      hopeful = 0;
      steady += 1;
      sizes.push(pose.scale);
      if (sizes.length > 12) sizes.shift();

      // Learn the new look slowly, and only in the parts that are clearly right,
      // so a hand passing by is not learned as part of the subject.
      if (state.visible > 0.6) {
        const look = viewAt(frame, pose);
        for (const key of ['fine', 'coarse']) {
          const t = live[key].v;
          const v = look[key].v;
          const n = live[key].n;
          const size = n / CELLS;
          for (let i = 0; i < t.length; i += 1) {
            const k = state.match[(((i / n) | 0) / size | 0) * CELLS + (((i % n) / size) | 0)];
            if (v[i] < 0 || k < 0.5) continue;
            t[i] = t[i] < 0 ? v[i] : t[i] + (v[i] - t[i]) * 0.12 * k;
          }
        }
        if (state.visible > 0.85 && look.fine.inside > 0.98
          && Math.max(...views.map((t) => compare(look.fine, t.fine).score)) < 0.8) {
          if (views.length >= MAX_VIEWS) views.splice(1, 1);
          views.push(look);
        }
      }
      return { ...pose, score: found.score, lost: false };
    },
  };
}

/** Standard deviation of a patch, in grey levels. */
function patchContrast({ v }) {
  const list = v.filter((x) => x >= 0);
  if (!list.length) return 0;
  const m = mean(list);
  return Math.sqrt(mean(list.map((x) => (x - m) ** 2)));
}

/** Seen for a moment between two losses is a mistake, not a sighting. */
function dropBlips(samples) {
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].lost || !samples[i - 1].lost) continue;
    let j = i;
    while (j < samples.length && !samples[j].lost) j += 1;
    if (j < samples.length && j - i < MIN_RUN) {
      for (let k = i; k < j; k += 1) samples[k] = { ...samples[i - 1] };
    }
    i = j;
  }
}

/**
 * Straight path across the frames where the subject was covered (a hand in
 * front of the face), then light smoothing (three-frame weighted mean) that
 * removes the shimmer, not the motion. `lost` stays set on the frames where it
 * was not seen.
 */
export function smoothTrack(input) {
  const samples = input.map((s) => ({ ...s, angle: s.angle || 0 }));
  dropBlips(samples);
  for (let i = 1; i < samples.length; i += 1) {
    if (!samples[i].lost) continue;
    let j = i;
    while (j < samples.length && samples[j].lost) j += 1;
    if (j < samples.length) {
      const a = samples[i - 1];
      const b = samples[j];
      for (let k = i; k < j; k += 1) {
        const t = (k - i + 1) / (j - i + 1);
        for (const f of ['x', 'y', 'scale', 'angle']) samples[k][f] = a[f] + (b[f] - a[f]) * t;
      }
    }
    i = j;
  }
  return samples.map((s, i) => {
    const a = samples[Math.max(0, i - 1)];
    const b = samples[Math.min(samples.length - 1, i + 1)];
    const mix = (k) => (a[k] + 2 * s[k] + b[k]) / 4;
    return { ...s, x: mix('x'), y: mix('y'), scale: mix('scale'), angle: mix('angle') };
  });
}

/** Fewest points whose straight lines stay within `tolerance` of the curve (Ramer-Douglas-Peucker). */
export function simplifyCurve(points, tolerance) {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i += 1) {
      const t = (points[i].time - points[a].time) / (points[b].time - points[a].time || 1);
      const d = Math.abs(points[i].value - (points[a].value + (points[b].value - points[a].value) * t));
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * Where a point of the source video shows on the project canvas, as the
 * offset from the frame centre that Transform x/y use. The video is fitted
 * inside the frame ("contain"), then moved by its own Transform.
 */
export function videoPointToProject(point, { mediaWidth, mediaHeight, projectWidth, projectHeight, transform = {} }) {
  const fit = Math.min(projectWidth / mediaWidth, projectHeight / mediaHeight);
  const pivotX = (transform.pivotX || 0) * projectWidth;
  const pivotY = (transform.pivotY || 0) * projectHeight;
  const x = ((point.x - mediaWidth / 2) * fit - pivotX) * (transform.scaleX ?? 1);
  const y = ((point.y - mediaHeight / 2) * fit - pivotY) * (transform.scaleY ?? 1);
  const r = ((transform.rotation || 0) * Math.PI) / 180;
  return {
    x: x * Math.cos(r) - y * Math.sin(r) + pivotX + (transform.x || 0),
    y: x * Math.sin(r) + y * Math.cos(r) + pivotY + (transform.y || 0),
  };
}

/** The reverse of videoPointToProject (for a box drawn on the preview). */
export function projectPointToVideo(point, { mediaWidth, mediaHeight, projectWidth, projectHeight, transform = {} }) {
  const fit = Math.min(projectWidth / mediaWidth, projectHeight / mediaHeight);
  const pivotX = (transform.pivotX || 0) * projectWidth;
  const pivotY = (transform.pivotY || 0) * projectHeight;
  const r = (-(transform.rotation || 0) * Math.PI) / 180;
  const dx = point.x - pivotX - (transform.x || 0);
  const dy = point.y - pivotY - (transform.y || 0);
  const x = (dx * Math.cos(r) - dy * Math.sin(r)) / (transform.scaleX || 1) + pivotX;
  const y = (dx * Math.sin(r) + dy * Math.cos(r)) / (transform.scaleY || 1) + pivotY;
  return { x: x / fit + mediaWidth / 2, y: y / fit + mediaHeight / 2 };
}

/**
 * A box drawn on the project canvas (top-left based project pixels) as a box
 * in the source video, or null when its middle is not on the video.
 */
export function projectBoxToVideo(box, { transform = {}, ...size }) {
  const { mediaWidth, mediaHeight, projectWidth, projectHeight } = size;
  const c = projectPointToVideo(
    { x: box.x + box.w / 2 - projectWidth / 2, y: box.y + box.h / 2 - projectHeight / 2 },
    { ...size, transform }
  );
  if (!(c.x > 0 && c.y > 0 && c.x < mediaWidth && c.y < mediaHeight)) return null;
  const fit = Math.min(projectWidth / mediaWidth, projectHeight / mediaHeight);
  const w = box.w / fit / Math.abs(transform.scaleX || 1);
  const h = box.h / fit / Math.abs(transform.scaleY || 1);
  return { x: c.x - w / 2, y: c.y - h / 2, w, h };
}

/** Size to shrink frames to before tracking: small is fast, but the box needs enough pixels. */
export function trackingFrameSize(mediaWidth, mediaHeight, box) {
  const long = Math.max(mediaWidth, mediaHeight);
  const wanted = Math.max(480, (long * 40) / Math.max(1, Math.min(box.w, box.h)));
  const k = Math.min(1, Math.min(960, wanted) / long);
  return { width: Math.max(16, Math.round((mediaWidth * k) / 2) * 2), height: Math.max(16, Math.round((mediaHeight * k) / 2) * 2) };
}

const transformOf = (entity) => entity?.components?.find((c) => c.type === 'Transform') || {};

/** Where a clip's video file is at clip-local time 0, and how fast it plays. */
export function clipVideoTiming(clip) {
  const video = clip?.components?.find((c) => c.type === 'VideoRenderer');
  const rate = (Number(video?.speed) || 1) * (Number(transformOf(clip).speed) || 1);
  return { src: video?.src || clip?.src || '', offset: Number(video?.mediaOffset) || 0, rate };
}

/** Why `target` cannot follow something in `clip`, or null when it can. */
export function followProblem(clip, target) {
  if (!clip?.components?.some((c) => c.type === 'VideoRenderer')) return 'Motion tracking needs a video clip.';
  if (transformOf(clip).is3D) return 'Turn off 3D on the video clip to track it.';
  if (!target) return null;
  const name = `"${target.name || target.id}"`;
  if (target.id === clip.id) return 'A clip cannot follow itself. Pick another clip.';
  if (transformOf(target).is3D) return `${name} is a 3D layer. Turn off 3D on it first.`;
  if (target.parentId && target.parentId !== clip.id) return `${name} is a child of another clip. Detach it first.`;
  if (clip.parentId) return 'The video clip is a child of another clip. Detach it first.';
  const cs = Number(clip.startTime) || 0;
  const ts = Number(target.startTime) || 0;
  if (ts >= cs + (Number(clip.duration) || 0) || ts + (Number(target.duration) || 0) <= cs) {
    return `${name} is not on screen at the same time as the video clip.`;
  }
  return null;
}

/**
 * Tracker output -> project seconds and canvas offsets.
 *
 * @param {{local:number,x:number,y:number,scale:number,angle?:number}[]} samples clip-local
 *   seconds, source-video pixels, radians
 * @param {{ clip: object, target: object, mediaWidth: number, mediaHeight: number, projectWidth: number, projectHeight: number, transformAt?: (local:number)=>object }} o
 *   transformAt: the video clip's Transform with keyframes read at a time, so a
 *   zoom on the video is followed too. A target that is a child of the clip
 *   already moves with it, so the clip's Transform is left out.
 */
export function samplesToProject(samples, { clip, target, transformAt, ...size }) {
  const child = Boolean(target && target.parentId === clip.id);
  return samples.map((s) => {
    const transform = child ? {} : (transformAt ? transformAt(s.local) : transformOf(clip));
    const p = videoPointToProject(s, { ...size, transform });
    return {
      time: (Number(clip.startTime) || 0) + s.local,
      x: p.x,
      y: p.y,
      scale: s.scale * Math.abs(transform.scaleX ?? 1),
      rotation: ((s.angle || 0) * 180) / Math.PI + (transform.rotation || 0),
    };
  });
}

/**
 * Puts follow keys on a clip's Transform. Keys before the tracked part stay, so
 * a track that went wrong halfway can be redone from there.
 */
export function mergeFollowKeyframes(target, keys) {
  const track = { ...(target.keyframes?.Transform || {}) };
  for (const [field, list] of Object.entries(keys)) {
    if (!list?.length) continue;
    track[field] = [...(track[field] || []).filter((k) => k.time < list[0].time - 1e-3), ...list];
  }
  return { ...(target.keyframes || {}), Transform: track };
}

const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Keyframes that make `target` follow a track.
 *
 * @param {{time:number,x:number,y:number,scale:number,rotation?:number}[]} samples project
 *   seconds and project-canvas offsets (videoPointToProject)
 * @param {object} target the clip that follows
 * @param {{ snap?: boolean, followScale?: boolean, followRotation?: boolean, tolerance?: number, base?: object }} [opts]
 *   snap: centre the clip on the point; otherwise it keeps the distance it has
 *   at the first sample. tolerance: project pixels a key may be off. base: the
 *   target's Transform at the first sample, when it is already keyframed.
 * @returns {{ x: object[], y: object[], scaleX?: object[], scaleY?: object[], rotation?: object[] }} clip-local keys
 */
export function followKeyframes(samples, target, { snap = false, followScale = false, followRotation = false, tolerance = 0.75, base = transformOf(target) } = {}) {
  if (!samples.length) throw new Error('Nothing was tracked.');
  const start = Number(target.startTime) || 0;
  const end = start + (Number(target.duration) || 0);
  const inside = samples.filter((s) => s.time >= start - 1e-6 && s.time <= end + 1e-6);
  if (!inside.length) throw new Error(`"${target.name || target.id}" does not play while the tracked part is on screen.`);
  const p0 = inside[0];
  const offX = snap ? 0 : (base.x || 0) - p0.x;
  const offY = snap ? 0 : (base.y || 0) - p0.y;
  const curve = (value, tol, digits) => simplifyCurve(
    inside.map((s) => ({ time: Math.max(0, s.time - start), value: value(s) })), tol
  ).map((k) => ({ id: `kf-track-${globalThis.crypto.randomUUID()}`, time: round(k.time, 4), value: round(k.value, digits) }));
  // The offset grows with the subject, so a hat stays on a head that comes closer.
  const grow = (s) => (followScale ? s.scale / p0.scale : 1);
  // ...and turns with it, so the hat also stays on a head that tilts.
  const turn = (s) => (followRotation ? (s.rotation || 0) - (p0.rotation || 0) : 0);
  const offset = (s) => {
    const r = (turn(s) * Math.PI) / 180;
    return { x: (offX * Math.cos(r) - offY * Math.sin(r)) * grow(s), y: (offX * Math.sin(r) + offY * Math.cos(r)) * grow(s) };
  };
  const keys = {
    x: curve((s) => s.x + offset(s).x, tolerance, 2),
    y: curve((s) => s.y + offset(s).y, tolerance, 2),
  };
  if (followRotation) keys.rotation = curve((s) => (base.rotation || 0) + turn(s), 0.5, 2);
  if (followScale) {
    keys.scaleX = curve((s) => (base.scaleX ?? 1) * grow(s), 0.01, 4);
    keys.scaleY = curve((s) => (base.scaleY ?? 1) * grow(s), 0.01, 4);
  }
  return keys;
}
