/**
 * A copy of the Library's saved items (services/sharedLibraryStorage.js, which
 * lives in the webview's IndexedDB) as files, put back when that database
 * turns up empty. See backupFolder.js for why.
 *
 *   library.json          the items, without media bytes
 *   library-media/<id>    one file per saved media item
 *
 * Deleting the last item writes an empty list, so an emptied Library stays empty.
 */
const INDEX = 'library.json';
const MEDIA = 'library-media';

const isMedia = (item) => item.type === 'media';

export async function backUpLibrary(items, folder) {
  const usable = items.filter((item) => !isMedia(item) || item.data?.blob instanceof Blob);
  const index = usable.map((item) => {
    if (!isMedia(item)) return item;
    const { blob, url, ...data } = item.data; // `url` is only valid in this session
    return { ...item, data: { ...data, mimeType: blob.type || data.mimeType || '' } };
  });
  const text = JSON.stringify({ items: index });
  if (text === (await folder.readText(INDEX))) return;

  const have = new Set(await folder.list(MEDIA));
  const media = usable.filter(isMedia);
  for (const item of media) {
    if (!have.has(item.id)) {
      await folder.writeBytes(`${MEDIA}/${item.id}`, new Uint8Array(await item.data.blob.arrayBuffer()));
    }
  }
  await folder.writeText(INDEX, text);
  const wanted = new Set(media.map((item) => item.id));
  for (const id of have) if (!wanted.has(id)) await folder.remove(`${MEDIA}/${id}`);
}

/** The items of the copy, media included; `[]` when there is none. */
export async function readLibraryBackup(folder) {
  const text = await folder.readText(INDEX);
  if (!text) return [];
  const items = [];
  for (const item of JSON.parse(text).items) {
    if (!isMedia(item)) {
      items.push(item);
      continue;
    }
    try {
      const blob = new Blob([await folder.readBytes(`${MEDIA}/${item.id}`)], { type: item.data.mimeType });
      items.push({ ...item, data: { ...item.data, blob } });
    } catch (err) {
      console.warn(`The Library backup has no file for "${item.name}":`, err);
    }
  }
  return items;
}
