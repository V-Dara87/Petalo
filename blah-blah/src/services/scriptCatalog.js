/**
 * The Library's Script Catalog, read by the app (the CLI and the AI bridge use
 * packages/blahblah-core/src/catalog.js, which also writes it).
 *
 * <Documents>/Petalo Library/scripts/<Name>.jsx | .meta.json | .png
 *
 * Read only: scripts are added to the Library with `script promote`.
 */
import { joinPath } from './tauriFsAdapter.js';
import { baseName, collectDeps, hashText } from './sharedLibraryDeps.js';

const SCRIPT_RE = /\.(jsx?|tsx?)$/;

/** Pairs the files of the scripts/ folder: `[{ name, file, meta, image }]`, by name. */
export function groupCatalogFiles(fileNames) {
  const all = new Set(fileNames);
  return fileNames
    .filter((file) => SCRIPT_RE.test(file))
    .map((file) => {
      const name = file.replace(SCRIPT_RE, '');
      const has = (ext) => (all.has(`${name}${ext}`) ? `${name}${ext}` : null);
      return { name, file, meta: has('.meta.json'), image: has('.png') };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The Library's Scripts, or `scripts: []` when there is no Library yet. */
export async function readScriptCatalog() {
  const [{ exists, readDir, readTextFile }, { homeDir }, { convertFileSrc }] = await Promise.all([
    import('@tauri-apps/plugin-fs'),
    import('@tauri-apps/api/path'),
    import('@tauri-apps/api/core'),
  ]);
  // Same folder as defaultLibraryDir() in blahblah-core/src/library.js.
  const dir = joinPath(await homeDir(), 'Documents', 'Petalo Library', 'scripts');
  if (!(await exists(dir))) return { dir, scripts: [] };
  const files = (await readDir(dir)).filter((entry) => entry.isFile).map((entry) => entry.name);
  const scripts = await Promise.all(groupCatalogFiles(files).map(async (entry) => {
    const [code, meta] = await Promise.all([
      readTextFile(joinPath(dir, entry.file)),
      entry.meta
        ? readTextFile(joinPath(dir, entry.meta)).then(JSON.parse).catch(() => null) // a broken meta file only loses the description
        : null,
    ]);
    return {
      name: entry.name,
      file: entry.file,
      code,
      description: meta?.description || '',
      imageUrl: entry.image ? convertFileSrc(joinPath(dir, entry.image)) : null,
    };
  }));
  return { dir, scripts };
}

/**
 * A Catalog Script in the shape of a saved Library script (sharedLibraryStorage.js), so the
 * same drop handler copies it (and the Scripts it imports) into the project.
 */
export function catalogDragItem(script, catalog) {
  const named = (s) => ({ name: s.file, code: s.code });
  return {
    type: 'script',
    name: script.file,
    hash: hashText(script.code),
    data: {
      ...named(script),
      description: script.description || 'From the Library',
      deps: collectDeps(named(script), catalog.map(named)).deps,
    },
  };
}

/** 'new' | 'same' | 'different': what the project has under this name. */
export function catalogStatus(script, projectScripts) {
  const mine = (projectScripts || []).find((s) => baseName(s.name) === baseName(script.file));
  if (!mine) return 'new';
  return (mine.code || '') === script.code ? 'same' : 'different';
}
