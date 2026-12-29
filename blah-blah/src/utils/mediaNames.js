/**
 * How media files are named, identified and found again. Pure: the disk work
 * is in services/projectFileSystem.js.
 */

// Every format the import accepts; a project scan must find the same ones, or
// an imported .m4a / .mkv disappears from the library on the next open.
export const KNOWN_AUDIO_EXTENSIONS = ['wav', 'mp3', 'ogg', 'aac', 'm4a', 'flac', 'wma', 'aiff', 'aif'];
export const KNOWN_VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'wmv', 'flv'];
export const KNOWN_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'];

const MEDIA_COMPONENTS = ['VideoRenderer', 'AudioSource', 'ImageRenderer'];
const COMPONENT_KIND = { VideoRenderer: 'video', AudioSource: null, ImageRenderer: 'image' };

export function fileExtension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(name || '');
  return match ? match[1].toLowerCase() : '';
}

const baseName = (name) => String(name || '').replace(/\.[^.]+$/, '');

/** 'video' | 'audio' | 'image' | null for a file in media/ (or its `folder`). */
export function mediaKindOf(name, folder = null) {
  const ext = fileExtension(name);
  // Takes recorded by older builds are audio-only .webm files. Only the
  // Recordings folder is read that way: a .webm elsewhere is a video.
  if (ext === 'webm' && folder === 'Recordings') return 'audio';
  if (KNOWN_IMAGE_EXTENSIONS.includes(ext)) return 'image';
  if (KNOWN_VIDEO_EXTENSIONS.includes(ext)) return 'video';
  if (KNOWN_AUDIO_EXTENSIONS.includes(ext)) return 'audio';
  return null;
}

/** A name Windows accepts as one file name (Khmer, Japanese, … stay as they are). */
export function safeFileName(name) {
  // eslint-disable-next-line no-control-regex
  return String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').trim();
}

/** `name`, or "name (2).ext", "name (3).ext", … : the first one `isTaken` allows. */
export async function firstFreeName(name, isTaken) {
  const ext = /\.[^.]+$/.exec(name)?.[0] || '';
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i += 1) {
    const candidate = i === 1 ? name : `${stem} (${i})${ext}`;
    if (!(await isTaken(candidate))) return candidate;
  }
}

/** Path of a file inside media/, with forward slashes. */
export const mediaPathOf = (folder, name) => (folder ? `${folder}/${name}` : name);

const defaultAssetId = (folder, name) => `asset-${folder || ''}${name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

function shortHash(text) {
  let h = 5381;
  for (const ch of text) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  return h.toString(36);
}

/**
 * Ids for the files found in media/. `mediaIndex` (project.json) keeps the id a
 * file had when it was imported, so a script that refers to it still finds it
 * after the project is reopened. A file without an entry gets an id made from
 * its name; names in Khmer or Japanese all turn into underscores there, so
 * ids that clash get a hash of the full path.
 */
export function assignAssetIds(files, mediaIndex = []) {
  const known = new Map((Array.isArray(mediaIndex) ? mediaIndex : [])
    .filter((entry) => entry && typeof entry.path === 'string' && typeof entry.id === 'string' && entry.id)
    .map((entry) => [entry.path.toLowerCase(), entry.id]));
  const count = new Map();
  for (const f of files) {
    const id = defaultAssetId(f.folder, f.name);
    count.set(id, (count.get(id) || 0) + 1);
  }
  const used = new Set();
  return files.map((f) => {
    const path = mediaPathOf(f.folder, f.name);
    const plain = defaultAssetId(f.folder, f.name);
    let id = known.get(path.toLowerCase()) || (count.get(plain) > 1 ? `${plain}-${shortHash(path)}` : plain);
    while (used.has(id)) id = `${id}-${shortHash(path + used.size)}`;
    used.add(id);
    return id;
  });
}

/** The project.json entries for assets whose id cannot be derived from the name. */
export function buildMediaIndex(assets) {
  return (assets || [])
    .filter((a) => a?.id && a.name && a.id !== defaultAssetId(a.folder, a.name))
    .map((a) => ({ path: mediaPathOf(a.folder, a.name), id: a.id }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Point every clip that plays `oldUrl` at `newUrl`. Same array when none does. */
export function replaceMediaSrc(entities, oldUrl, newUrl) {
  if (!oldUrl || !newUrl || oldUrl === newUrl) return entities;
  let changed = false;
  const next = entities.map((e) => {
    const uses = (c) => MEDIA_COMPONENTS.includes(c.type) && c.src === oldUrl;
    const inComponents = Boolean(e.components?.some(uses));
    if (e.src !== oldUrl && !inComponents) return e;
    changed = true;
    return {
      ...e,
      ...(e.src === oldUrl ? { src: newUrl } : {}),
      ...(inComponents ? { components: e.components.map((c) => (uses(c) ? { ...c, src: newUrl } : c)) } : {}),
    };
  });
  return changed ? next : entities;
}

/** The path inside media/ a saved source points at, or just its file name. */
function savedPathOf(src) {
  let text = String(src);
  try {
    text = decodeURIComponent(text);
  } catch {
    // Not URL-encoded (a plain path containing "%").
  }
  const parts = text.split(/[/\\]/).filter(Boolean);
  const media = parts.map((p) => p.toLowerCase()).lastIndexOf('media');
  return {
    path: media >= 0 ? parts.slice(media + 1).join('/').toLowerCase() : null,
    name: (parts[parts.length - 1] || '').toLowerCase(),
  };
}

/**
 * After a project is loaded, connect its clips to the files that are in media/
 * now. A file is matched by its path inside media/ first, so two files with the
 * same name in different folders are not mixed up; then by its name (the file
 * was moved); then, for a source that no longer says anything (blob:), by the
 * clip's name. Clips that play no media are left alone.
 */
export function relinkMedia(entities, assets) {
  if (!Array.isArray(entities) || !assets || assets.length === 0) return entities;
  const byPath = new Map();
  const byName = new Map();
  const byBase = new Map();
  const push = (map, key, asset) => map.set(key, [...(map.get(key) || []), asset]);
  for (const a of assets) {
    byPath.set(mediaPathOf(a.folder, a.name).toLowerCase(), a);
    push(byName, a.name.toLowerCase(), a);
    push(byBase, baseName(a.name).toLowerCase(), a);
  }
  const suits = (asset, kind) => !kind || asset.type === kind;

  const find = (src, entity, kind) => {
    if (src) {
      const saved = savedPathOf(src);
      const exact = saved.path && byPath.get(saved.path);
      if (exact) return exact;
      const named = byName.get(saved.name);
      if (named) return named.find((a) => suits(a, kind)) || named[0];
    }
    const clipName = String(entity.name || '')
      .replace(/\s*\(Audio\)\s*$/i, '')
      .replace(/[🎵🎬\s]+$/gu, '')
      .trim()
      .toLowerCase();
    if (!clipName) return null;
    const candidates = [...(byName.get(clipName) || []), ...(byBase.get(clipName) || [])];
    return candidates.find((a) => suits(a, kind)) || null;
  };

  return entities.map((e) => {
    const media = (e.components || []).filter((c) => MEDIA_COMPONENTS.includes(c.type) && c.src);
    if (!e.src && media.length === 0) return e;
    const urlFor = (src, kind) => find(src, e, kind)?.url || src;
    const entityKind = media.length > 0 ? COMPONENT_KIND[media[0].type] : null;
    return {
      ...e,
      ...(e.src ? { src: urlFor(e.src, entityKind) } : {}),
      components: (e.components || []).map((c) => (
        MEDIA_COMPONENTS.includes(c.type) && c.src ? { ...c, src: urlFor(c.src, COMPONENT_KIND[c.type]) } : c
      )),
    };
  });
}
