/**
 * Pixel effects for scripts: `draw.shader(glsl, { uniforms })` runs a fragment
 * shader over the footage below the clip (or any image) and draws the result.
 *
 * The script writes one function; everything else is supplied:
 *
 *   vec4 effect(vec2 uv) {              // uv: 0..1, (0,0) = top left
 *     uv.x += sin(uv.y * 40.0 + time * 6.0) * amount;
 *     return pixel(uv);                 // the footage at uv, edges clamped
 *   }
 *
 * Available: `pixel(uv)`, `resolution` (vec2, px), `time` (clip seconds), and
 * one uniform per entry of `uniforms` (number -> float, [x, y] -> vec2, …,
 * '#rrggbb' -> vec3).
 */

const VERTEX = `
attribute vec2 position;
varying vec2 _uv;
void main() {
  _uv = vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5);
  gl_Position = vec4(position, 0.0, 1.0);
}`;

/** GLSL type + numbers for a uniform value, or null when it is not usable. */
export function uniformOf(value) {
  if (typeof value === 'boolean') return { type: 'float', data: [value ? 1 : 0] };
  if (typeof value === 'number') return { type: 'float', data: [Number.isFinite(value) ? value : 0] };
  if (typeof value === 'string') {
    const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value);
    return m ? { type: 'vec3', data: m.slice(1).map((h) => parseInt(h, 16) / 255) } : null;
  }
  if (Array.isArray(value) && value.length >= 2 && value.length <= 4) {
    return { type: `vec${value.length}`, data: value.map((v) => Number(v) || 0) };
  }
  return null;
}

/** Full fragment source around the script's `effect`. */
export function buildFragmentSource(effect, uniforms = {}) {
  const declared = Object.entries(uniforms)
    .map(([name, value]) => [name, uniformOf(value)])
    .filter(([name, u]) => u && !new RegExp(`uniform\\s+\\w+\\s+${name}\\b`).test(effect))
    .map(([name, u]) => `uniform ${u.type} ${name};`)
    .join('\n');
  return `precision highp float;
varying vec2 _uv;
uniform sampler2D _source;
uniform vec2 resolution;
uniform float time;
${declared}
vec4 pixel(vec2 uv) { return texture2D(_source, clamp(uv, 0.0, 1.0)); }
#line 1
${effect}
void main() { gl_FragColor = effect(_uv); }`;
}

const MAX_PROGRAMS = 48;
let shared = null;

function createRenderer() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', {
    alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false,
  });
  if (!gl) throw new Error('draw.shader: WebGL is not available on this machine.');
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return { canvas, gl, buffer, texture, programs: new Map() };
}

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  const log = gl.getShaderInfoLog(shader);
  gl.deleteShader(shader);
  throw new Error(`draw.shader: the GLSL does not compile.\n${String(log || '').replace(/\0/g, '').trim()}`);
}

function programFor(r, source) {
  const hit = r.programs.get(source);
  if (hit) {
    r.programs.delete(source);
    r.programs.set(source, hit);
    return hit;
  }
  const { gl } = r;
  const entry = { program: null, failed: false, locations: new Map() };
  r.programs.set(source, entry);
  try {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, source));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`draw.shader: ${gl.getProgramInfoLog(program) || 'the program does not link.'}`);
    }
    entry.program = program;
  } catch (err) {
    // Reported once: a broken shader must not fill the Console every frame.
    entry.failed = true;
    throw err;
  }
  while (r.programs.size > MAX_PROGRAMS) {
    const oldest = r.programs.keys().next().value;
    if (r.programs.get(oldest).program) gl.deleteProgram(r.programs.get(oldest).program);
    r.programs.delete(oldest);
  }
  return entry;
}

/**
 * Run `effect` over `source` (canvas, image or video). Returns a canvas that is
 * REUSED by the next call, so draw it right away; null when the shader failed.
 */
export function renderScriptShader({ effect, source, width, height, time = 0, uniforms = {} }) {
  if (!source || !(width > 0) || !(height > 0)) return null;
  if (!shared || shared.gl.isContextLost()) shared = createRenderer();
  const r = shared;
  const { gl, canvas } = r;
  const entry = programFor(r, buildFragmentSource(effect, uniforms));
  if (entry.failed) return null;

  const w = Math.round(width);
  const h = Math.round(height);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  gl.viewport(0, 0, w, h);
  gl.useProgram(entry.program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, r.texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

  const set = (name, data) => {
    let loc = entry.locations.get(name);
    if (loc === undefined) {
      loc = gl.getUniformLocation(entry.program, name);
      entry.locations.set(name, loc);
    }
    if (loc) gl[`uniform${data.length}fv`](loc, data);
  };
  gl.uniform1i(gl.getUniformLocation(entry.program, '_source'), 0);
  set('resolution', [w, h]);
  set('time', [time]);
  for (const [name, value] of Object.entries(uniforms)) {
    const u = uniformOf(value);
    if (u) set(name, u.data);
  }

  const position = gl.getAttribLocation(entry.program, 'position');
  gl.bindBuffer(gl.ARRAY_BUFFER, r.buffer);
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return canvas;
}
