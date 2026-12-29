import { isTauri, joinPath } from './tauriFsAdapter.js';

/**
 * <app data>/backup: copies of what otherwise exists only in the webview's
 * storage (settings, the Library's saved items). That storage has been lost
 * once: a killed app can leave it damaged, and the webview then starts empty.
 *
 * Resolves null outside the desktop app.
 * @returns {Promise<BackupFolder|null>}
 *
 * @typedef {object} BackupFolder  all names are relative to the folder
 * @property {(name: string) => Promise<string|null>} readText  null when missing
 * @property {(name: string, text: string) => Promise<void>} writeText
 * @property {(name: string) => Promise<Uint8Array>} readBytes
 * @property {(name: string, bytes: Uint8Array) => Promise<void>} writeBytes
 * @property {(name: string) => Promise<void>} remove
 * @property {(subfolder?: string) => Promise<string[]>} list  file names
 */
export async function openBackupFolder() {
  if (!isTauri()) return null;
  const [fs, { invoke }] = await Promise.all([import('@tauri-apps/plugin-fs'), import('@tauri-apps/api/core')]);
  const dir = await invoke('get_backup_dir');
  const at = (name) => joinPath(dir, ...name.split('/'));
  const makeParent = (name) => fs.mkdir(at(name.split('/').slice(0, -1).join('/')), { recursive: true });
  // Written next to the old file, then swapped in: a crash leaves one of the two.
  const replace = async (name, write) => {
    await makeParent(name);
    await write(at(`${name}.tmp`));
    await fs.rename(at(`${name}.tmp`), at(name));
  };
  return {
    readText: async (name) => ((await fs.exists(at(name))) ? fs.readTextFile(at(name)) : null),
    writeText: (name, text) => replace(name, (path) => fs.writeTextFile(path, text)),
    readBytes: (name) => fs.readFile(at(name)),
    writeBytes: (name, bytes) => replace(name, (path) => fs.writeFile(path, bytes)),
    remove: (name) => fs.remove(at(name)),
    list: async (subfolder = '') => {
      const path = subfolder ? at(subfolder) : dir;
      if (!(await fs.exists(path))) return [];
      return (await fs.readDir(path)).filter((entry) => entry.isFile).map((entry) => entry.name);
    },
  };
}
