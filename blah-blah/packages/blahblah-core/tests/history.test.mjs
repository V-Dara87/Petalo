import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initProject, updateProject } from '../src/project.js';
import { listProjectHistory, readProjectSnapshot, recordProjectHistory, HISTORY_DIR } from '../src/history.js';

async function tempProject() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-history-'));
  await initProject({ dir, name: 'History' });
  return dir;
}

test('every updateProject keeps the replaced project.json and logs the edit', async () => {
  const dir = await tempProject();
  const before = await fs.readFile(path.join(dir, 'project.json'), 'utf8');
  await updateProject(dir, (p) => { p.name = 'Renamed'; }, { label: 'rename project' });

  const list = await listProjectHistory(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].label, 'rename-project');
  assert.equal(await readProjectSnapshot(dir, list[0].file), before);

  const log = (await fs.readFile(path.join(dir, HISTORY_DIR, 'log.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(JSON.parse(log[0]).label, 'rename project');
});

test('history can be turned off for an edit', async () => {
  const dir = await tempProject();
  await updateProject(dir, (p) => { p.name = 'X'; }, { history: false });
  assert.equal((await listProjectHistory(dir)).length, 0);
});

test('only the newest snapshots are kept', async () => {
  const dir = await tempProject();
  for (let i = 0; i < 5; i++) {
    await recordProjectHistory(dir, `{"v":${i}}`, { label: `e${i}`, keep: 3, now: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
  }
  const list = await listProjectHistory(dir);
  assert.deepEqual(list.map((h) => h.label), ['e4', 'e3', 'e2']);
  assert.equal(await readProjectSnapshot(dir, list[0].file), '{"v":4}');
});

test('snapshot names are validated', async () => {
  const dir = await tempProject();
  await assert.rejects(readProjectSnapshot(dir, '../project.json'), /Not a history snapshot/);
});
