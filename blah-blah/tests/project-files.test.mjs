/**
 * The real save / load code (services/projectFileSystem.js) against an
 * in-memory project folder: what is on "disk" after the things people do.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Vite features the module graph uses: `?raw` imports, CSS, no extensions.
registerHooks({
  resolve(specifier, context, next) {
    if (/\.css$/.test(specifier)) return { url: 'data:text/javascript,', shortCircuit: true };
    if (specifier.startsWith('.') && !specifier.includes('?')) {
      const url = new URL(specifier, context.parentURL);
      if (!existsSync(fileURLToPath(url))) {
        for (const ext of ['.js', '.jsx']) {
          if (existsSync(fileURLToPath(url) + ext)) return next(specifier + ext, context);
        }
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith('?raw')) return next(url, context);
    const text = readFileSync(fileURLToPath(url.slice(0, -4)), 'utf8');
    return { format: 'module', source: `export default ${JSON.stringify(text)};`, shortCircuit: true };
  },
});
globalThis.Image = class { set src(_) { queueMicrotask(() => this.onload?.()); } };
globalThis.document = {
  createElement: () => ({
    removeAttribute() {},
    set src(_) { this.duration = 3; queueMicrotask(() => this.onloadedmetadata?.()); },
  }),
};
// The duration probe's timeout must not keep the test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (...args) => {
  const timer = realSetTimeout(...args);
  timer.unref?.();
  return timer;
};
URL.createObjectURL = (file) => `blob:${file.name}`;

const fsService = await import('../src/services/projectFileSystem.js');
const {
  loadProjectFromDirectory, saveProjectToDirectory, saveMediaFileToFolder, moveMediaFileOnDisk,
  deleteScriptFileFromFolder, writePrefabFile, renameFolderInProject,
} = fsService;

const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });

/** Directory handle over a plain nested Map. Names ignore case, like Windows. */
function directory(name = 'project', entries = new Map(), log = []) {
  const keyOf = (n) => [...entries.keys()].find((k) => k.toLowerCase() === n.toLowerCase()) ?? n;
  const fileHandle = (n) => ({
    kind: 'file',
    name: n,
    async getFile() { return new File([entries.get(n)], n); },
    async createWritable() {
      const parts = [];
      return {
        write: async (data) => { parts.push(data); },
        close: async () => {
          if (entries.get(n)?.locked) throw new Error(`${n} is locked`);
          log.push(n);
          entries.set(n, new Blob(parts));
        },
      };
    },
  });
  const handle = {
    kind: 'directory',
    name,
    entries,
    log,
    queryPermission: async () => 'granted',
    async getFileHandle(n, { create = false } = {}) {
      const key = keyOf(n);
      if (entries.get(key) instanceof Map) throw new Error('is a directory');
      if (!entries.has(key)) {
        if (!create) throw notFound();
        entries.set(key, new Blob([]));
      }
      return fileHandle(key);
    },
    async getDirectoryHandle(n, { create = false } = {}) {
      const key = keyOf(n);
      if (!entries.has(key)) {
        if (!create) throw notFound();
        entries.set(key, new Map());
      }
      return directory(key, entries.get(key), log);
    },
    async removeEntry(n) {
      if (!entries.delete(keyOf(n))) throw notFound();
    },
    async* values() {
      for (const [n, value] of [...entries]) yield value instanceof Map ? directory(n, value, log) : fileHandle(n);
    },
  };
  return handle;
}
const names = (dir, folder) => [...(dir.entries.get(folder) || new Map())]
  .flatMap(([n, v]) => (v instanceof Map ? [...v.keys()].map((k) => `${n}/${k}`) : [n]))
  .filter((n) => !n.startsWith('.') && n !== 'jsconfig.json')
  .sort();
const textOf = async (dir, folder, name) => dir.entries.get(folder).get(name).text();
const file = (name, text) => new File([text], name);

const track = { id: 'track-1', name: 'Track 1' };
const state = (extra = {}) => ({
  projectName: 'p', resolution: { width: 1080, height: 1920 }, tracks: [track], entities: [], scripts: [], prefabs: [], mediaAssets: [], ...extra,
});
const prefab = (name, extra = {}) => ({ id: `prefab-${name}`, name, type: 'text', components: [{ type: 'TextRenderer', text: name }], embeddedScripts: [{ id: 's', name: 'S' }], ...extra });
/** Open the same folder like a new session does. */
const reopen = (dir) => loadProjectFromDirectory(directory('project', dir.entries));

test('importing another file with the same name keeps both', async () => {
  const dir = directory();
  const saved = await Promise.all([
    saveMediaFileToFolder(dir, file('IMG_1.mp4', 'first')),
    saveMediaFileToFolder(dir, file('IMG_1.mp4', 'other')),
    saveMediaFileToFolder(dir, file('IMG_1.mp4', 'a third one')),
  ]);
  assert.deepEqual(saved.map((s) => s.name), ['IMG_1.mp4', 'IMG_1 (2).mp4', 'IMG_1 (3).mp4']);
  assert.equal(await textOf(dir, 'media', 'IMG_1.mp4'), 'first');
});

test('importing the same file again does not copy it', async () => {
  const dir = directory();
  await saveMediaFileToFolder(dir, file('a.wav', 'same bytes'));
  const again = await saveMediaFileToFolder(dir, file('a.wav', 'same bytes'));
  assert.equal(again.reused, true);
  assert.deepEqual(names(dir, 'media'), ['a.wav']);
});

test('moving into a folder that has the name keeps both files', async () => {
  const dir = directory();
  await saveMediaFileToFolder(dir, file('a.wav', 'root'));
  await saveMediaFileToFolder(dir, file('a.wav', 'in folder'), 'Voice');
  const moved = await moveMediaFileOnDisk(dir, 'a.wav', null, 'Voice');
  assert.equal(moved.name, 'a (2).wav');
  assert.deepEqual(names(dir, 'media'), ['Voice/a (2).wav', 'Voice/a.wav']);
});

test('after renaming a media folder its files are found in the new one', async () => {
  const dir = directory();
  await saveMediaFileToFolder(dir, file('a.wav', 'x'), 'Old');
  await renameFolderInProject(dir, 'media', 'Old', 'New');
  assert.equal((await moveMediaFileOnDisk(dir, 'a.wav', 'Old', 'New')).name, 'a.wav');
  assert.deepEqual(names(dir, 'media'), ['New/a.wav']);
});

test('m4a and mkv files are still in the library after reopening', async () => {
  const dir = directory();
  for (const n of ['voice.m4a', 'capture.mkv', 'pic.webp']) await saveMediaFileToFolder(dir, file(n, n));
  await saveProjectToDirectory(dir, state());
  const loaded = await reopen(dir);
  assert.deepEqual(loaded.mediaAssets.map((a) => [a.name, a.type]), [['voice.m4a', 'audio'], ['capture.mkv', 'video'], ['pic.webp', 'image']]);
});

test('an imported image keeps the id scripts refer to', async () => {
  const dir = directory();
  await saveMediaFileToFolder(dir, file('ロゴ.png', 'x'));
  await saveProjectToDirectory(dir, state({ mediaAssets: [{ id: 'asset-uuid', name: 'ロゴ.png', type: 'image' }] }));
  assert.equal((await reopen(dir)).mediaAssets[0].id, 'asset-uuid');
});

test('a script in a panel folder can be deleted', async () => {
  const dir = directory();
  const script = { id: 's1', name: 'Zoom.jsx', code: 'x', folder: 'Effects' };
  await saveProjectToDirectory(dir, state({ scripts: [script] }));
  assert.deepEqual(names(dir, 'scripts'), ['Zoom.jsx']);
  await deleteScriptFileFromFolder(dir, script.name);
  assert.deepEqual(names(dir, 'scripts'), []);
});

test('undoing a script delete asks for another save, which writes it back', async () => {
  const dir = directory();
  const scripts = [{ id: 's1', name: 'Zoom.jsx', code: 'x' }];
  await saveProjectToDirectory(dir, state({ scripts }));
  await deleteScriptFileFromFolder(dir, 'Zoom.jsx');
  const { retryAfterMs } = await saveProjectToDirectory(dir, state({ scripts }));
  assert.ok(retryAfterMs > 0);
  const realNow = Date.now;
  Date.now = () => realNow() + retryAfterMs + 50;
  try {
    assert.equal((await saveProjectToDirectory(dir, state({ scripts }))).retryAfterMs, 0);
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(names(dir, 'scripts'), ['Zoom.jsx']);
});

test('a prefab keeps its id, its scripts and its folder', async () => {
  const dir = directory();
  const prefabs = [prefab('Title.prefab', { folder: 'Texts' }), prefab('Title.prefab', { id: 'prefab-2' })];
  await saveProjectToDirectory(dir, state({ prefabs }));
  const loaded = await reopen(dir);
  const pick = ({ id, name, folder = null, embeddedScripts }) => ({ id, name, folder, scripts: embeddedScripts.length });
  assert.deepEqual(loaded.prefabs.map(pick).sort((a, b) => (a.id < b.id ? -1 : 1)), prefabs.map(pick).sort((a, b) => (a.id < b.id ? -1 : 1)));
  assert.equal(names(dir, 'prefabs').length, 2);
});

test('moving, renaming and removing prefabs leaves no old files', async () => {
  const dir = directory();
  const p = prefab('A.prefab');
  await saveProjectToDirectory(dir, state({ prefabs: [p] }));
  await saveProjectToDirectory(dir, state({ prefabs: [{ ...p, folder: 'F' }] }));
  assert.deepEqual(names(dir, 'prefabs'), ['F/A.prefab.prefab.json']);
  await saveProjectToDirectory(dir, state({ prefabs: [{ ...p, name: 'B.prefab' }] }));
  assert.deepEqual(names(dir, 'prefabs'), ['B.prefab.prefab.json']);
  dir.entries.get('prefabs').set('mine.json', new Blob(['not one of ours']));
  await saveProjectToDirectory(dir, state());
  assert.deepEqual(names(dir, 'prefabs'), ['mine.json']);
});

test('two prefabs with one name, and names Windows refuses, are all saved', async () => {
  const dir = directory();
  await saveProjectToDirectory(dir, state({ prefabs: [prefab('A'), prefab('A', { id: 'x' }), prefab('What? 1:2')] }));
  assert.deepEqual(names(dir, 'prefabs'), ['A (2).prefab.json', 'A.prefab.json', 'What- 1-2.prefab.json']);
});

test('a project that has a prefab twice (older builds) loads it once and cleans up', async () => {
  const dir = directory();
  const p = prefab('A', { folder: 'F' });
  await saveProjectToDirectory(dir, state({ prefabs: [p] }));
  dir.entries.get('prefabs').set('A.prefab.json', new Blob([JSON.stringify({ ...p, type: 'newer' })]));
  const session = directory('project', dir.entries);
  const loaded = await loadProjectFromDirectory(session);
  assert.deepEqual(loaded.prefabs.map((x) => [x.id, x.folder, x.type]), [[p.id, 'F', 'newer']]);
  await saveProjectToDirectory(session, state({ prefabs: loaded.prefabs }));
  assert.deepEqual(names(dir, 'prefabs'), ['F/A.prefab.json']);
});

test('a file that cannot be written fails the save but not the other files', async () => {
  const dir = directory();
  dir.entries.set('scripts', new Map([['A.jsx', Object.assign(new Blob(['old']), { locked: true })]]));
  const scripts = [{ id: 'a', name: 'A.jsx', code: 'new' }, { id: 'b', name: 'B.jsx', code: 'b' }];
  await assert.rejects(saveProjectToDirectory(dir, state({ scripts, prefabs: [prefab('P')] })), /A\.jsx is locked/);
  assert.equal(await textOf(dir, 'scripts', 'B.jsx'), 'b');
  assert.deepEqual(names(dir, 'prefabs'), ['P.prefab.json']);
});

test('saving an unchanged project again writes nothing', async () => {
  const dir = directory();
  const full = state({ scripts: [{ id: 'a', name: 'A.jsx', code: 'a' }], prefabs: [prefab('P', { folder: 'F' })] });
  await saveProjectToDirectory(dir, full);
  await writePrefabFile(dir, 'P', full.prefabs[0], 'F');
  dir.log.length = 0;
  await saveProjectToDirectory(dir, full);
  assert.deepEqual(dir.log, []);
});
