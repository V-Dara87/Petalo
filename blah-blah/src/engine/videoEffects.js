/**
 * Colour correction and green screen for video clips: the `VideoEffects`
 * component, its field schema and the one WebGL pass that draws it.
 *
 * The preview (VideoEffectsCanvas) and the export (drawExportFrame) both call
 * renderVideoEffects, so what is seen is what is exported. The values are
 * ordinary component fields, so the Dopesheet can keyframe them.
 */

import { resolveKeyframedComponents } from './keyframes.js';

const isKeying = (v) => Boolean(v.chromaEnabled);
const amount = (name, label, title) => ({
  name, type: 'number', label, slider: true, step: 0.01, min: -1, max: 1, defaultVal: 0, ...(title ? { title } : {}),
});

/** Inspector + Dopesheet schema. Every default leaves the picture unchanged. */
export const VIDEO_EFFECTS_FIELDS = [
  { name: 'exposure', type: 'number', label: 'Exposure', slider: true, step: 0.01, min: -2, max: 2, defaultVal: 0, title: 'Colour' },
  amount('contrast', 'Contrast'),
  amount('highlights', 'Highlights'),
  amount('shadows', 'Shadows'),
  amount('temperature', 'Warmth'),
  amount('tint', 'Tint'),
  amount('saturation', 'Saturation'),
  { name: 'chromaEnabled', type: 'boolean', label: 'Turn on', defaultVal: false, title: 'Green Screen' },
  { name: 'keyColor', type: 'color', label: 'Key colour', defaultVal: '#00b140', showIf: isKeying },
  { name: 'similarity', type: 'number', label: 'Range', slider: true, step: 0.01, min: 0, max: 1, defaultVal: 0.35, showIf: isKeying },
  { name: 'smoothness', type: 'number', label: 'Soft edge', slider: true, step: 0.01, min: 0, max: 1, defaultVal: 0.15, showIf: isKeying },
  { name: 'spill', type: 'number', label: 'Clean spill', slider: true, step: 0.01, min: 0, max: 1, defaultVal: 0.7, showIf: isKeying },
];

const COLOUR_FIELDS = ['exposure', 'contrast', 'highlights', 'shadows', 'temperature', 'tint', 'saturation'];

/** One-click looks: only the colour fields, so a green screen key survives. */
export const COLOUR_PRESETS = [
  { id: 'none', label: 'Reset', values: {} },
  { id: 'bright', label: 'Bright', values: { exposure: 0.35, shadows: 0.3, contrast: 0.05, saturation: 0.08 } },
  { id: 'punchy', label: 'Punchy', values: { contrast: 0.22, saturation: 0.2, shadows: 0.1 } },
  { id: 'warm', label: 'Warm', values: { temperature: 0.28, exposure: 0.08, saturation: 0.05 } },
  { id: 'cool', label: 'Cool', values: { temperature: -0.28, contrast: 0.06 } },
  { id: 'bw', label: 'B & W', values: { saturation: -1, contrast: 0.15 } },
].map((p) => ({ ...p, values: { ...Object.fromEntries(COLOUR_FIELDS.map((f) => [f, 0])), ...p.values } }));

export function createVideoEffectsComponent(overrides = {}) {
  return { type: 'VideoEffects', ...Object.fromEntries(VIDEO_EFFECTS_FIELDS.map((f) => [f.name, f.defaultVal])), ...overrides };
}

export function parseHexColour(hex) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || '').trim());
  if (!m) return [0, 177 / 255, 64 / 255];
  const s = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
}

/**
 * The effect values of a clip, clamped to their ranges, or null when nothing
 * would change (the caller then draws the plain video, at no cost).
 * Pass keyframe-resolved components for animated values.
 */
export function resolveVideoEffects(components) {
  const comp = (components || []).find((c) => c.type === 'VideoEffects');
  if (!comp || comp.enabled === false) return null;
  const fx = {};
  for (const f of VIDEO_EFFECTS_FIELDS) {
    const v = comp[f.name] ?? f.defaultVal;
    if (f.type === 'number') fx[f.name] = Number.isFinite(Number(v)) ? Math.min(f.max, Math.max(f.min, Number(v))) : f.defaultVal;
    else fx[f.name] = f.type === 'boolean' ? v === true : v;
  }
  if (!fx.chromaEnabled && COLOUR_FIELDS.every((k) => Math.abs(fx[k]) < 1e-4)) return null;
  return fx;
}

const VERTEX = 'attribute vec2 p; varying vec2 uv; void main(){ uv = p*0.5+0.5; gl_Position = vec4(p,0.0,1.0); }';
const FRAGMENT = `
precision highp float;
varying vec2 uv;
uniform sampler2D tex;
uniform vec2 texel;
uniform float exposure, contrast, highlights, shadows, temperature, tint, saturation;
uniform float keying, similarity, smoothness, spill;
uniform vec3 keyColor;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
vec2 cbcr(vec3 c) {
  return vec2(dot(c, vec3(-0.1146, -0.3854, 0.5)), dot(c, vec3(0.5, -0.4542, -0.0458)));
}
float matte(vec2 at, vec2 key, float near, float far) {
  return smoothstep(near, far, distance(cbcr(texture2D(tex, at).rgb), key));
}
void main() {
  vec3 c = texture2D(tex, uv).rgb;
  float a = 1.0;
  if (keying > 0.5) {
    vec2 key = cbcr(keyColor);
    float near = similarity * 0.5;
    float far = near + 0.01 + smoothness * 0.3;
    a = matte(uv, key, near, far) * 0.5
      + (matte(uv + vec2(texel.x, 0.0), key, near, far) + matte(uv - vec2(texel.x, 0.0), key, near, far)
       + matte(uv + vec2(0.0, texel.y), key, near, far) + matte(uv - vec2(0.0, texel.y), key, near, far)) * 0.125;
    // Spill: take out the part of the colour that points at the key colour.
    vec2 dir = key / max(length(key), 1e-4);
    vec2 cc = cbcr(c);
    float toward = max(dot(cc, dir), 0.0) * spill;
    vec2 d = -dir * toward;
    c += vec3(1.5748 * d.y, -0.1873 * d.x - 0.4681 * d.y, 1.8556 * d.x);
    c = clamp(c, 0.0, 1.0);
  }
  // Exposure and white balance belong in linear light.
  vec3 lin = pow(c, vec3(2.2)) * exp2(exposure);
  vec3 wb = vec3(1.0 + 0.35 * temperature + 0.12 * tint, 1.0 - 0.22 * tint, 1.0 - 0.35 * temperature + 0.12 * tint);
  lin *= wb / dot(wb, LUMA);
  c = pow(max(lin, 0.0), vec3(1.0 / 2.2));
  float l = clamp(dot(c, LUMA), 0.0, 1.0);
  c += shadows * 1.4 * l * (1.0 - l) * (1.0 - l);
  c += highlights * 0.25 * smoothstep(0.35, 1.0, l);
  c = (c - 0.5) * (1.0 + contrast) + 0.5;
  l = dot(c, LUMA);
  c = clamp(mix(vec3(l), c, 1.0 + saturation), 0.0, 1.0);
  gl_FragColor = vec4(c * a, a);
}`;

const NUMBER_UNIFORMS = [...COLOUR_FIELDS, 'similarity', 'smoothness', 'spill'];

class VideoEffectsRenderer {
  constructor() {
    this.canvas = document.createElement('canvas');
    const gl = this.canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Video effects shader: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Video effects shader: ${gl.getProgramInfoLog(program)}`);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) {
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.u = {};
    for (const n of [...NUMBER_UNIFORMS, 'keying', 'keyColor', 'texel']) this.u[n] = gl.getUniformLocation(program, n);
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  }

  render(source, fx, maxWidth) {
    const { gl, canvas, u } = this;
    const sw = source.videoWidth || source.width;
    const sh = source.videoHeight || source.height;
    if (!sw || !sh || sw > this.maxSize || sh > this.maxSize) return null;
    const k = Math.min(1, (maxWidth || sw) / sw);
    const w = Math.max(1, Math.round(sw * k));
    const h = Math.max(1, Math.round(sh * k));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    for (const n of NUMBER_UNIFORMS) gl.uniform1f(u[n], fx[n]);
    gl.uniform1f(u.keying, fx.chromaEnabled ? 1 : 0);
    gl.uniform3fv(u.keyColor, parseHexColour(fx.keyColor));
    gl.uniform2f(u.texel, 1 / sw, 1 / sh);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return canvas;
  }
}

let shared = null;
let failed = false;

/**
 * Draws `source` (a <video> or canvas) with the effects into a shared canvas,
 * or returns null when that is impossible (no WebGL, frame not decoded); the
 * caller then falls back to the plain video. Copy the result before the next
 * call: every clip shares the canvas.
 */
export function renderVideoEffects(source, fx, { maxWidth = 0 } = {}) {
  if (!fx || !source || failed) return null;
  try {
    if (!shared || shared.gl.isContextLost()) shared = new VideoEffectsRenderer();
    return shared.render(source, fx, maxWidth);
  } catch (err) {
    if (!shared) failed = true; // shader or WebGL unavailable: do not retry every frame
    console.warn('Video effects could not be drawn:', err);
    return null;
  }
}

/** The effects of one side of a TransitionClip, with its keyframes read at the blend's current time. */
export function resolveTransitionSideEffects(transition, side) {
  const clip = transition?.entity;
  if (!side || !clip) return null;
  const time = (clip.startTime || 0) + (transition.progress || 0) * (clip.duration || 0);
  return resolveVideoEffects(resolveKeyframedComponents(side.entity, time - (side.entity.startTime || 0)));
}

// While the key colour is being picked, the preview shows the original video.
let picking = false;
const pickListeners = new Set();
export const isKeyPicking = () => picking;
export function setKeyPicking(on) {
  picking = on;
  pickListeners.forEach((l) => l());
}
export function subscribeKeyPicking(listener) {
  pickListeners.add(listener);
  return () => pickListeners.delete(listener);
}
