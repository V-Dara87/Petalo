/**
 * Checkpoints: the project as it was when an AI agent started working, so a
 * whole session can be undone in one step. A checkpoint keeps project.json
 * and the project's own Scripts (an agent may write or change those too).
 *
 * <project>/.blahblah-history/checkpoints/<stamp>-<label>/
 *   meta.json, project.json, scripts/...
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from './fsutil.js';
import { historyDir } from './history.js';
import { loadProject, updateProject, previewProjectUpdate } from './project.js';
import { summarizeProjectChange } from './change.js';

export const CHECKPOINT_KEEP = 20;
const NAME = /^\d{8}T\d{9}Z-[a-z0-9-]+$/;
const SKIP_DIRS = new Set(['node_modules', '.blahblah']);

const stamp = (d = new Date()) => d.toISOString().replace(/[-:.]/g, '');
const slug = (s) =>
  String(s || 'checkpoint').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'checkpoint';

export function checkpointsDir(projectDir) {
  return path.join(historyDir(projectDir), 'checkpoints');
}

/** Relative paths of every file under `root`, skipping tool folders. */
async function listFiles(root, rel = '') {
  let entries;
  try {
    entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out.push(...(await listFiles(root, r)));
    } else if (e.isFile()) {
      out.push(r);
    }
  }
  return out;
}

export async function createCheckpoint(projectDir, { label = 'checkpoint', now = new Date(), keep = CHECKPOINT_KEEP } = {}) {
  const { projectFilePath } = await loadProject(projectDir);
  const name = `${stamp(now)}-${slug(label)}`;
  const dir = path.join(checkpointsDir(projectDir), name);
  await fs.mkdir(dir, { recursive: true });
  await fs.copyFile(projectFilePath, path.join(dir, 'project.json'));
  const scripts = await listFiles(path.join(projectDir, 'scripts'));
  for (const rel of scripts) {
    const to = path.join(dir, 'scripts', rel);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(path.join(projectDir, 'scripts', rel), to);
  }
  const meta = { name, at: now.toISOString(), label: String(label || 'checkpoint'), scripts: scripts.length };
  await atomicWriteFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));

  const all = (await listCheckpoints(projectDir)).map((c) => c.name).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) {
    await fs.rm(path.join(checkpointsDir(projectDir), old), { recursive: true, force: true });
  }
  return meta;
}

/** Newest first. */
export async function listCheckpoints(projectDir) {
  let names;
  try {
    names = await fs.readdir(checkpointsDir(projectDir));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.filter((n) => NAME.test(n))) {
    try {
      out.push(JSON.parse(await fs.readFile(path.join(checkpointsDir(projectDir), name, 'meta.json'), 'utf8')));
    } catch {
      // half-written checkpoint: ignore
    }
  }
  return out.sort((a, b) => (a.name < b.name ? 1 : -1));
}

async function resolveCheckpoint(projectDir, name) {
  const list = await listCheckpoints(projectDir);
  if (list.length === 0) throw new Error('This project has no checkpoints yet.');
  if (!name || name === 'latest') return list[0];
  const found = list.find((c) => c.name === name || c.name.endsWith(`-${slug(name)}`));
  if (!found) throw new Error(`No checkpoint "${name}". See: checkpoint list.`);
  return found;
}

/**
 * Puts project.json and the Scripts back as they were at the checkpoint.
 * Scripts written after it are kept (nothing uses them any more) and listed.
 * With dryRun nothing is written; the result says what would change.
 */
export async function restoreCheckpoint(projectDir, name = 'latest', { dryRun = false, label } = {}) {
  const cp = await resolveCheckpoint(projectDir, name);
  const cpDir = path.join(checkpointsDir(projectDir), cp.name);
  const snapshot = JSON.parse(await fs.readFile(path.join(cpDir, 'project.json'), 'utf8'));
  const replace = (project) => {
    for (const key of Object.keys(project)) delete project[key];
    Object.assign(project, structuredClone(snapshot));
  };

  const savedScripts = await listFiles(path.join(cpDir, 'scripts'));
  const currentScripts = await listFiles(path.join(projectDir, 'scripts'));
  const scriptsChanged = [];
  for (const rel of savedScripts) {
    const saved = await fs.readFile(path.join(cpDir, 'scripts', rel));
    const now = await fs.readFile(path.join(projectDir, 'scripts', rel)).catch(() => null);
    if (!now || !saved.equals(now)) scriptsChanged.push(rel);
  }
  const savedSet = new Set(savedScripts);
  const scriptsAddedSince = currentScripts.filter((r) => !savedSet.has(r));

  if (dryRun) {
    const { changes } = await previewProjectUpdate(projectDir, replace);
    return { checkpoint: cp, dryRun: true, changes, scriptsChanged, scriptsAddedSince };
  }

  const { project: before } = await loadProject(projectDir);
  // The restored file may predate a validation rule: restoring must still work.
  await updateProject(projectDir, replace, { label: label || `restore checkpoint ${cp.name}`, validate: false });
  for (const rel of scriptsChanged) {
    await atomicWriteFile(path.join(projectDir, 'scripts', rel), await fs.readFile(path.join(cpDir, 'scripts', rel)));
  }
  return {
    checkpoint: cp,
    dryRun: false,
    changes: summarizeProjectChange(before, snapshot),
    scriptsChanged,
    scriptsAddedSince,
  };
}
