/**
 * scriptLanguageWorker.js — the TypeScript language service for the Script
 * Editor, running in a Web Worker so the editor never waits for it (ticket 08).
 *
 * It ANALYSES the text it is sent; nothing is ever executed. Everything it
 * needs ships with the app: the TypeScript library, the SDK type definitions
 * (`@blahblah/sdk`, plus the global prop helpers in ambient.d.ts) and TypeScript's
 * own `lib.*.d.ts` files. There is no network access.
 *
 * Messages in:  { id, type: 'completions', code, pos }
 *               { id, type: 'hover', code, pos }
 * Messages out: { type: 'ready' }            once the libraries are loaded
 *               { type: 'failed', error }    the worker could not start
 *               { id, result }               an answer (result may be null)
 *
 * The answers are plain data (see engine/scriptLanguageMapping.js for how the
 * editor turns them into a list and a tooltip).
 */
import ts from 'typescript';
import { extractDeclaredProps, propsAccess } from './scriptPropsDeclared.js';
import sdkDts from '../../packages/blahblah-sdk/index.d.ts?raw';
import sdkAmbientDts from '../../packages/blahblah-sdk/ambient.d.ts?raw';

// TypeScript's bundled lib files (lib.es5.d.ts, lib.dom.d.ts, ...), loaded lazily
// and only inside this worker. The two groups below are never needed.
const libLoaders = import.meta.glob('../../node_modules/typescript/lib/lib.*.d.ts', {
  query: '?raw',
  import: 'default',
});

const SCRIPT_FILE = '/script.tsx';
// A throwaway file used to ask TypeScript for the members of a declared prop's type.
const PROBE_FILE = '/probe.ts';
const SDK_DIR = '/node_modules/@blahblah/sdk';
const LIB_DIR = '/lib';

/** path → { text, version } */
const files = new Map();
function setFile(path, text) {
  const old = files.get(path);
  if (old && old.text === text) return;
  files.set(path, { text, version: (old?.version ?? 0) + 1 });
}

setFile(`${SDK_DIR}/index.d.ts`, sdkDts);
setFile(`${SDK_DIR}/ambient.d.ts`, sdkAmbientDts);
setFile(`${SDK_DIR}/package.json`, JSON.stringify({ name: '@blahblah/sdk', types: 'index.d.ts' }));
setFile(SCRIPT_FILE, '');
setFile(PROBE_FILE, '');

const options = {
  target: ts.ScriptTarget.ES2020,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  allowJs: true,
  checkJs: false,
  strict: false,
  noEmit: true,
  skipLibCheck: true,
  allowNonTsExtensions: true,
  types: [],
};

const host = {
  getScriptFileNames: () => [SCRIPT_FILE, PROBE_FILE, `${SDK_DIR}/ambient.d.ts`],
  getScriptVersion: (f) => String(files.get(f)?.version ?? 0),
  getScriptSnapshot: (f) => {
    const file = files.get(f);
    return file ? ts.ScriptSnapshot.fromString(file.text) : undefined;
  },
  getCurrentDirectory: () => '/',
  getCompilationSettings: () => options,
  getDefaultLibFileName: () => `${LIB_DIR}/${ts.getDefaultLibFileName(options)}`,
  fileExists: (f) => files.has(f),
  readFile: (f) => files.get(f)?.text,
  directoryExists: (d) => {
    const prefix = d.endsWith('/') ? d : `${d}/`;
    for (const k of files.keys()) if (k.startsWith(prefix)) return true;
    return false;
  },
  getDirectories: () => [],
};

const service = ts.createLanguageService(host, ts.createDocumentRegistry());

// Load the lib files first; requests that arrive meanwhile wait for this.
const ready = (async () => {
  const entries = Object.entries(libLoaders).filter(([path]) => !/lib\.(webworker|scripthost)/.test(path));
  await Promise.all(
    entries.map(async ([path, load]) => {
      const name = path.slice(path.lastIndexOf('/') + 1);
      setFile(`${LIB_DIR}/${name}`, await load());
    }),
  );
})();

/**
 * Completion after `props.` / `props.<name>.`, from the Script's declared
 * `static props` (ticket 09). Returns null when the caret is not there, or the
 * Script declares nothing usable, so ordinary completion takes over.
 */
function propsCompletions(code, pos) {
  const access = propsAccess(code, pos);
  if (!access) return null;
  const declared = extractDeclaredProps(ts, code);
  if (declared.length === 0) return null;

  if (access.kind === 'root') {
    return {
      entries: declared.map((p) => ({ name: p.name, kind: 'property', sortText: '0', detail: p.type })),
    };
  }
  const prop = declared.find((p) => p.name === access.name);
  if (!prop || prop.type === 'any') return null;
  // Ask TypeScript what a value of that type has (EntityRef, AssetRef, number, ...).
  const probe = `declare const __prop: ${prop.type};\n__prop.`;
  setFile(PROBE_FILE, probe);
  const info = service.getCompletionsAtPosition(PROBE_FILE, probe.length, {});
  if (!info) return null;
  return { entries: info.entries.map((e) => ({ name: e.name, kind: e.kind, sortText: e.sortText })) };
}

function answer(msg) {
  setFile(SCRIPT_FILE, msg.code);
  const pos = Math.max(0, Math.min(msg.pos, msg.code.length));
  if (msg.type === 'completions') {
    const fromProps = propsCompletions(msg.code, pos);
    if (fromProps) return fromProps;
    const info = service.getCompletionsAtPosition(SCRIPT_FILE, pos, {
      includeCompletionsForModuleExports: false,
      includeCompletionsWithInsertText: false,
    });
    if (!info) return null;
    return { entries: info.entries.map((e) => ({ name: e.name, kind: e.kind, sortText: e.sortText })) };
  }
  if (msg.type === 'hover') {
    const info = service.getQuickInfoAtPosition(SCRIPT_FILE, pos);
    if (!info) return null;
    return {
      displayParts: info.displayParts || [],
      documentation: info.documentation || [],
      textSpan: info.textSpan,
    };
  }
  return null;
}

ready.then(
  () => self.postMessage({ type: 'ready' }),
  (error) => self.postMessage({ type: 'failed', error: String(error?.message || error) }),
);

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    await ready;
    self.postMessage({ id: msg.id, result: answer(msg) });
  } catch (error) {
    self.postMessage({ id: msg.id, result: null, error: String(error?.message || error) });
  }
};