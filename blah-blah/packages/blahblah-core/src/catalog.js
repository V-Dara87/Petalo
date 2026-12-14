/**
 * Script Catalog: the Scripts (and Prefabs) in the Library, each with a
 * sample image and a short description, so an agent reuses a fitting one
 * before writing a new Script.
 *
 * <Library>/scripts/<Name>.<ext>        the Script
 * <Library>/scripts/<Name>.meta.json    description, props, sample, origin
 * <Library>/scripts/<Name>.png          sample frame (when one could be taken)
 * <Library>/CATALOG.md                  the readable list (generated)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from './fsutil.js';
import { defaultLibraryDir, requireLibrary } from './library.js';
import { findScriptFile, extractScriptPropsSchema, sanitizeScriptName, listScripts } from './scripts.js';
import { loadProject } from './project.js';
import { requestEditorFramePng } from './thumbnail.js';

const SCRIPT_RE = /\.(jsx?|tsx?)$/;

function scriptEntitiesOf(project, name) {
  return (project.entities || []).filter((e) =>
    (e.components || []).some((c) => c?.type === 'ScriptComponent' && c.scriptName === name)
  );
}

/** Where a Script can be seen on the timeline: the middle of its first clip. */
export function sampleTimeForScript(project, name) {
  const first = scriptEntitiesOf(project, name).sort((a, b) => a.startTime - b.startTime)[0];
  return first ? Number((first.startTime + first.duration / 2).toFixed(3)) : null;
}

/** The props a clip used: shown in the Catalog as a working example. */
function exampleProps(project, name) {
  const e = scriptEntitiesOf(project, name)[0];
  const comp = e?.components?.find((c) => c.type === 'ScriptComponent');
  return comp?.props && typeof comp.props === 'object' ? comp.props : null;
}

/**
 * Copies a project Script into the Library with its description and a
 * sample frame. The result is a proposal (uncommitted) like any Library change.
 * `image` (a PNG path) is used as the sample instead of asking the open app.
 */
export async function promoteScript(projectDir, name, { libraryDir = defaultLibraryDir(), description = '', time, image, force = false, frameTimeoutMs = 8000 } = {}) {
  await requireLibrary(libraryDir);
  const file = await findScriptFile(projectDir, name);
  if (!file) throw new Error(`Script "${name}" is not in this project's scripts/ folder.`);
  const base = path.basename(file).replace(SCRIPT_RE, '');
  const ext = path.extname(file);
  const outDir = path.join(libraryDir, 'scripts');
  await fs.mkdir(outDir, { recursive: true });
  const target = path.join(outDir, `${base}${ext}`);
  const existing = await fs.readFile(target, 'utf8').catch(() => null);
  if (existing !== null && !force) {
    throw new Error(`The Library already has a Script "${base}". Pass force to propose replacing it.`);
  }

  const code = await fs.readFile(file, 'utf8');
  await atomicWriteFile(target, code);

  const { project } = await loadProject(projectDir);
  const at = time ?? sampleTimeForScript(project, base);
  let sample = null;
  let sampleNote = null;
  if (image) {
    await fs.copyFile(path.resolve(projectDir, image), path.join(outDir, `${base}.png`));
    sample = `${base}.png`;
  } else if (at !== null) {
    const png = await requestEditorFramePng(projectDir, { time: at, maxSize: 640, timeoutMs: frameTimeoutMs }).catch(() => null);
    if (png) {
      await atomicWriteFile(path.join(outDir, `${base}.png`), png);
      sample = `${base}.png`;
    } else {
      sampleNote = 'The app did not answer: open the project in the app and promote again (force) for a sample image.';
    }
  } else {
    sampleNote = 'No clip uses this Script: give a time or an image for the sample.';
  }

  const schema = extractScriptPropsSchema(code);
  const meta = {
    name: base,
    file: `${base}${ext}`,
    description: String(description || '').trim(),
    props: schema.props.map((p) => ({ name: p.name, type: p.type, ...(p.default !== undefined ? { default: p.default } : {}) })),
    example: exampleProps(project, base),
    sample,
    from: { project: project.name || path.basename(projectDir), time: at },
    at: new Date().toISOString(),
  };
  await atomicWriteFile(path.join(outDir, `${base}.meta.json`), JSON.stringify(meta, null, 2));
  const catalog = await buildCatalog({ libraryDir });
  return { meta, target, sampleNote, catalog: catalog.file };
}

/** Copies a Library Script into a project's scripts/ folder. */
export async function importLibraryScript(projectDir, name, { libraryDir = defaultLibraryDir(), force = false } = {}) {
  await requireLibrary(libraryDir);
  const base = sanitizeScriptName(name);
  const dir = path.join(libraryDir, 'scripts');
  const file = (await fs.readdir(dir).catch(() => [])).find((f) => SCRIPT_RE.test(f) && f.replace(SCRIPT_RE, '') === base);
  if (!file) throw new Error(`No Script "${base}" in the Library. See: catalog.`);
  const target = path.join(projectDir, 'scripts', file);
  if (!force && (await fs.access(target).then(() => true, () => false))) {
    const same = (await fs.readFile(target, 'utf8')) === (await fs.readFile(path.join(dir, file), 'utf8'));
    if (same) return { name: base, target, copied: false, note: 'Already in the project, unchanged.' };
    throw new Error(`The project already has a different scripts/${file}. Pass force to replace it.`);
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(path.join(dir, file), target);
  return { name: base, target, copied: true };
}

async function readMetas(libraryDir) {
  const dir = path.join(libraryDir, 'scripts');
  const files = await fs.readdir(dir).catch(() => []);
  const metas = [];
  for (const f of files.filter((x) => x.endsWith('.meta.json')).sort()) {
    try {
      metas.push(JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')));
    } catch {
      // unreadable meta: skip
    }
  }
  // Scripts copied in by hand, without a meta file, still count.
  const named = new Set(metas.map((m) => m.name));
  for (const f of files.filter((x) => SCRIPT_RE.test(x))) {
    const name = f.replace(SCRIPT_RE, '');
    if (named.has(name)) continue;
    const schema = extractScriptPropsSchema(await fs.readFile(path.join(dir, f), 'utf8'));
    metas.push({ name, file: f, description: '', props: schema.props.map((p) => ({ name: p.name, type: p.type })), sample: null });
  }
  return metas.sort((a, b) => a.name.localeCompare(b.name));
}

async function readPrefabs(libraryDir) {
  const dir = path.join(libraryDir, 'prefabs');
  const files = await fs.readdir(dir).catch(() => []);
  return files.filter((f) => f.endsWith('.json')).sort().map((f) => ({ name: f.replace(/\.json$/, ''), file: `prefabs/${f}` }));
}

/** Rewrites CATALOG.md; returns { file, scripts, prefabs }. */
export async function buildCatalog({ libraryDir = defaultLibraryDir() } = {}) {
  await requireLibrary(libraryDir);
  const scripts = await readMetas(libraryDir);
  const prefabs = await readPrefabs(libraryDir);
  const lines = [
    '# Script Catalog',
    '',
    'Written by the blahblah CLI (catalog). Reuse one of these before writing a new Script:',
    '`catalog import <Name> --dir <project>` copies it into a project.',
    '',
  ];
  if (scripts.length === 0) lines.push('No Scripts yet. Add one with: script promote <Name> --description "..." --dir <project>');
  for (const s of scripts) {
    lines.push(`## ${s.name}`, '');
    lines.push(s.description || '_No description yet._', '');
    if (s.sample) lines.push(`![${s.name}](scripts/${s.sample})`, '');
    if (s.props?.length) lines.push(`Props: ${s.props.map((p) => `\`${p.name}\`${p.type && p.type !== 'unknown' ? ` (${p.type})` : ''}`).join(', ')}`, '');
    if (s.example) lines.push(`Example props: \`${JSON.stringify(s.example)}\``, '');
    lines.push(`File: \`scripts/${s.file}\``, '');
  }
  if (prefabs.length) {
    lines.push('## Prefabs', '');
    for (const p of prefabs) lines.push(`- ${p.name}: \`${p.file}\``);
    lines.push('');
  }
  const file = path.join(libraryDir, 'CATALOG.md');
  await atomicWriteFile(file, lines.join('\n'));
  return { file, scripts, prefabs };
}

/** The Catalog plus the Scripts the project already has. */
export async function readCatalog({ libraryDir = defaultLibraryDir(), projectDir } = {}) {
  const { file, scripts, prefabs } = await buildCatalog({ libraryDir });
  const inProject = projectDir ? (await listScripts(projectDir)).map((s) => ({ name: s.name, kind: s.kind, props: s.props })) : [];
  return { file, library: scripts, prefabs, project: inProject };
}
