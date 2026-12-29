/**
 * Type declarations for @blahblah/sdk.
 *
 * This is a TYPES-ONLY convenience file — see index.js in this same
 * folder for the actual runtime classes and utilities that `extends`
 * and `import` resolve against in the browser. Both files are vendored
 * per-project (see projectFileSystem.js) so editor tooling (VS Code,
 * jsconfig.json) works offline and anywhere on disk.
 */

// ─── Script Libraries ────────────────────────────────────────────────────────

/** A loader for on-demand libraries exposed to scripts (see attachLoader / createLibsProxy in canvasRunner.js). */
export interface ScriptLibs {
  /** Three.js r128 (available once loaded). */
  THREE?: any;
  /** GSAP 3.12.5 (available once loaded). */
  gsap?: any;
  /** Explicitly load a canvas library before using it (recommended in onMount). */
  load(name: 'THREE' | 'gsap' | string): Promise<any>;
  [libName: string]: any;
}

// ─── Canvas / Visual Script Lifecycle Args ───────────────────────────────────

export interface ClipTimingArgs {
  /** Local clip time in seconds (0 at clip start). */
  time?: number;
  /** Timeline absolute current time in seconds (`startTime + time`). */
  timelineTime?: number;
  /** Total clip duration in seconds. */
  duration?: number;
  /** Total frames in this clip (duration * fps). */
  totalFrames?: number;
  /** Normalized clip progress from 0.0 (start) to 1.0 (end), clamped. */
  progress?: number;
  /** Timeline absolute start time of this clip in seconds. */
  startTime?: number;
  /** Timeline absolute end time of this clip in seconds (`startTime + duration`). */
  endTime?: number;
  /** Remaining time in this clip in seconds (`duration - time`), clamped at 0. */
  timeLeft?: number;
  /** Canvas width / height. */
  aspect?: number;
  /** This clip's Cues: `cue.progress('grass', 0.35)`. */
  cue?: CueReader;
}

/**
 * Reads the Cues of this clip: named flags on the timeline that the person
 * editing can drag. Times are seconds from the clip's start. `fallback` is used
 * while the clip has no Cue of that name.
 */
export interface CueReader {
  /** Time of a Cue, or `fallback` (default null). */
  (name: string, fallback?: number): number | null;
  /** 0 before the Cue, rising to 1 over `duration` seconds (default 0.5). */
  progress(name: string, duration?: number, fallback?: number): number;
  /** Seconds since the Cue (negative before it, -Infinity without one). */
  since(name: string, fallback?: number): number;
  passed(name: string, fallback?: number): boolean;
  has(name: string): boolean;
  /** Name of the last Cue passed, or `fallback`. */
  current(fallback?: string | null): string | null;
  readonly list: ReadonlyArray<{ name: string; time: number }>;
}

/**
 * Reads the timeline's sound at the playhead. `target` is a track name, a clip
 * name or an `entity` prop; leave it out for everything that is playing.
 * All values are 0..1, relative to that file's own loudness.
 */
export interface AudioReader {
  level(target?: string | EntityRef): number;
  bass(target?: string | EntityRef): number;
  mid(target?: string | EntityRef): number;
  treble(target?: string | EntityRef): number;
  /** 1 on a beat, falling to 0 over `decay` seconds (default 0.25). */
  beat(target?: string | EntityRef, decay?: number): number;
  /** Beats so far in the sound file. */
  beatCount(target?: string | EntityRef): number;
  bpm(target?: string | EntityRef): number;
  isPlaying(target?: string | EntityRef): boolean;
}

export interface MotionScriptMountArgs extends ClipTimingArgs {
  /** The host element the script owns. Append your own canvas/DOM into this. */
  container?: HTMLElement;
  /** This script's resolved `static props` values (Inspector-editable/keyframeable fields). */
  props?: Record<string, any>;
  /** On-demand library loader (`libs.THREE`, `await libs.load('THREE')`). */
  libs?: ScriptLibs;
  /** Resolved effective canvas width — see resolveCanvasSize in canvasRunner.js. */
  canvasWidth?: number;
  /** Resolved effective canvas height — see resolveCanvasSize in canvasRunner.js. */
  canvasHeight?: number;
  /**
   * Fluent 2D drawing context (DrawContext / CanvasKit) — available on
   * CanvasComponent scripts after the canvas is created in onMount.
   * Use `this.draw` or destructure `{ draw }` from the args object.
   */
  draw?: DrawContext | null;
  /** Stateless timeline helpers; supplied directly to Canvas lifecycle hooks. */
  tween?: typeof Tween;
  Tween?: typeof Tween;
}

export interface MotionScriptUpdateArgs extends ClipTimingArgs {
  /** The same host element passed to onMount. */
  container?: HTMLElement;
  /** Local clip time in seconds — a pure function of the timeline's playhead. */
  time?: number;
  /** Current frame number at the project's fps. */
  frame?: number;
  /** Project frames-per-second. */
  fps?: number;
  /** This script's resolved `static props` values. */
  props?: Record<string, any>;
  /** Resolved effective canvas width. */
  canvasWidth?: number;
  /** Resolved effective canvas height. */
  canvasHeight?: number;
  /**
   * Fluent 2D drawing context (DrawContext / CanvasKit).
   * Available on CanvasComponent scripts. Synced every frame with the latest
   * canvas size. `draw.clear()` and `draw.center()` replace the common
   * `ctx.clearRect` + `centerOrigin()` boilerplate.
   */
  draw?: DrawContext | null;
  /** The timeline's sound at the playhead: `audio.level('Voiceover')`. */
  audio?: AudioReader;
  /** Stateless timeline helpers; use `tween.between(...)` for deterministic values. */
  tween?: typeof Tween;
  Tween?: typeof Tween;
}

/**
 * Optional hook, called once (before onUpdate) when the playhead
 * jumps more than ~2 frames' worth in either direction (scrub / seek).
 * Use it to reset accumulated state (particles, counters, etc.).
 */
export interface MotionScriptSeekArgs extends ClipTimingArgs {
  container?: HTMLElement;
  time?: number;
  frame?: number;
  fps?: number;
  props?: Record<string, any>;
  canvasWidth?: number;
  canvasHeight?: number;
  tween?: typeof Tween;
  Tween?: typeof Tween;
}

export interface MotionScriptUnmountArgs {
  /** The same host element passed to onMount. */
  container?: HTMLElement;
}

// ─── DrawContext / CanvasKit ──────────────────────────────────────────────────

export interface RectResult {
  x: number; y: number; width: number; height: number; right: number; bottom: number;
}
export interface TextResult {
  x: number; y: number; width: number; height: number;
}
export interface RowResult {
  x: number; y: number; width: number; height: number;
}
export interface ProgressBarResult {
  x: number; y: number; width: number; height: number; progress: number;
}

export interface DrawStyleOptions {
  fill?: string;
  stroke?: string;
  lineWidth?: number;
  dash?: number[];
  shadow?: { color?: string; blur?: number; x?: number; y?: number };
  alpha?: number;
}

export interface DrawRectOptions extends DrawStyleOptions {
  x?: number; y?: number; width?: number; height?: number; radius?: number | { tl?: number; tr?: number; br?: number; bl?: number };
  anchor?: 'center' | 'top-left';
}
export interface DrawCircleOptions extends DrawStyleOptions {
  x?: number; y?: number; radius?: number;
}
export interface DrawEllipseOptions extends DrawStyleOptions {
  x?: number; y?: number; radiusX?: number; radiusY?: number; rotation?: number;
}
export interface DrawLineOptions extends DrawStyleOptions {
  from?: [number, number]; to?: [number, number]; cap?: CanvasLineCap;
}
export interface DrawArrowOptions extends DrawStyleOptions {
  from?: [number, number]; to?: [number, number]; fillHead?: boolean; headSize?: number; headAngle?: number;
}
export interface DrawPolygonOptions extends DrawStyleOptions {
  points?: [number, number][]; closed?: boolean;
}
export interface DrawTextOptions extends DrawStyleOptions {
  x?: number; y?: number; font?: string; size?: number; weight?: number; family?: string; style?: string;
  color?: string; strokeWidth?: number; align?: CanvasTextAlign; baseline?: CanvasTextBaseline; maxWidth?: number;
}
export interface DrawImageOptions {
  x?: number; y?: number; width?: number; height?: number;
  /** How the picture fills width x height. Default 'contain' (footage: 'fill'). */
  fit?: 'contain' | 'cover' | 'fill';
  anchor?: 'center' | 'top-left';
  /** Part of the source to use, in source pixels. */
  crop?: { x?: number; y?: number; width?: number; height?: number };
  /** Degrees, around the picture's center. */
  rotation?: number;
  flipX?: boolean; flipY?: boolean;
  /** Hard pixel edges when scaled up (pixel art). */
  pixelated?: boolean;
  radius?: number;
  /** A canvas filter, e.g. 'brightness(1.4) blur(4px)'. */
  filter?: string;
  alpha?: number;
  shadow?: DrawStyleOptions['shadow'];
}
export interface DrawImageResult {
  x: number; y: number; width: number; height: number;
  /** False while the picture is still loading (nothing was drawn). */
  ready: boolean;
}
export interface DrawTextWrapOptions extends DrawTextOptions {
  maxWidth?: number; lineHeight?: number; maxLines?: number;
}
export interface DrawTextBlockOptions extends Omit<DrawTextOptions, 'baseline'> {
  /** Widest line in px. Default 800. */
  width?: number;
  /** Tallest block in px. Default: no limit. */
  height?: number;
  /** Largest letter size; the block shrinks from here until it fits. Default 64. */
  size?: number;
  /** Smallest letter size. Default 40% of `size`. */
  minSize?: number;
  /** Line spacing as a multiple of the size. Default 1.55 for Khmer, else 1.28. */
  lineHeight?: number;
  maxLines?: number;
  /** Where `x` is on the lines. Default `'center'`. */
  align?: 'left' | 'center' | 'right';
  /** Where `y` is on the block. Default `'middle'`. */
  valign?: 'top' | 'middle' | 'bottom';
  /** Make the lines about equally long. Default true. */
  balance?: boolean;
  /** 0-1: how much of the text to show, letter by letter. Default 1. */
  letters?: number;
  /** Draw each line yourself: move or fade it, then call `paint()`. */
  drawLine?: (line: TextBlockLine & { size: number }, paint: () => void) => void;
  /** Only work out the lines and the size. */
  measureOnly?: boolean;
}
export interface TextBlockLine { text: string; x: number; y: number; width: number; index: number }
export interface TextBlockResult { x: number; y: number; width: number; height: number; size: number; lines: TextBlockLine[] }
export interface DrawBadgeOptions {
  x?: number; y?: number; bg?: string; color?: string; radius?: number; padding?: number | [number, number];
  size?: number; weight?: number; family?: string; border?: { color?: string; width?: number };
  shadow?: DrawStyleOptions['shadow']; alpha?: number; anchor?: 'center' | 'top-left';
}
export interface DrawProgressBarOptions {
  x?: number; y?: number; width?: number; height?: number; progress?: number;
  fill?: string; bg?: string; border?: string; radius?: number;
  label?: string; showPercentage?: boolean; font?: string; textColor?: string;
  anchor?: 'center' | 'top-left'; alpha?: number;
}
export interface DrawRowColumnItem {
  type?: 'text' | 'badge' | 'circle' | 'rect';
  width?: number; height?: number;
  render?: (draw: DrawContext, x: number, y: number, w: number, h: number) => void;
  [key: string]: any;
}
export interface DrawRowOptions {
  x?: number; y?: number; gap?: number; align?: 'center' | 'start' | 'end';
  anchor?: 'center' | 'top-left'; items?: DrawRowColumnItem[];
}

/**
 * Motion Canvas-style fluent 2D drawing wrapper. Available as `this.draw` on
 * any `CanvasComponent` and also passed as `draw` in `onMount` / `onUpdate` args.
 *
 * All coordinate space uses center-origin (0,0 = canvas center) by default —
 * matching `centerOrigin()` / `toScreen()` behaviour from `CanvasComponent`.
 *
 * @example
 * ```js
 * onUpdate({ draw }) {
 *   draw.clear();
 *   draw.center();
 *   draw.rect({ x: 0, y: 0, width: 300, height: 60, radius: 8, fill: '#1e293b' });
 *   draw.text('Hello World', { x: 0, y: 0, size: 28, color: '#fff' });
 * }
 * ```
 */
export class DrawContext {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  aspect: number;
  component: any;

  constructor(ctx: CanvasRenderingContext2D, options?: { width?: number; height?: number; component?: any });
  _sync(ctx: CanvasRenderingContext2D, width: number, height: number): this;

  /** Clears the full canvas. Pass a color to fill instead of clearing. */
  clear(color?: string): this;
  /** Translates origin to canvas center so (0,0) is the center. */
  center(): this;
  /** Resets the 2D transform to the identity matrix. */
  resetTransform(): this;
  /** Converts center-origin coordinates to top-left canvas pixel coordinates. */
  toScreen(x: number, y: number): { x: number; y: number };
  /** Converts top-left canvas pixel coordinates to center-origin coordinates. */
  fromScreen(x: number, y: number): { x: number; y: number };
  /** Runs `fn` inside a save/restore pair. Returns fn's return value. */
  isolate(fn: (draw: DrawContext) => any): any;
  save(): this;
  restore(): this;
  translate(x: number, y: number): this;
  /** @param unit 'deg' (default) or 'rad' */
  rotate(angle: number, unit?: 'deg' | 'rad'): this;
  scale(sx: number, sy?: number): this;
  /** Sets globalAlpha (clamped 0–1). */
  alpha(opacity: number): this;

  // ── Shapes ──
  rect(options?: DrawRectOptions): RectResult;
  circle(options?: DrawCircleOptions): { x: number; y: number; width: number; height: number; radius: number };
  ellipse(options?: DrawEllipseOptions): { x: number; y: number; width: number; height: number };
  line(options?: DrawLineOptions): { from: [number, number]; to: [number, number] };
  arrow(options?: DrawArrowOptions): { from: [number, number]; to: [number, number] };
  polygon(options?: DrawPolygonOptions): this;
  /** Draws a background grid centered at current origin. */
  grid(options?: { size?: number; stroke?: string; lineWidth?: number }): this;

  // ── Text ──
  /** Measures text without drawing it. */
  measureText(content: string, options?: DrawTextOptions): { width: number; height: number; font: string };
  /** Draws a single line of text. Returns bounding info. */
  text(content: string | number, options?: DrawTextOptions): TextResult;
  /**
   * Draws text that always fits its box: wrapped (Japanese and Khmer too, which
   * have no spaces) and made smaller when needed. (x, y) is the middle of the block.
   * @example draw.textBlock(props.title, { width: width * 0.8, height: 300, size: 90, family: props.font });
   */
  textBlock(content: string, options?: DrawTextBlockOptions): TextBlockResult;
  /** Draws word-wrapped text. Returns lines info. */
  textWrap(content: string, options?: DrawTextWrapOptions): { lines: string[]; count: number; totalHeight: number; maxWidth: number };
  /** Draws a filled pill/badge (bg rect + centered text). */
  badge(text: string, options?: DrawBadgeOptions): RectResult;

  // ── Composite ──
  /**
   * Draws a fully featured progress bar with optional label and percentage.
   * `progress` can be 0–1 or 0–100.
   */
  progressBar(options?: DrawProgressBarOptions): ProgressBarResult;

  // ── Clipping ──
  clipRect(region: { x?: number; y?: number; width?: number; height?: number; radius?: number; anchor?: 'center' | 'top-left' }, fn: (draw: DrawContext) => any): any;
  clipCircle(region: { x?: number; y?: number; radius?: number }, fn: (draw: DrawContext) => any): any;

  // ── Effects ──
  /** Wraps `fn` in a neon-glow shadow. */
  glow(color?: string, blur?: number, fn?: (draw: DrawContext) => any): any;
  /** Wraps `fn` with a drop shadow. */
  shadow(options: { color?: string; blur?: number; x?: number; y?: number }, fn: (draw: DrawContext) => any): any;

  // ── Auto-Layout ──
  /**
   * Lays out items horizontally (Row). Renders them and returns total bounds.
   * Items can specify `type: 'text' | 'badge' | 'circle' | 'rect'` or provide a
   * custom `render(draw, x, y, w, h)` function.
   */
  row(options?: DrawRowOptions): RowResult;
  /** Lays out items vertically (Column). Same item syntax as `row`. */
  column(options?: DrawRowOptions): RowResult;

  // ── Images & footage ──
  /**
   * Draws an image: an `asset('image')` prop, a URL, or a canvas / image you
   * already have. The app loads, decodes and caches it, redraws the preview when
   * it lands, and the export waits for it, so there is nothing to await.
   * Centered on (x, y) by default, like `rect`. Give one of width / height to
   * keep the aspect ratio. Nothing is drawn while `ready` is false.
   *
   * @example draw.image(props.logo, { x: 0, y: -200, width: 400 });
   * @example draw.image(props.hero, { width: 512, pixelated: true }); // pixel art
   */
  image(source: AssetRef | string | CanvasImageSource | null | undefined, options?: DrawImageOptions): DrawImageResult;
  /**
   * Draws the picture below this clip (every lower track, composited), so a
   * script can zoom, crop, split, tint or repeat the footage. With no options it
   * covers the frame, wherever the script's origin is. `crop` is in canvas
   * pixels, from the top left; x / y / width / height place the result.
   *
   * @example draw.footage({ crop: { x: 300, y: 500, width: 400, height: 400 }, width: 800, radius: 40 });
   */
  footage(options?: DrawImageOptions): DrawImageResult;
  /**
   * Runs a GLSL pixel effect over the footage below (or over `source`) and
   * draws the result. Write `vec4 effect(vec2 uv)`; uv is 0..1 from the top left.
   * Available: `pixel(uv)`, `resolution`, `time`, and each entry of `uniforms`
   * (number, [x, y], [x, y, z], '#rrggbb').
   *
   * @example
   * draw.shader(`vec4 effect(vec2 uv) {
   *   uv.x += sin(uv.y * 40.0 + time * 6.0) * amount;
   *   return pixel(uv);
   * }`, { uniforms: { amount: props.amount } });
   */
  shader(effect: string, options?: DrawImageOptions & {
    uniforms?: Record<string, number | boolean | string | number[]>;
    source?: AssetRef | string | CanvasImageSource | null;
  }): DrawImageResult;

  // ── High-Level Motion / Video Primitives ──
  /** Dims everything outside the specified spotlight area and cuts out a hole (destination-out). */
  spotlight(options?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    radius?: number | [number, number, number, number];
    shape?: 'rect' | 'circle';
    backdrop?: string;
    stroke?: string | null;
    lineWidth?: number;
    anchor?: 'top-left' | 'center';
  }): this;

  /** Progressively strokes the perimeter of a rectangle (0 to 1). */
  traceRect(options?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    radius?: number;
    progress?: number;
    stroke?: string;
    lineWidth?: number;
    anchor?: 'top-left' | 'center';
  }): this;

  /** Progressively strokes a circular arc (0 to 1). */
  traceCircle(options?: {
    x?: number;
    y?: number;
    radius?: number;
    progress?: number;
    stroke?: string;
    lineWidth?: number;
    startAngle?: number;
    clockwise?: boolean;
  }): this;

  /** Renders an arrow pointing from label position to target, optional target ping ring, and label card. */
  callout(options?: {
    fromX?: number;
    fromY?: number;
    toX?: number;
    toY?: number;
    text?: string;
    color?: string;
    textColor?: string;
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: number | string;
    lineWidth?: number;
    scale?: number;
    ping?: boolean;
    pingRadius?: number;
    cardBackground?: string;
  }): this;

  /** Renders an animated formatted number with optional prefix, suffix, uppercase label, and underline bar. */
  counter(options?: {
    x?: number;
    y?: number;
    value?: number;
    decimals?: number;
    prefix?: string;
    suffix?: string;
    label?: string;
    labelColor?: string;
    labelSize?: number;
    valueColor?: string;
    valueSize?: number;
    fontFamily?: string;
    underline?: boolean;
    underlineColor?: string;
    underlineWidth?: number | null;
    underlineThickness?: number;
  }): this;

  /** Renders a macOS-style window header bar with traffic light buttons and centered title. */
  windowBar(options?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    title?: string;
    controls?: boolean;
    background?: string;
    border?: string;
    titleColor?: string;
    radius?: number | [number, number, number, number];
    anchor?: 'top-left' | 'center';
  }): this;

  /** Renders 4 L-shaped corner brackets (e.g. for reticles, HUDs, or video borders). */
  cornerBrackets(options?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    length?: number;
    progress?: number;
    stroke?: string;
    lineWidth?: number;
    anchor?: 'top-left' | 'center';
  }): this;
}

/** Alias for DrawContext — the CanvasKit API surface. */
export const CanvasKit: typeof DrawContext;
export function createDrawContext(ctx: CanvasRenderingContext2D, options?: { width?: number; height?: number; component?: any }): DrawContext;

// ─── Scene Graph Nodes ────────────────────────────────────────────────────────

/** Base class for Motion Canvas-style scene graph nodes. */
export class CanvasNode {
  x: number | (() => number);
  y: number | (() => number);
  scale: number | (() => number);
  rotation: number | (() => number);
  opacity: number | (() => number);
  visible: boolean;
  children: CanvasNode[];
  parent: CanvasNode | null;

  constructor(options?: Partial<CanvasNode>);
  add(...children: CanvasNode[]): this;
  remove(child: CanvasNode): this;
  render(draw: DrawContext): void;
  drawSelf(draw: DrawContext): void;
}

export class RectNode extends CanvasNode {
  width: number | (() => number);
  height: number | (() => number);
  radius: number | (() => number);
  fill: string | null | (() => string | null);
  stroke: string | null | (() => string | null);
  lineWidth: number;
  anchor: 'center' | 'top-left';
}

export class TextNode extends CanvasNode {
  text: string | (() => string);
  size: number;
  weight: number;
  family: string;
  color: string | (() => string);
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
}

export class CircleNode extends CanvasNode {
  radius: number | (() => number);
  fill: string | null | (() => string | null);
  stroke: string | null | (() => string | null);
  lineWidth: number;
}

// ─── Script Gizmo Definitions ───────────────────────────────────────────────

export interface ScriptGizmoDef {
  /** Unique identifier for the gizmo within the script. */
  id: string;
  /** Human-readable label shown in tooltips and the numerical HUD. */
  label?: string;
  /** X coordinate in canvas pixels (0 to canvasWidth). */
  x: number;
  /** Y coordinate in canvas pixels (0 to canvasHeight). */
  y: number;
  /** Optional hit-testing width in pixels (minimum 28px). */
  width?: number;
  /** Optional hit-testing height in pixels (minimum 28px). */
  height?: number;
  /** Constraint axis for dragging: 'xy' (free), 'x' (horizontal only), 'y' (vertical only). */
  axes?: 'xy' | 'x' | 'y';
  /** Coordinate space: 'local' (centered at canvas/entity origin, 0,0 is center) or 'global' (top-left canvas pixel coordinates). Defaults to 'local'. */
  space?: 'local' | 'global';
  /** Local rotation angle in degrees for orienting local axis handles and constraining local directional drags. */
  rotation?: number;
  /** Origin point for local space: 'center' | 'top-left' | { x: number, y: number }. Defaults to 'center'. */
  origin?: 'center' | 'top-left' | { x: number; y: number };
  /** Display size: 'compact' (small objects/pins), 'normal' (standard), 'large'. */
  size?: 'compact' | 'normal' | 'large';
  /** Visual accent color of the handle (e.g. hex '#38bdf8'). */
  color?: string;
  /** Shape of the handle: 'circle' | 'rect' | 'diamond'. */
  shape?: 'circle' | 'rect' | 'diamond';
  /** Nested property path on script props to write to (e.g. 'center', 'points[0]'). */
  propPath?: string;
  /** Optional drag callback hook. */
  onDrag?: (coords: { x: number; y: number; dx: number; dy: number }) => void;
  /** Right-click context menu actions. */
  contextMenu?: Array<{
    label: string;
    action: string | ((gizmo: ScriptGizmoDef) => void);
  }>;
}

export interface MotionScriptGizmoArgs {
  props: Record<string, any>;
  time?: number;
  canvasWidth?: number;
  canvasHeight?: number;
}

/** Bare base class for all visual motion/canvas scripts. */
export class MotionScript {
  /** Called once when the script's host element is mounted into the DOM. */
  onMount?(args: MotionScriptMountArgs): void | Promise<void>;
  /** Called every frame during playback. */
  onUpdate?(args: MotionScriptUpdateArgs): void;
  /** Called when the playhead jumps (scrub/seek) — reset accumulated state here. */
  onSeek?(args: MotionScriptSeekArgs): void;
  /** Called when the script's host element is removed from the DOM. */
  onUnmount?(args: MotionScriptUnmountArgs): void;
  /** The clip's sound effects, as a list for the whole clip (preview and export). */
  sounds?(args: ScriptSoundsArgs): ScriptSound[];
  /**
   * Optional hook called during preview to generate interactive handles (gizmos).
   * Allows visual dragging of script parameters, graph nodes, or sub-objects.
   */
  getGizmos?(args: MotionScriptGizmoArgs): ScriptGizmoDef[];
  /** Optional hook called when any gizmo attached to this script is dragged. */
  onGizmoDrag?(args: { id: string; x: number; y: number; dx: number; dy: number; propPath?: string }): void;
}

/**
 * Base for scripts that draw into a 2D <canvas>. Automatically creates and sizes
 * `<canvas>` in `container`, handles resize in `onUpdate`, and removes on unmount.
 */
export class CanvasComponent extends MotionScript {
  container: HTMLElement | null;
  canvas: HTMLCanvasElement | null;
  ctx: CanvasRenderingContext2D | null;
  canvasWidth: number;
  canvasHeight: number;
  aspect: number;

  /** Converts center-origin coordinates (where 0,0 is canvas center) to canvas pixel coordinates (top-left 0,0). */
  toScreen(x: number, y: number): { x: number; y: number };
  /** Converts canvas pixel coordinates (top-left 0,0) to center-origin coordinates (where 0,0 is canvas center). */
  fromScreen(x: number, y: number): { x: number; y: number };
  /** Centers the 2D canvas context origin so (0, 0) is at the center of the canvas. Call restoreOrigin() or ctx.restore() when done. */
  centerOrigin(): void;
  /** Restores canvas transform previously saved by centerOrigin(). */
  restoreOrigin(): void;
}

/**
 * Base for Three.js visual scripts. Automatically handles DOM attachment,
 * camera projection matrix and WebGLRenderer resize, and disposal.
 */
export class ThreeComponent extends MotionScript {
  container: HTMLElement | null;
  scene: any;
  camera: any;
  renderer: any;
  canvasWidth: number;
  canvasHeight: number;
  aspect: number;
}

// ─── 3D Geometry & Mesh Rendering ────────────────────────────────────────────

/** Options accepted by `drawCube3D`, `drawPyramid3D`, `drawCylinder3D`, `drawSphere3D`. */
export interface Draw3DOptions {
  /** Center X in the canvas coordinate space (default: 0). */
  x?: number;
  /** Center Y in the canvas coordinate space (default: 0). */
  y?: number;
  /** Width of the shape (default: 100). */
  width?: number;
  /** Height of the shape (default: 100). */
  height?: number;
  /** Depth of the shape — ignored for sphere (default: width). */
  depth?: number;
  /** Rotation around the X axis in degrees. */
  rotationX?: number;
  /** Rotation around the Y axis in degrees. */
  rotationY?: number;
  /** Rotation around the Z axis in degrees. */
  rotationZ?: number;
  /** Non-uniform X scale multiplier (default: 1). */
  scaleX?: number;
  /** Non-uniform Y scale multiplier (default: 1). */
  scaleY?: number;
  /** Non-uniform Z scale multiplier (default: 1). */
  scaleZ?: number;
  /** Fill colour as a CSS colour string (default: '#4a9eff'). */
  color?: string;
  /** Stroke/edge colour (default: '#1a3a5c'). */
  strokeColor?: string;
  /** Stroke width in pixels (default: 1). */
  strokeWidth?: number;
  /**
   * Shading model:
   * - `'lit'`       — Lambert diffuse + ambient (default)
   * - `'flat'`      — flat colour, no lighting
   * - `'wireframe'` — edges only, no fill
   */
  shading?: 'lit' | 'flat' | 'wireframe';
  /** Number of radial segments for cylinder/sphere (default: 16). */
  segments?: number;
  /** Number of latitude rings for sphere (default: 10). */
  rings?: number;
  /** Perspective focal length in pixels (default: 500). */
  focalLength?: number;
  /** Normalised light direction vector `[x, y, z]` (default: `[0.5, -1, 0.8]`). */
  lightDir?: [number, number, number];
  /** Ambient light intensity in [0, 1] (default: 0.3). */
  ambient?: number;
  /** Diffuse light intensity in [0, 1] (default: 0.7). */
  diffuse?: number;
}

/** 3D primitive shape type identifiers. */
export type ShapeType3D = 'cube' | 'cylinder' | 'pyramid' | 'sphere';

export interface Camera3DConfig {
  type?: 'Camera';
  position?: { x?: number; y?: number; z?: number };
  target?: { x?: number; y?: number; z?: number };
  roll?: number;
  fov?: number;
  zoom?: number;
  enabled?: boolean;
}

export function createDefaultCamera(overrides?: Partial<Camera3DConfig>): Camera3DConfig;
export function getFocalLength(viewportHeight: number, fovDegrees?: number): number;
export function orbitCamera(target: { x: number; y: number; z: number }, distance: number, azimuthDeg: number, elevationDeg: number): { x: number; y: number; z: number };
export function mat4Identity(): number[];
export function mat4Multiply(a: number[], b: number[]): number[];
export function mat4LookAt(eye: { x?: number; y?: number; z?: number }, target: { x?: number; y?: number; z?: number }, rollRad?: number): number[];
export function mat4ToCSS(m: number[]): string;

export function createCubeMesh(w?: number, h?: number, d?: number): { vertices: [number, number, number][]; faces: number[][] };
export function createPyramidMesh(w?: number, h?: number, d?: number): { vertices: [number, number, number][]; faces: number[][] };
export function createCylinderMesh(radius?: number, height?: number, segments?: number): { vertices: [number, number, number][]; faces: number[][] };
export function createSphereMesh(radius?: number, rings?: number, segments?: number): { vertices: [number, number, number][]; faces: number[][] };
export function renderMesh3D(ctx: CanvasRenderingContext2D, mesh: { vertices: [number, number, number][]; faces: number[][] }, options?: Draw3DOptions): void;
export function drawCube3D(ctx: CanvasRenderingContext2D, options?: Draw3DOptions): void;
export function drawPyramid3D(ctx: CanvasRenderingContext2D, options?: Draw3DOptions): void;
export function drawCylinder3D(ctx: CanvasRenderingContext2D, options?: Draw3DOptions): void;
export function drawSphere3D(ctx: CanvasRenderingContext2D, options?: Draw3DOptions): void;

/** The letters of a text as the reader sees them (a Khmer cluster stays whole). */
export function splitLetters(content: string): string[];
/** The pieces a line may be broken between, for Japanese and Khmer too. */
export function splitPhrases(content: string): string[];

// ─── Function-style scripts: canvasScript / motionScript ─────────────────────

/** What a prop helper (`num`, `color`, …) returns. `T` is the value the script receives. */
export interface PropDef<T = unknown> {
  readonly __propType?: T;
  [key: string]: any;
}

/** `{ size: num(40), tint: color('#fff') }` → `{ size: number; tint: string }`. */
export type PropValues<P> = {
  [K in keyof P]: P[K] extends PropDef<infer T> ? T : P[K] extends number | boolean | string ? P[K] : any;
};

/** One sound effect returned by a script's `sounds()`. */
export interface ScriptSound {
  /** Seconds from the start of the clip (the same scale as a Cue). */
  at: number;
  /** An `asset('audio')` prop (or an audio clip's EntityRef). An empty slot is silent. */
  sound: AssetRef | EntityRef | null | undefined;
  /** 1 = the file's own level. Default 1. */
  volume?: number;
  /** Playback speed; the pitch stays the same. Default 1. */
  speed?: number;
  /** Seconds to skip at the start of the file. Default 0. */
  offset?: number;
  /** Seconds to play. Default: to the end of the file. */
  duration?: number;
  /** Name of the track whose fader applies, e.g. `'SFX'`. Default: the clip's own track. */
  track?: string;
}

/** What `sounds()` receives. It runs without a canvas and without `this` state. */
export interface ScriptSoundsArgs<P = Record<string, any>> {
  props: P;
  /** The clip's Cues: `cue('grass', 1)` is the flag's time, or 1 without the flag. */
  cue: CueReader;
  /** Timeline time where the clip starts, in seconds. */
  startTime: number;
  /** Clip length in seconds. */
  duration: number;
  /** Deterministic random float in [0, 1) for a seed. */
  random: (seed?: number | string) => number;
}

/** What `setup` / `draw` / `seek` receive in a `canvasScript`. */
export interface CanvasScriptFrame<P = Record<string, any>> extends MotionScriptUpdateArgs {
  ctx: CanvasRenderingContext2D;
  canvas: HTMLCanvasElement;
  /** Canvas width in pixels. */
  width: number;
  /** Canvas height in pixels. */
  height: number;
  /** Local clip time in seconds. */
  time: number;
  props: PropValues<P>;
  /** Deterministic random float in [0, 1) for a given seed. */
  random: (seed?: number | string) => number;
  /** Creates a seeded PRNG generator returning floats in [0, 1). */
  createRandom: (seed?: number | string) => () => number;
  /** Deterministic 1D Smooth Noise in [-1, 1]. */
  noise1D: (x: number, seed?: number | string) => number;
  /** Deterministic 2D Smooth Noise in [-1, 1]. */
  noise2D: (x: number, y: number, seed?: number | string) => number;
  /** After Effects-style natural wiggle fluctuation. */
  wiggle: (time: number, freq?: number, amp?: number, octaves?: number, seed?: number | string) => number;
  /** After Effects-style 2D natural wiggle fluctuation [x, y]. */
  wiggle2D: (time: number, freq?: number, amp?: number, octaves?: number, seed?: number | string) => [number, number];
  /** Draw a 3D Cube / Box. */
  drawCube3D: (options?: Draw3DOptions) => void;
  /** Draw a 3D Pyramid. */
  drawPyramid3D: (options?: Draw3DOptions) => void;
  /** Draw a 3D Cylinder. */
  drawCylinder3D: (options?: Draw3DOptions) => void;
  /** Draw a 3D Sphere. */
  drawSphere3D: (options?: Draw3DOptions) => void;
}

/** `this` inside canvasScript functions: the script instance; add your own state freely. */
export type CanvasScriptThis = CanvasComponent & Record<string, any>;

export interface CanvasScriptDefinition<P extends Record<string, any> = Record<string, any>> {
  /** Inspector fields: `{ speed: num(1), tint: color('#fff') }`. */
  props?: P;
  /** Once, after the canvas exists. */
  setup?(this: CanvasScriptThis, frame: CanvasScriptFrame<P>): void;
  /** Every frame. (0, 0) is the canvas center unless `origin: 'top-left'`. */
  draw(this: CanvasScriptThis, frame: CanvasScriptFrame<P>): void;
  /** When the playhead jumps (scrub/seek): reset accumulated state here. */
  seek?(this: CanvasScriptThis, frame: CanvasScriptFrame<P>): void;
  /** When the script is removed. */
  cleanup?(this: CanvasScriptThis, args: MotionScriptUnmountArgs): void;
  /**
   * The clip's sound effects, as a list for the whole clip. Heard in the preview
   * AND the export, on the mixer track you choose.
   * @example sounds({ props, cue }) { return [{ at: cue('pop', 1), sound: props.pop, track: 'SFX' }]; }
   */
  sounds?(args: ScriptSoundsArgs<PropValues<P>>): ScriptSound[];
  /** Where (0, 0) is. Default `'center'`. */
  origin?: 'center' | 'top-left';
  /** Clear the canvas before every draw. Default `true`. */
  clear?: boolean;
}

/**
 * A 2D canvas script as one object — no class, no canvas plumbing.
 *
 * @example
 * export default canvasScript({
 *   props: { size: num(40, { min: 10, max: 200 }), tint: color('#38bdf8') },
 *   draw({ ctx, time, props }) {
 *     ctx.fillStyle = props.tint;
 *     ctx.fillRect(-props.size / 2, Math.sin(time) * 50, props.size, props.size);
 *   },
 * });
 */
export function canvasScript<P extends Record<string, any> = {}>(def: CanvasScriptDefinition<P>): typeof CanvasComponent;

export interface MotionScriptDefinition<P extends Record<string, any> = Record<string, any>> {
  props?: P;
  /** Once: set up tweens. */
  start?(this: Record<string, any>, args: Omit<TransformStartArgs, 'props'> & { props: PropValues<P> }): void;
  /** Every frame. */
  update?(this: Record<string, any>, args: Omit<TransformUpdateArgs, 'props'> & { props: PropValues<P> }): void;
  /** The clip's sound effects, as a list for the whole clip. */
  sounds?(args: ScriptSoundsArgs<PropValues<P>>): ScriptSound[];
}

/** A transform (motion) script as one object. Needs `start` and/or `update`. */
export function motionScript<P extends Record<string, any> = {}>(def: MotionScriptDefinition<P>): typeof MotionScript;

// ─── Transform Motion Scripts (ScriptComponent / onStart / onUpdate) ──────────

export interface TransformPosition {
  x: number;
  y: number;
}

export interface TransformScale {
  x: number;
  y: number;
}

export interface TransformProxy {
  position: TransformPosition;
  scale: TransformScale;
  rotation: number;
  opacity: number;
}

export interface TransformStartArgs {
  transform: TransformProxy;
  tween: MotionTweenContext;
  props: Record<string, any>;
  time: number;
  frame: number;
  fps: number;
  duration: number;
  Math: typeof MathUtils;
  Tween: typeof Tween;
}

export interface TransformUpdateArgs {
  transform: TransformProxy;
  props: Record<string, any>;
  /** This clip's Cues: `cue.progress('grass', 0.35)`. */
  cue: CueReader;
  time: number;
  frame: number;
  fps: number;
  duration: number;
  Math: typeof MathUtils;
  lerp: (a: number, b: number, t: number) => number;
  clamp: (val: number, min: number, max: number) => number;
  interpolate: typeof interpolate;
  spring: typeof spring;
  tween: typeof Tween;
  Tween: typeof Tween;
}

// ─── Easing ──────────────────────────────────────────────────────────────────

export type EasingFunction = (t: number) => number;

export interface EasingMap {
  linear: EasingFunction;
  inQuad: EasingFunction;
  outQuad: EasingFunction;
  inOutQuad: EasingFunction;
  inCubic: EasingFunction;
  outCubic: EasingFunction;
  inOutCubic: EasingFunction;
  inSine: EasingFunction;
  outSine: EasingFunction;
  inOutSine: EasingFunction;
  inBack: (t: number, s?: number) => number;
  outBack: (t: number, s?: number) => number;
  inOutBack: (t: number, s?: number) => number;
  inBounce: EasingFunction;
  outBounce: EasingFunction;
  inOutBounce: EasingFunction;
  inElastic: EasingFunction;
  outElastic: EasingFunction;
  inOutElastic: EasingFunction;
  [key: string]: EasingFunction;
}

export const Easing: EasingMap;
export const Ease: EasingMap;
export type EasingName = keyof EasingMap;

export const LoopType: {
  restart: 'restart';
  yoyo: 'yoyo';
  incremental: 'incremental';
  Restart: 'restart';
  Yoyo: 'yoyo';
};

// ─── Math & Vector Helpers ───────────────────────────────────────────────────

export interface Vector2 {
  x: number;
  y: number;
}

export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

export const MathUtils: {
  /** Linear interpolation clamped to [0, 1]. */
  lerp(a: number, b: number, t: number): number;
  /** Clamps a value between min and max. */
  clamp(val: number, min: number, max: number): number;
  /** Clamps a value between 0 and 1. */
  clamp01(val: number): number;
  /** Remaps a number from an input range to an output range. */
  remap(val: number, inMin: number, inMax: number, outMin: number, outMax: number): number;
  /** Converts degrees to radians. */
  degToRad(deg: number): number;
  /** Converts radians to degrees. */
  radToDeg(rad: number): number;
  /** Creates a 2D vector object `{ x, y }`. */
  vec2(x: number, y: number): Vector2;
  /** Creates a 3D vector object `{ x, y, z }`. */
  vec3(x: number, y: number, z?: number): Vector3;
  /** Point on a cubic Bézier at `t` (0..1). Pure math, no SVG reflow. */
  bezierPointAt(p0: Vector2, p1: Vector2, p2: Vector2, p3: Vector2, t: number): Vector2;
  /** Tangent (velocity direction) of a cubic Bézier at `t`. */
  bezierTangentAt(p0: Vector2, p1: Vector2, p2: Vector2, p3: Vector2, t: number): Vector2;
  /** Creates a seeded PRNG generator returning floats in [0, 1). */
  createRandom(seed?: number | string): () => number;
  /** Deterministic random float in [0, 1) for a given seed. */
  random(seed?: number | string): number;
  /** Deterministic random float in [min, max] for a given seed. */
  randomRange(min: number, max: number, seed?: number | string): number;
  /** Deterministic 1D Smooth Noise in [-1, 1]. */
  noise1D(x: number, seed?: number | string): number;
  /** Deterministic 2D Smooth Noise in [-1, 1]. */
  noise2D(x: number, y: number, seed?: number | string): number;
};

export interface TweenWindowOptions {
  at?: number;
  duration?: number;
  ease?: EasingFunction | EasingName;
}

/** Stateless, deterministic helpers shared by Canvas, React, and motion scripts. */
export const Tween: {
  clamp: typeof MathUtils.clamp;
  clamp01: typeof MathUtils.clamp01;
  lerp: typeof MathUtils.lerp;
  remap: typeof MathUtils.remap;
  ease(t: number, ease?: EasingFunction | EasingName): number;
  progress(time: number, options?: TweenWindowOptions): number;
  between(from: number, to: number, time: number, options?: TweenWindowOptions): number;
  loop(time: number, duration?: number, mode?: 'restart' | 'yoyo' | 'pingpong'): number;
  pingPong(time: number, duration?: number): number;
  /** Delay in seconds for item `index`. */
  stagger(index: number, each?: number): number;
  /** Multi-target form: a sequence of per-item nodes, each delayed by `i * each`. */
  stagger<T>(items: T[], factory: (item: T, index: number, delay: number) => SequenceNode<any> | number, options?: StaggerOptions): SequenceNode<any[]>;
  /** After Effects-style organic jitter / wiggle function (scalar). */
  wiggle(time: number, freq?: number, amp?: number, octaves?: number, seed?: number | string): number;
  /** After Effects-style 2D vector wiggle ({ x, y }). */
  wiggle2D(time: number, freq?: number, amp?: number, octaves?: number, seed?: number | string): Vector2;
};

export const wiggle: typeof Tween.wiggle;
export const wiggle2D: typeof Tween.wiggle2D;

// ─── Seekable sequence API ───────────────────────────────────────────────────

/**
 * A pure animation node: `duration` seconds long, and `valueAt(time)` returns
 * the value at that moment with no retained state — safe to call at any time
 * (scrub / seek / export) and as often as you like.
 */
export interface SequenceNode<T = any> {
  readonly duration: number;
  valueAt(time: number): T;
  /** Alias for `valueAt`. */
  at(time: number): T;
  /** Evaluate at `time` and hand the value to `apply(value, time)`. */
  applyAt(time: number, apply?: (value: T, time: number) => void): T;
}

export interface TweenSpec<T = number> {
  from?: T;
  to?: T;
  duration?: number;
  delay?: number;
  ease?: EasingFunction | EasingName;
  /** Finite number of passes. */
  loop?: number;
  /** Alternate direction on each pass. */
  yoyo?: boolean;
  /** Override the eased interpolation entirely. */
  sample?: (time: number) => T;
}

export interface StaggerOptions {
  each?: number;
  start?: number;
}

/** A single value tween as a sequence node. */
export function tween<T = number>(spec?: TweenSpec<T>): SequenceNode<T>;
/** A node that holds for `duration` seconds (value `undefined`). */
export function wait(duration?: number): SequenceNode<undefined>;
/** A node that returns `value` for `duration` seconds. */
export function hold<T>(value: T, duration?: number): SequenceNode<T>;
/** Shift a node later by `delay` seconds. */
export function offset<T>(delay: number, child: SequenceNode<T>): SequenceNode<T>;
/** Run nodes one after another; returns each child's value as an array. */
export function chain(...nodes: Array<SequenceNode<any> | SequenceNode<any>[]>): SequenceNode<any[]>;
/** Run nodes in parallel; duration is the longest child. */
export function all(...nodes: Array<SequenceNode<any> | SequenceNode<any>[]>): SequenceNode<any[]>;
/** Stagger per-item nodes by `i * each` (parallel). */
export function stagger<T>(
  items: T[],
  factory: (item: T, index: number, delay: number) => SequenceNode<any> | number,
  options?: StaggerOptions
): SequenceNode<any[]>;
/** Evaluate a node at `time` and hand the value to `apply(value, time)`. */
export function applyAt<T>(node: SequenceNode<T>, time: number, apply?: (value: T, time: number) => void): T;

/**
 * Memoise a function by a chosen set of props — rebuild an expensive
 * parse/layout only when the structural props change, while tweens evaluate
 * every frame.
 */
export function memoizeByProps<P extends object, R>(
  fn: (props: P) => R,
  keys?: (keyof P & string)[]
): ((props: P) => R) & { invalidate(): void };

// ─── Shape helpers ───────────────────────────────────────────────────────────

/** Pure SVG path-string builders plus Canvas2D draw functions. */
export const shapes: {
  roundedRect(x: number, y: number, w: number, h: number, r?: number): string;
  pill(x: number, y: number, w: number, h: number): string;
  diamond(cx: number, cy: number, w: number, h: number): string;
  arrowPath(from: Vector2, to: Vector2, options?: { curved?: boolean; curvature?: number; arrowSize?: number }): string;
  drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r?: number): void;
  drawArrow(ctx: CanvasRenderingContext2D, from: Vector2, to: Vector2, options?: { arrowSize?: number }): void;
};

/**
 * d3-style enter / update / exit for a list of elements inside `layer`.
 * Keeps stable identities by `keyFn` and removes exited nodes.
 */
export function svgList(
  layer: Element,
  data: any[],
  keyFn?: (datum: any, index: number) => string | number,
  handlers?: {
    tag?: string;
    enter?: (node: Element, datum: any, index: number) => void;
    update?: (node: Element, datum: any, index: number) => void;
    exit?: (node: Element) => void;
  }
): Element[];

/** Merge human-edited entries onto an auto-generated list, keyed by `key`. */
export function mergeManualOverrides<T extends Record<string, any>>(
  autoList: T[],
  manualList: Array<Partial<T>>,
  key?: string,
  fields?: string[]
): T[];

// ─── Interpolate & Spring ────────────────────────────────────────────────────

export interface InterpolateOptions {
  extrapolateLeft?: 'extend' | 'clamp' | 'identity';
  extrapolateRight?: 'extend' | 'clamp' | 'identity';
  easing?: EasingFunction | EasingName;
}

/**
 * Remotion-style interpolation function.
 * Maps an input value from `inputRange` to `outputRange` with optional easing.
 */
export function interpolate(
  value: number,
  inputRange: number[],
  outputRange: number[],
  options?: InterpolateOptions
): number;

export interface SpringConfig {
  damping?: number;
  mass?: number;
  stiffness?: number;
  initialVelocity?: number;
  duration?: number;
  delay?: number;
  from?: number;
}

export interface SpringOptions {
  frame?: number;
  fps?: number;
  config?: SpringConfig;
}

/**
 * Remotion-style spring physics evaluator. Returns a value from 0 to 1 (or beyond if bouncing).
 */
export function spring(options?: SpringOptions): number;

// ─── MotionTweenContext ──────────────────────────────────────────────────────

export interface TweenOptions {
  duration?: number;
  delay?: number;
  ease?: EasingFunction | EasingName;
  loop?: 'yoyo' | 'restart' | string;
  yoyo?: boolean;
  loops?: number;
  loopType?: string;
  relative?: boolean;
  from?: number;
}

export interface PunchOptions {
  duration?: number;
  delay?: number;
  vibrato?: number;
}

export interface ShakeOptions {
  duration?: number;
  delay?: number;
  intensity?: number;
}

export interface SineOptions {
  frequency?: number;
  phase?: number;
}

export class MotionTweenContext {
  constructor(baseTransform?: Record<string, any>);
  /** Animate properties towards target values. */
  to(targetObj: any, props: Record<string, any>, options?: TweenOptions): this;
  /** Animate properties from initial values towards current values. */
  from(targetObj: any, props: Record<string, any>, options?: TweenOptions): this;
  /** Spring physics animation. */
  spring(targetObj: any, props: Record<string, any>, config?: SpringConfig): this;
  /** Elastic punch vibration animation. */
  punch(targetObj: any, props: Record<string, any>, options?: PunchOptions): this;
  /** Camera/object shake animation. */
  shake(targetObj: any, options?: ShakeOptions): this;
  /** Continuous sine wave oscillation. */
  sine(targetObj: any, props: Record<string, any>, options?: SineOptions): this;
  evaluate(localTime: number, baseTransform: Record<string, any>): Record<string, any>;
}

// ─── Reference Types ─────────────────────────────────────────────────────────

export interface EntityRefTransform {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  speed: number;
}

export interface AudioPlayOptions {
  /** Volume level from 0.0 to 1.0 (default 1.0). */
  volume?: number;
  /** Playback speed / pitch multiplier (default 1.0). */
  speed?: number;
  /** Alias for speed. */
  playbackRate?: number;
  /** Loop playback (applicable to play(), default false). */
  loop?: boolean;
  /** Playback start position in seconds (default 0). */
  offset?: number;
}

export interface AudioSettings {
  volume: number;
  speed: number;
  muted: boolean;
  loop: boolean;
  mediaOffset: number;
  mediaDuration: number;
  effectiveSpeed: number;
}

/**
 * A reference to another clip/entity on the BlahBlah timeline.
 * Obtained when a script prop is declared with `type: 'entity'`.
 */
export interface EntityRef {
  /** The entity's unique ID string. */
  readonly id: string | null;
  /** The entity's display name on the timeline. */
  readonly name: string | null;
  /** Seconds at which the clip starts on the timeline. */
  readonly startTime: number;
  /** Duration of the clip in seconds. */
  readonly duration: number;
  /** Seconds at which the clip ends on the timeline (`startTime + duration`). */
  readonly endTime: number;
  /** Parent entity ID, or null. */
  readonly parentId: string | null;
  /** Track ID containing this entity, or null. */
  readonly trackId: string | null;
  /** Audio media source URL if entity has an AudioSource. */
  readonly audioSrc: string | null;
  /** Audio media duration in seconds if entity has an AudioSource. */
  readonly audioDuration: number | null;
  /** Returns true when the referenced entity exists in the current project. */
  exists(): boolean;
  /**
   * Returns the entity's raw local Transform values.
   * @returns {EntityRefTransform | null}
   */
  getTransform(): EntityRefTransform | null;
  /**
   * Returns the first component of the given type attached to the entity, or null.
   * Common types: 'VideoRenderer', 'AudioSource', 'TextRenderer', 'ShapeRenderer'
   */
  getComponent(type: string): Record<string, any> | null;
  /**
   * Checks whether the audio clip is actively playing at the given timeline time.
   * Returns false if muted, before startTime, or after endTime.
   */
  isPlayingAt(timelineTime: number): boolean;
  /**
   * Returns the media playback time in seconds within the audio asset.
   * @param time The time value (timeline time by default, or local clip time if isLocalTime is true).
   * @param isLocalTime Set to true if `time` is relative to this entity's startTime. Default is false (timelineTime).
   */
  getAudioTime(time: number, isLocalTime?: boolean): number;
  /**
   * Returns normalized playback progress (0.0 to 1.0) within the audio clip.
   * @param time The time value (timeline time by default, or local clip time if isLocalTime is true).
   * @param isLocalTime Set to true if `time` is relative to this entity's startTime. Default is false (timelineTime).
   */
  getAudioProgress(time: number, isLocalTime?: boolean): number;
  /**
   * Returns audio source and transform playback settings (volume, speed, loop, etc.).
   */
  getAudioSettings(): AudioSettings;
  /** Dedicated audio element is actively playing. */
  readonly isPlaying: boolean;
  /** Plays the audio. Reuses or restarts the dedicated audio instance. */
  play(options?: AudioPlayOptions): HTMLAudioElement | null;
  /** Fires a one-shot audio playback. Best for sound effects and overlapping plays. */
  playOneShot(options?: AudioPlayOptions): HTMLAudioElement | null;
  /** Pauses the dedicated audio instance. */
  pause(): void;
  /** Stops and rewinds the dedicated audio instance. */
  stop(): void;
}

/**
 * A reference to a media asset (video, audio, or image) in the BlahBlah project.
 * Obtained when a script prop is declared with `type: 'asset'`.
 */
export interface AssetRef {
  /** The asset's unique ID string. */
  readonly id: string | null;
  /** The filename / display name of the asset. */
  readonly name: string | null;
  /** URL or path to the actual media file. */
  readonly src: string | null;
  /** Media type: 'video', 'audio', or 'image'. */
  readonly type: 'video' | 'audio' | 'image' | null;
  /** Duration in seconds (video/audio), or null for images. */
  readonly duration: number | null;
  /** Returns true when the asset exists in the current project. */
  exists(): boolean;
  /** Decoded `<img>` for raw `ctx.drawImage`. Prefer `draw.image(asset)`, which needs no waiting. */
  loadImage(): Promise<HTMLImageElement | null>;
  /** Dedicated audio element is actively playing. */
  readonly isPlaying: boolean;
  /** Plays the audio asset. Reuses or restarts the dedicated audio instance. */
  play(options?: AudioPlayOptions): HTMLAudioElement | null;
  /** Fires a standalone one-shot audio playback. Automatically cleans itself up upon completion. */
  playOneShot(options?: AudioPlayOptions): HTMLAudioElement | null;
  /** Pauses the dedicated audio instance. */
  pause(): void;
  /** Stops and rewinds the dedicated audio instance. */
  stop(): void;
}

// ─── SubtitleTrack ────────────────────────────────────────────────────────────

/** A single word with sub-phrase timing (from Whisper-style transcription). */
export interface SubtitleWord {
  word: string;
  start: number;
  end: number;
}

/**
 * A single timed phrase in a SubtitleTrack component.
 *
 * Per-phrase `mode` controls whether this phrase starts a new sentence (`'set'`)
 * or accumulates onto the previous phrase(s) (`'add'`).
 *
 * In `timingMode: 'duration'` the `duration` field is the source of truth and
 * `startTime`/`endTime` are derived automatically by `recalculateSequentialPhrases`.
 */
export interface SubtitlePhrase {
  /** Unique stable ID (crypto.randomUUID format). */
  id: string;
  /** Phrase start time in seconds, entity-local. */
  startTime: number;
  /** Phrase end time in seconds, entity-local. */
  endTime: number;
  /** The displayed text for this phrase. */
  text: string;
  /**
   * Per-phrase display mode.
   * - `'set'` (default): replace — this phrase begins a new sentence group.
   * - `'add'`: accumulate — this phrase is appended to the previous sentence group.
   */
  mode: 'set' | 'add';
  /**
   * Duration in seconds. Present only when `timingMode === 'duration'`.
   * `startTime`/`endTime` are derived from this by the engine.
   */
  duration?: number;
  /** Word-level timing array. Only present when available (e.g. from Whisper). */
  words?: SubtitleWord[];
  /** Styling hint: indicates this phrase should be visually differentiated. */
  emphasis?: boolean;
  /** Reserved for future multi-language support. Not surfaced in UI yet. */
  language?: string;
}

/**
 * The SubtitleTrack component data object.
 *
 * `timingMode` controls how phrase timing is authored:
 * - `'duration'` (default): each phrase has a `duration`; times are chained sequentially.
 * - `'range'`: each phrase has explicit `startTime` / `endTime` (manual).
 *
 * `displayMode` is the **track-level** fallback default when individual phrases have no
 * per-phrase `mode` override:
 * - `'set'` (default): each phrase replaces the previous one.
 * - `'add'`: all phrases accumulate into an ever-growing sentence.
 *
 * Per-phrase `mode` on each `SubtitlePhrase` takes precedence over `displayMode`.
 */
export interface SubtitleTrackComponent {
  type: 'SubtitleTrack';
  phrases: SubtitlePhrase[];
  /**
   * How phrase timing is authored in the Inspector.
   * @default 'duration'
   */
  timingMode: 'duration' | 'range';
  /**
   * Track-level default display mode (fallback when phrase has no per-phrase override).
   * @default 'set'
   */
  displayMode: 'set' | 'add';
}

/**
 * Result of `getPhraseContextAt(component, t)` — the full display context at a given time.
 *
 * `text` is the "smart" display text and is what most scripts should render:
 * - During an active phrase with `mode === 'set'`: only that phrase's text.
 * - During an active phrase with `mode === 'add'`: accumulated sentence up to and including
 *   that phrase (`sentenceText`).
 * - In a gap after an `'add'` phrase: holds the last sentence text.
 * - In all other gaps: empty string.
 *
 * The raw sentence / accumulated arrays are provided for advanced rendering
 * (e.g. animating each word, highlighting the current phrase, karaoke-style display).
 */
export interface SubtitlePhraseContext {
  /**
   * The recommended display string. Use this for simple subtitle rendering.
   * Respects per-phrase and track-level `mode` automatically.
   */
  text: string;
  /**
   * All phrases from the nearest `'set'` boundary up to the current phrase
   * (the "current sentence group").
   */
  sentencePhrases: SubtitlePhrase[];
  /**
   * The concatenated text of `sentencePhrases` (joined with spaces, empty phrases filtered).
   */
  sentenceText: string;
  /**
   * All phrases from the beginning of the track up to and including the current phrase.
   */
  accumulatedPhrases: SubtitlePhrase[];
  /**
   * The concatenated text of all phrases seen so far (`accumulatedPhrases`).
   */
  accumulatedText: string;
  /**
   * Effective display mode of the active phrase.
   * `'set'` means this phrase starts fresh; `'add'` means it accumulates.
   */
  mode: 'set' | 'add';
  /** Zero-based index of the active phrase in the track's phrase array. Null during a gap. */
  index: number | null;
  /** The currently active phrase object. Null during a gap. */
  phrase: SubtitlePhrase | null;
  /** The phrase immediately before the active one (or before the gap). Null if none. */
  prev: SubtitlePhrase | null;
  /** The phrase immediately after the active one (or after the gap). Null if none. */
  next: SubtitlePhrase | null;
}

/**
 * Resolves subtitle display context for an entity's SubtitleTrack component at a given local time.
 * Provided on `EntityRef` when the entity has a SubtitleTrack.
 *
 * @example
 * ```js
 * // In a canvas script:
 * const sub = props.subtitleSource;   // EntityRef (entity prop)
 * const ctx = sub.getPhraseAt(localTime);
 * if (ctx) {
 *   drawText(ctx.text);               // smart display text
 * }
 * ```
 */
export interface SubtitleEntityRef extends EntityRef {
  /**
   * Returns the subtitle context at the given entity-local time,
   * or `null` if the entity has no SubtitleTrack or no phrases.
   */
  getPhraseAt(localTime: number): SubtitlePhraseContext | null;
}

