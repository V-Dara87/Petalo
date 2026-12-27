import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTimelineScene, CLIP_ZONES, cueFlags } from './timelineScene.js';
import { buildDragPreviewOverrides, dragPreviewUpdates } from './dragPreview.js';

const clip = {
  id: 'c', name: 'c', trackId: 't', startTime: 2, duration: 10, active: true,
  components: [{ type: 'ScriptComponent', scriptId: 's' }],
  cues: [{ id: 'g', name: 'grass', time: 4 }, { id: 'm', name: 'mist', time: 4.2 }, { id: 'z', name: 'gone', time: 12 }],
};
const sceneOf = (locked = false) => buildTimelineScene({
  tracks: [{ id: 't', name: 'T', visible: true, locked }], clips: [clip], pixelsPerSecond: 50,
});

test('flags sit at their moment and do not overlap; cues past the end are hidden', () => {
  const flags = cueFlags(sceneOf().byId.get('c'));
  assert.deepEqual(flags.map((f) => f.cue.id), ['g', 'm']);
  assert.equal(flags[0].x, (2 + 4) * 50);
  assert.ok(flags[0].x + flags[0].width <= flags[1].x);
});

test('pressing a flag hits the cue; the rest of the card is still the body', () => {
  const scene = sceneOf();
  const item = scene.byId.get('c');
  const bottom = item.y + item.height - 3;
  const hit = scene.hitTest(311 + 4, bottom);
  assert.equal(hit.zone, CLIP_ZONES.CUE);
  assert.equal(hit.cueId, 'm');
  assert.equal(scene.hitTest(302, bottom).cueId, 'g');
  assert.equal(scene.hitTest(302, item.y + item.height / 2 - 4).zone, CLIP_ZONES.BODY);
  assert.equal(scene.hitTest(200, bottom).zone, CLIP_ZONES.BODY);
  assert.equal(sceneOf(true).hitTest(302, bottom).zone, CLIP_ZONES.BODY, 'locked');
});

test('a cue drag previews on the card and commits only the cues', () => {
  const scene = sceneOf();
  const cues = [{ id: 'g', name: 'grass', time: 6 }];
  const preview = new Map([['c', { cues }]]);
  const geometry = buildDragPreviewOverrides(scene, preview).get('c');
  assert.equal(cueFlags({ ...scene.byId.get('c'), ...geometry })[0].x, (2 + 6) * 50);
  assert.deepEqual(dragPreviewUpdates(preview, [clip]), [{ id: 'c', updates: { cues } }]);
  assert.deepEqual(dragPreviewUpdates(new Map([['c', { cues: clip.cues }]]), [clip]), []);
});
