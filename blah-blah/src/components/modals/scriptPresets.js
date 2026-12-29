/**
 * Script presets: ready-made code the author inserts from the Script Editor's
 * right-click menu (Presets). This file is the ONE place to add, edit or
 * remove a preset; the menu builds itself from SCRIPT_PRESET_GROUPS.
 *
 * Each preset is { id, label, hint, kind, code }:
 *   - kind 'template': a whole script. In an empty editor it replaces the
 *     text; otherwise it is inserted at the caret.
 *   - kind 'snippet':  a block inserted at the caret (or over the selection).
 *   - `$0` in `code` marks where the caret lands after the insert.
 *
 * Presets follow the script API reference (ScriptDocsModal): prop helpers
 * (num, color, ...) and Presets are global, so no import line is needed for
 * them. Insertion is a pure function (presetInsertion) so it can be tested
 * without the editor.
 */

const TEMPLATES = [
  {
    id: 'tpl-canvas-easy',
    label: 'Canvas script (easy)',
    hint: 'canvasScript',
    kind: 'template',
    code: `import { canvasScript } from '@blahblah/sdk';

export default canvasScript({
  props: {
    size: num(40, { min: 10, max: 200 }),
    tint: color('#38bdf8'),
  },

  // Runs every frame. (0, 0) is the center of the canvas.
  draw({ ctx, width, height, time, props }) {
    ctx.fillStyle = props.tint;
    ctx.fillRect(-props.size / 2, Math.sin(time * 3) * 50, props.size, props.size);$0
  },
});
`,
  },
  {
    id: 'tpl-motion-easy',
    label: 'Motion script (easy)',
    hint: 'motionScript',
    kind: 'template',
    code: `import { motionScript } from '@blahblah/sdk';

export default motionScript({
  props: { speed: num(2), reach: num(120) },
  update({ transform, props, time }) {
    transform.position.x = Math.sin(time * props.speed) * props.reach;$0
  },
});
`,
  },
  {
    id: 'tpl-canvas-class',
    label: 'Canvas script (class)',
    hint: 'CanvasComponent',
    kind: 'template',
    code: `import { CanvasComponent } from '@blahblah/sdk';

export default class MyCanvasThing extends CanvasComponent {
  static props = {
    speed: num(1, { min: 0, max: 10 }),
    tint: color('#38bdf8'),
  };

  onUpdate({ time, props }) {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.canvasWidth, this.canvasHeight);

    this.centerOrigin(); // (0, 0) is the canvas center
    ctx.fillStyle = props.tint;
    ctx.beginPath();
    ctx.arc(Math.sin(time * props.speed) * 100, 0, 40, 0, Math.PI * 2);
    ctx.fill();$0
    this.restoreOrigin();
  }
}
`,
  },
  {
    id: 'tpl-motion-class',
    label: 'Motion script (class)',
    hint: 'onStart / onUpdate',
    kind: 'template',
    code: `export default class MyMotion {
  static props = { amplitude: num(20) };

  onStart({ transform, tween }) {
    // Runs once: set up tweens here.
    tween.to(transform.position, { y: -50 }, { duration: 1, ease: 'outBounce' });
  }

  onUpdate({ transform, props, time }) {
    transform.position.x = Math.sin(time * 3) * props.amplitude;$0
  }
}
`,
  },
  {
    id: 'tpl-react',
    label: 'React clip',
    hint: 'JSX component',
    kind: 'template',
    code: `export default function MyClip() {
  return (
    <div style={{ color: '#38bdf8', fontSize: '32px', fontWeight: 'bold' }}>
      Hello BlahBlah$0
    </div>
  );
}
`,
  },
  {
    id: 'tpl-three',
    label: 'Three.js scene',
    hint: 'ThreeComponent',
    kind: 'template',
    code: `import { ThreeComponent } from '@blahblah/sdk';
import * as THREE from 'three';

export default class SpinningCube extends ThreeComponent {
  static props = {
    boxColor: color('#f43f5e'),
    spinSpeed: num(1.0, { min: 0, max: 10 }),
  };

  onMount({ container, canvasWidth, canvasHeight, aspect }) {
    super.onMount({ container, canvasWidth, canvasHeight, aspect });

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, aspect, 0.1, 1000);
    this.camera.position.z = 5;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setSize(canvasWidth, canvasHeight);
    container.appendChild(this.renderer.domElement);

    const light = new THREE.DirectionalLight(0xffffff, 1.5);
    light.position.set(2, 4, 5);
    this.scene.add(light);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.4));

    this.mat = new THREE.MeshStandardMaterial({ color: '#f43f5e', roughness: 0.3 });
    this.cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), this.mat);
    this.scene.add(this.cube);
  }

  onUpdate({ time, props }) {
    super.onUpdate({ props });
    if (!this.renderer || !this.scene || !this.camera) return;

    this.mat.color.set(props.boxColor);
    this.cube.rotation.x = time * props.spinSpeed * 0.8;
    this.cube.rotation.y = time * props.spinSpeed;$0

    this.renderer.render(this.scene, this.camera);
  }

  onUnmount({ container }) {
    super.onUnmount({ container });
    this.cube?.geometry?.dispose();
    this.mat?.dispose();
  }
}
`,
  },
];

const PROPS = [
  {
    id: 'props-common',
    label: 'Props: common fields',
    hint: 'num, color, bool...',
    kind: 'snippet',
    code: `static props = {
  speed: num(2.5, { min: 0, max: 10, step: 0.1, unit: '/s' }),
  tint: color('#38bdf8'),
  enabled: bool(true),
  mode: select('a', ['a', 'b', 'c']),
  label: text('hello'),$0
};`,
  },
  {
    id: 'props-presets',
    label: 'Props: built-in packs',
    hint: 'Presets.timing...',
    kind: 'snippet',
    code: `static props = {
  ...Presets.timing,      // fitToDuration, startDelay, animDuration, ease...
  ...Presets.typography,  // fontFamily, fontSize, fontWeight
  ...Presets.colors,      // nodeFill, textColor, edgeColor...$0
};`,
  },
  {
    id: 'props-group',
    label: 'Props: group + row',
    hint: 'Inspector layout',
    kind: 'snippet',
    code: `static props = {
  animated: bool(true, { label: 'Motion', box: 'Motion', controls: 'Motion' }),

  ...group('Body', { box: 'Motion' }, {
    speed: num(1, { showIf: 'animated' }),
    ...row({ amplitude: num(20), frequency: num(2) }),$0
  }),
};`,
  },
  {
    id: 'props-struct-list',
    label: 'Props: list with handles',
    hint: 'struct[] + gizmo',
    kind: 'snippet',
    code: `static props = {
  items: {
    type: 'struct[]',
    label: 'Items',
    gizmo: true,
    default: [{ label: 'A', x: -100, y: 0 }, { label: 'B', x: 100, y: 0 }],
    fields: {
      label: text(''),
      x: num(0, { min: -1920, max: 1920 }),
      y: num(0, { min: -1080, max: 1080 }),$0
    },
  },
};`,
  },
  {
    id: 'props-refs',
    label: 'Props: entity / asset slots',
    hint: 'drag-and-drop refs',
    kind: 'snippet',
    code: `static props = {
  audioTrack: entity({ targetComponent: 'AudioSource', label: 'Audio Track' }),
  subtitles: entity({ targetComponent: 'SubtitleTrack', label: 'Subtitles' }),
  picture: asset('image', { label: 'Image' }),$0
};`,
  },
];

const HOOKS = [
  {
    id: 'tween-enter',
    label: 'Tween: enter + pulse',
    hint: 'tween.between',
    kind: 'snippet',
    code: `const enter = tween.between(-80, 0, time, { at: 0.2, duration: 0.45, ease: 'outBack' });
const pulse = tween.between(1, 1.12, tween.loop(time - 1, 0.5, 'pingpong'));$0`,
  },
  {
    id: 'tween-chain',
    label: 'Tween: chained sequence',
    hint: 'chain / wait',
    kind: 'snippet',
    code: `import { tween, wait, chain } from '@blahblah/sdk';

const shot = chain(
  tween({ from: 0, to: 120, duration: 0.6, ease: 'outCubic' }),
  wait(0.2),
  tween({ from: 0, to: 1, duration: 0.4 }),
);
// In onUpdate / draw:  const [x, , opacity] = shot.valueAt(time);$0`,
  },
  {
    id: 'canvas-image',
    label: 'Canvas: draw an image prop',
    hint: 'draw.image',
    kind: 'snippet',
    code: `// props: { picture: asset('image') } - the app loads it
draw.image(props.picture, { x: 0, y: 0, width: 500, pixelated: false });$0`,
  },
  {
    id: 'canvas-footage-shader',
    label: 'Canvas: effect on the footage below',
    hint: 'draw.shader',
    kind: 'snippet',
    code: `draw.shader(\`vec4 effect(vec2 uv) {
  uv.x += sin(uv.y * 40.0 + time * 6.0) * amount;
  return pixel(uv);
}\`, { uniforms: { amount: 0.02 } });$0`,
  },
  {
    id: 'cue-progress',
    label: 'Cue: start at a flag on the timeline',
    hint: 'cue.progress',
    kind: 'snippet',
    code: `// 0 to 1 over 0.4 s from the "appear" flag (1 s in until the clip has that flag)
const appear = cue.progress('appear', 0.4, 1);$0`,
  },
  {
    id: 'script-sounds',
    label: 'Sounds: place sound effects',
    hint: 'sounds()',
    kind: 'snippet',
    code: `sounds({ props, cue }) {
  // Heard in the preview and the export. Needs: pop: asset('audio') in props
  return [{ at: cue('appear', 1), sound: props.pop, volume: 0.6, track: 'SFX' }];
},$0`,
  },
  {
    id: 'audio-react',
    label: 'Canvas: react to sound',
    hint: 'audio.level / beat',
    kind: 'snippet',
    code: `const loud = audio.level('Voiceover'); // 0 to 1
const flash = audio.beat('Music', 0.25); // 1 on each beat$0`,
  },
  {
    id: 'canvas-origin',
    label: 'Canvas: centered drawing',
    hint: 'centerOrigin',
    kind: 'snippet',
    code: `this.centerOrigin(); // (0, 0) is the canvas center
$0
this.restoreOrigin();`,
  },
  {
    id: 'canvas-seek',
    label: 'Hook: onSeek',
    hint: 'playhead jumped',
    kind: 'snippet',
    code: `onSeek({ time, frame, props }) {
  // The playhead jumped: reset anything built up over time.
  $0
}`,
  },
  {
    id: 'hook-gizmos',
    label: 'Hook: getGizmos',
    hint: 'preview handle',
    kind: 'snippet',
    code: `getGizmos({ props, time, canvasWidth, canvasHeight }) {
  return [{
    id: 'point',
    label: 'Point',
    x: props.x ?? 0,
    y: props.y ?? 0,
    axes: 'xy',
    space: 'local', // (0, 0) is the canvas center
    color: '#38bdf8',
  }];$0
}`,
  },
  {
    id: 'ref-use',
    label: 'Use audio / subtitle refs',
    hint: 'EntityRef',
    kind: 'snippet',
    code: `const level = props.audioTrack?.exists() ? props.audioTrack.getAudioProgress(time) : 0;
const phrase = props.subtitles?.getPhraseAt(time);
if (phrase?.text) {
  $0
}`,
  },
];

export const SCRIPT_PRESET_GROUPS = [
  { title: 'Script templates', items: TEMPLATES },
  { title: 'Props', items: PROPS },
  { title: 'Animation & hooks', items: HOOKS },
];

/**
 * Where and what to insert for `preset`.
 *   doc:      the whole current text
 *   from, to: the selection (equal for a plain caret)
 * Returns { from, to, insert, cursor }: replace doc[from, to) with `insert`
 * and put the caret at `cursor`. Continuation lines take the indent of the
 * line the preset lands on, so a snippet pasted inside a class lines up.
 */
export function presetInsertion({ doc, from, to }, preset) {
  const replaceAll = preset.kind === 'template' && doc.trim() === '';
  const start = replaceAll ? 0 : from;
  const end = replaceAll ? doc.length : to;
  const lineStart = start === 0 ? 0 : doc.lastIndexOf('\n', start - 1) + 1;
  const indent = replaceAll ? '' : /^[ \t]*/.exec(doc.slice(lineStart, start))[0];

  const text = preset.code
    .replace(/\n$/, '')
    .split('\n')
    .map((line, i) => (i === 0 || line === '' ? line : indent + line))
    .join('\n');
  const marker = text.indexOf('$0');
  const insert = marker >= 0 ? text.replace('$0', '') : text;
  return { from: start, to: end, insert, cursor: start + (marker >= 0 ? marker : insert.length) };
}