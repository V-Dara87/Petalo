/**
 * The Library tab's cards. Two places hold what the Library offers:
 *   - the Script Catalog: files in Documents/Petalo Library, with a sample
 *     image and a description (scriptCatalog.js)
 *   - saved items: scripts, media and prefabs saved from a project
 *     (sharedLibraryStorage.js)
 * The person sees one list; `saved` is set on the cards they can move or delete.
 */
import { catalogDragItem, catalogStatus } from './scriptCatalog.js';
import { baseName } from './sharedLibraryDeps.js';
import { savedMediaKind } from './sharedLibraryStorage.js';

/** The filter buttons, and which cards each one shows. */
export const LIBRARY_FILTERS = [
  { id: 'all', label: 'All', has: () => true },
  { id: 'scripts', label: 'Scripts', has: (card) => card.kind === 'script' },
  { id: 'media', label: 'Media', has: (card) => ['video', 'audio', 'image'].includes(card.kind) },
  { id: 'prefabs', label: 'Prefabs', has: (card) => card.kind === 'prefab' },
];

/**
 * @returns {Array<{ key, kind, name, description, folder, imageUrl, duration, status, saved, item }>}
 *   `item` is what gets dragged or added; `status` is catalogStatus for scripts.
 */
export function libraryCards(catalogScripts, savedItems, projectScripts) {
  const catalog = catalogScripts.map((script) => ({
    key: `file:${script.file}`,
    kind: 'script',
    name: script.name,
    description: script.description,
    folder: null,
    imageUrl: script.imageUrl,
    status: catalogStatus(script, projectScripts),
    saved: null,
    item: catalogDragItem(script, catalogScripts),
  }));
  const catalogCode = new Map(catalogScripts.map((s) => [baseName(s.file), s.code]));

  const saved = savedItems
    // The same script saved in both places is one card.
    .filter((item) => item.type !== 'script' || catalogCode.get(baseName(item.name)) !== item.data?.code)
    .map((item) => {
      const kind = item.type === 'media' ? savedMediaKind(item.data) : item.type;
      return {
        key: `saved:${item.id}`,
        kind,
        name: item.type === 'script' ? item.name.replace(/\.(jsx?|tsx?)$/i, '') : item.name,
        description: item.type === 'script' ? item.data?.description || '' : '',
        folder: item.folder || null,
        imageUrl: kind === 'image' ? item.data.url : null,
        duration: item.data?.duration,
        status: item.type === 'script'
          ? catalogStatus({ file: item.name, code: item.data?.code || '' }, projectScripts)
          : 'new',
        saved: item,
        item,
      };
    });
  return [...catalog, ...saved].sort((a, b) => a.name.localeCompare(b.name));
}

/** Cards of one filter that contain every word of `query`. */
export function filterCards(cards, { filterId = 'all', query = '' } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const { has } = LIBRARY_FILTERS.find((f) => f.id === filterId);
  return cards.filter((card) => {
    const text = `${card.name} ${card.description} ${card.folder || ''}`.toLowerCase();
    return has(card) && words.every((word) => text.includes(word));
  });
}

/** `[{ folder, cards }]`: cards without a folder first, then folders by name. */
export function groupByFolder(cards) {
  const groups = new Map();
  for (const card of cards) groups.set(card.folder, [...(groups.get(card.folder) || []), card]);
  return [...groups]
    .map(([folder, list]) => ({ folder, cards: list }))
    .sort((a, b) => (a.folder ?? '').localeCompare(b.folder ?? ''));
}
