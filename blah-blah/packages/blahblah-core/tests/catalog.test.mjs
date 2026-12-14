import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initProject, updateProject, initLibrary, promoteScript, importLibraryScript, readCatalog, sampleTimeForScript } from '../src/index.js';

const TITLE = `import { CanvasComponent } from '@blahblah/sdk';
export default class TitleCard extends CanvasComponent {
  static props = { title: 'Hello', color: '#ffcc00', size: { type: 'number', default: 96 } };
  draw() {}
}
`;

async function setup() {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-cat-proj-'));
  const libraryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-cat-lib-'));
  await initProject({ dir: projectDir, name: 'Cat' });
  await initLibrary({ dir: libraryDir, useGit: false });
  await fs.writeFile(path.join(projectDir, 'scripts', 'TitleCard.jsx'), TITLE);
  await fs.writeFile(path.join(projectDir, 'sample.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await updateProject(projectDir, (p) => {
    p.entities.push({ id: 'e1', name: 'Title', trackId: 'track-1', startTime: 4, duration: 2, components: [{ type: 'ScriptComponent', scriptName: 'TitleCard', props: { title: 'Part 1' } }] });
  });
  return { projectDir, libraryDir };
}

test('sampleTimeForScript is the middle of the first clip using it', async () => {
  assert.equal(sampleTimeForScript({ entities: [{ startTime: 4, duration: 2, components: [{ type: 'ScriptComponent', scriptName: 'X' }] }] }, 'X'), 5);
  assert.equal(sampleTimeForScript({ entities: [] }, 'X'), null);
});

test('promote, catalog, import', async () => {
  const { projectDir, libraryDir } = await setup();
  const res = await promoteScript(projectDir, 'TitleCard', { libraryDir, description: 'Big section title', image: 'sample.png' });
  assert.equal(res.meta.sample, 'TitleCard.png');
  assert.deepEqual(res.meta.props.map((p) => p.name), ['title', 'color', 'size']);
  assert.deepEqual(res.meta.example, { title: 'Part 1' });
  await assert.rejects(promoteScript(projectDir, 'TitleCard', { libraryDir, image: 'sample.png' }), /already has/);

  const md = await fs.readFile(path.join(libraryDir, 'CATALOG.md'), 'utf8');
  assert.match(md, /## TitleCard\n\nBig section title/);
  assert.match(md, /!\[TitleCard\]\(scripts\/TitleCard\.png\)/);

  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-cat-other-'));
  await initProject({ dir: other, name: 'Other' });
  const imp = await importLibraryScript(other, 'TitleCard', { libraryDir });
  assert.equal(imp.copied, true);
  assert.equal(await fs.readFile(path.join(other, 'scripts', 'TitleCard.jsx'), 'utf8'), TITLE);
  assert.equal((await importLibraryScript(other, 'TitleCard', { libraryDir })).copied, false);
  await fs.writeFile(path.join(other, 'scripts', 'TitleCard.jsx'), 'changed');
  await assert.rejects(importLibraryScript(other, 'TitleCard', { libraryDir }), /different/);

  const cat = await readCatalog({ libraryDir, projectDir: other });
  assert.deepEqual(cat.library.map((s) => s.name), ['TitleCard']);
  assert.deepEqual(cat.project.map((s) => s.name), ['TitleCard']);
});

test('promote without the app reports that no sample was taken', async () => {
  const { projectDir, libraryDir } = await setup();
  const res = await promoteScript(projectDir, 'TitleCard', { libraryDir, frameTimeoutMs: 200 });
  assert.equal(res.meta.sample, null);
  assert.match(res.sampleNote, /did not answer/);
});
