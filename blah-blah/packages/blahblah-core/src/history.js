import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from './fsutil.js';

/**
 * Every edit made through the CLI / MCP keeps the project.json it replaced in
 * <project>/.blahblah-history/, plus one line per edit in log.jsonl, so an
 * agent's change can be inspected and rolled back even after the editor was
 * closed (the editor's own Ctrl+Z only covers its session).
 */
export const HISTORY_DIR = '.blahblah-history';
export const DEFAULT_HISTORY_KEEP = 50;

const SNAPSHOT_PATTERN = /^project-(\d{8}T\d{9}Z)-([a-z0-9-]*)\.json$/;

function stamp(date = new Date()) {
  // 20261214T153012345Z: sortable, file-name safe, unique to the millisecond.
  return date.toISOString().replace(/[-:.]/g, '');
}

function slug(label) {
  return String(label || 'edit')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'edit';
}

export function historyDir(projectDir) {
  return path.join(projectDir, HISTORY_DIR);
}

/**
 * Keep `previousText` (the project.json an edit replaced) and log the edit.
 * Older snapshots beyond `keep` are deleted. Returns the snapshot's file name.
 */
export async function recordProjectHistory(projectDir, previousText, { label = 'edit', keep = DEFAULT_HISTORY_KEEP, now = new Date() } = {}) {
  const dir = historyDir(projectDir);
  await fs.mkdir(dir, { recursive: true });
  const file = `project-${stamp(now)}-${slug(label)}.json`;
  await atomicWriteFile(path.join(dir, file), previousText);
  await fs.appendFile(
    path.join(dir, 'log.jsonl'),
    `${JSON.stringify({ at: now.toISOString(), label: String(label || 'edit'), snapshot: file })}\n`,
    'utf8',
  );

  const snapshots = (await fs.readdir(dir)).filter((f) => SNAPSHOT_PATTERN.test(f)).sort();
  for (const old of snapshots.slice(0, Math.max(0, snapshots.length - keep))) {
    await fs.rm(path.join(dir, old), { force: true });
  }
  return file;
}

/** Snapshots, newest first: [{ file, at, label }]. */
export async function listProjectHistory(projectDir) {
  let files;
  try {
    files = await fs.readdir(historyDir(projectDir));
  } catch {
    return [];
  }
  return files
    .map((file) => {
      const m = SNAPSHOT_PATTERN.exec(file);
      if (!m) return null;
      const s = m[1];
      const at = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.${s.slice(15, 18)}Z`;
      return { file, at, label: m[2] };
    })
    .filter(Boolean)
    .sort((a, b) => (a.file < b.file ? 1 : -1));
}

/** The text of one snapshot (by file name from listProjectHistory). */
export async function readProjectSnapshot(projectDir, file) {
  if (!SNAPSHOT_PATTERN.test(String(file))) throw new Error(`Not a history snapshot: "${file}".`);
  return fs.readFile(path.join(historyDir(projectDir), file), 'utf8');
}
