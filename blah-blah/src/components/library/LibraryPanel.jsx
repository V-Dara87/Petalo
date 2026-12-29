import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download, FileCode, FolderInput, FolderPlus, MoreHorizontal, Music, Package, Plus, RefreshCw, Trash2, Upload,
} from 'lucide-react';
import { isTauri } from '../../services/tauriFsAdapter';
import { importMediaFiles } from '../../services/mediaImport';
import { readScriptCatalog } from '../../services/scriptCatalog';
import { LIBRARY_FILTERS, filterCards, groupByFolder, libraryCards } from '../../services/libraryCards';
import {
  ITEM_KIND_MEDIA, ITEM_KIND_PREFAB, ITEM_KIND_SCRIPT, ITEM_KIND_SHARED,
  dragHasItemKind, readDragPayload, setDragPayload,
} from '../../utils/dragData';
import { confirmDialog } from '../../utils/confirmDialog';
import { shortDuration } from '../project/projectPanelConstants';
import { AssetPreviewPopover } from '../project/AssetPreviewPopover';
import { ContextMenu } from '../shared/ContextMenu';
import './library-panel.css';

const STATUS_NOTE = {
  same: { label: 'In project', title: 'This project already has this script.' },
  different: {
    label: 'Own version',
    title: "This project has its own version of this script. Adding it uses the project's version.",
  },
};
const PROJECT_KINDS = [ITEM_KIND_SCRIPT, ITEM_KIND_MEDIA, ITEM_KIND_PREFAB];
const isFileDrag = (dataTransfer) => Array.from(dataTransfer?.types || []).includes('Files');

function CardPicture({ card }) {
  if (card.imageUrl) return <img src={card.imageUrl} alt="" draggable={false} loading="lazy" />;
  // A moment into the video: the very first frame is often black.
  if (card.kind === 'video') return <video src={`${card.item.data.url}#t=0.5`} muted preload="metadata" />;
  if (card.kind === 'audio') return <Music size={24} />;
  if (card.kind === 'prefab') return <Package size={24} />;
  return <FileCode size={24} />;
}

/** What the hover preview of the Project panel expects, for media and prefabs. */
function previewOf(card) {
  if (card.kind === 'prefab') return { kind: 'prefab', item: card.item.data };
  if (card.kind === 'script') return null; // the card already shows what it looks like
  return { kind: 'media', item: { ...card.item.data, name: card.name, type: card.kind } };
}

/**
 * Everything that can be used in any project: the Script Catalog and what was
 * saved from projects, as cards. Drag one onto the timeline or press +, and it
 * is copied into the project and placed. Drop something from the Project panel
 * or a media file from the computer here to save it.
 *
 * @param {object}   props
 * @param {boolean}  props.isVisible   the catalog folder is read when the tab is shown
 * @param {Array}    props.projectScripts
 * @param {Array}    props.savedItems
 * @param {Function} props.onAdd       (item) => void, place at the playhead
 * @param {Function} props.onCopy      (item) => void, copy into the project only
 * @param {Function} props.onSave      (kind, projectItem) => void, save into the Library
 * @param {Function} props.onMove      (id, folder | null) => void
 * @param {Function} props.onRemove    (id) => void
 * @param {Function} props.onExport    write a backup file
 * @param {Function} props.onImport    read a backup file
 */
export const LibraryPanel = memo(function LibraryPanel({
  isVisible, projectScripts, savedItems, onAdd, onCopy, onSave, onMove, onRemove, onExport, onImport,
}) {
  const [catalog, setCatalog] = useState(null); // null = not read yet
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [chosenFilterId, setFilterId] = useState('all');
  const [menu, setMenu] = useState(null); // { x, y, card } | { x, y } for the panel's own
  const [preview, setPreview] = useState(null); // { x, y, kind, item }
  const [dropFolder, setDropFolder] = useState(undefined); // undefined = nothing is dragged over

  const load = useCallback(async () => {
    if (!isTauri()) {
      setCatalog([]);
      return;
    }
    try {
      setCatalog((await readScriptCatalog()).scripts);
      setError(null);
    } catch (err) {
      setCatalog((current) => current || []);
      setError(String(err?.message || err));
    }
  }, []);
  useEffect(() => {
    if (isVisible) load();
  }, [isVisible, load]);

  const cards = useMemo(
    () => (catalog ? libraryCards(catalog, savedItems, projectScripts) : []),
    [catalog, savedItems, projectScripts],
  );
  const filters = LIBRARY_FILTERS
    .map((filter) => ({ ...filter, count: cards.filter(filter.has).length }))
    .filter((filter) => filter.count > 0);
  // Its last card may have been deleted while a filter was on.
  const filterId = filters.some((filter) => filter.id === chosenFilterId) ? chosenFilterId : 'all';
  const groups = useMemo(() => groupByFolder(filterCards(cards, { filterId, query })), [cards, filterId, query]);
  const folders = [...new Set(savedItems.map((i) => i.folder).filter(Boolean))].sort();

  const closeMenu = () => setMenu(null);
  const act = (work) => () => { closeMenu(); work(); };

  const handleRemove = async (card) => {
    closeMenu();
    const ok = await confirmDialog(
      `Delete "${card.name}" from the Library?\n\nProjects that already use it keep their own copy.`,
      { okLabel: 'Delete', danger: true },
    );
    if (ok) onRemove(card.saved.id);
  };

  // ── Dropping onto the panel: save, or move to another folder ──
  const handleDragOver = (e, folder) => {
    const isSavable = isFileDrag(e.dataTransfer) || PROJECT_KINDS.some((kind) => dragHasItemKind(e.dataTransfer, kind));
    if (!isSavable && !dragHasItemKind(e.dataTransfer, ITEM_KIND_SHARED)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setDropFolder(folder);
  };
  const saveInto = async (kind, item, folder) => {
    const stored = await onSave(kind, item);
    if (folder && stored?.id) onMove(stored.id, folder);
  };
  const handleDrop = (e, folder) => {
    e.preventDefault();
    e.stopPropagation();
    setDropFolder(undefined);
    if (e.dataTransfer.files?.length > 0) {
      importMediaFiles({
        files: e.dataTransfer.files,
        // Straight from the file, so nothing is added to the project first.
        onAddMediaAsset: (asset, file) => saveInto(ITEM_KIND_MEDIA, { ...asset, file }, folder),
      });
      return;
    }
    const dragged = readDragPayload(e.dataTransfer);
    if (PROJECT_KINDS.includes(dragged?.itemType)) saveInto(dragged.itemType, dragged.itemData, folder);
    else if (dragged?.itemType === ITEM_KIND_SHARED && savedItems.some((i) => i.id === dragged.itemData?.id)) {
      onMove(dragged.itemData.id, folder);
    }
  };
  const dropProps = (folder) => ({
    onDragOver: (e) => handleDragOver(e, folder),
    onDrop: (e) => handleDrop(e, folder),
  });

  return (
    <div
      className={`library-panel${dropFolder === null ? ' is-drop-target' : ''}`}
      {...dropProps(null)}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropFolder(undefined); }}
    >
      <div className="library-toolbar">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search the Library"
          aria-label="Search the Library"
        />
        <button type="button" onClick={load} title="Read the Library folder again" aria-label="Refresh">
          <RefreshCw size={12} />
        </button>
        <button
          type="button"
          onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}
          title="Backup"
          aria-label="More"
        >
          <MoreHorizontal size={12} />
        </button>
      </div>
      {filters.length > 2 && (
        <div className="library-filters" role="group" aria-label="Show">
          {filters.map((filter) => (
            <button
              key={filter.id}
              type="button"
              aria-pressed={filterId === filter.id}
              onClick={() => setFilterId(filter.id)}
            >
              {filter.label} <span>{filter.count}</span>
            </button>
          ))}
        </div>
      )}

      {error && <p className="library-message">Could not read the Library folder: {error}</p>}
      {catalog && groups.length === 0 && (
        <p className="library-message">
          {cards.length > 0
            ? 'Nothing matches.'
            : 'Nothing here yet. Drag a script, media file or prefab from the Project panel to use it in every project.'}
        </p>
      )}

      <div className="library-scroll">
        {groups.map(({ folder, cards: inFolder }) => (
          <section
            key={folder ?? ''}
            className={folder && dropFolder === folder ? 'is-drop-target' : undefined}
            {...(folder ? dropProps(folder) : null)}
          >
            {folder && <h4>{folder}</h4>}
            <ul className="library-grid">
              {inFolder.map((card) => {
                const note = STATUS_NOTE[card.status];
                return (
                  <li
                    key={card.key}
                    className="library-card"
                    draggable
                    onDragStart={(e) => {
                      setPreview(null);
                      setDragPayload(e.dataTransfer, ITEM_KIND_SHARED, card.item);
                    }}
                    onMouseMove={(e) => {
                      const shown = previewOf(card);
                      if (shown) setPreview({ ...shown, x: e.clientX, y: e.clientY });
                    }}
                    onMouseLeave={() => setPreview(null)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setPreview(null);
                      setMenu({ x: e.clientX, y: e.clientY, card });
                    }}
                    title={card.kind === 'script' ? `${card.name}\n${card.description}\n\nDrag it onto the timeline.` : undefined}
                  >
                    <div className="library-picture">
                      <CardPicture card={card} />
                      <button
                        type="button"
                        className="library-add"
                        onClick={() => onAdd(card.item)}
                        title="Add at the playhead"
                        aria-label={`Add ${card.name} at the playhead`}
                      >
                        <Plus size={14} />
                      </button>
                      {note && <span className="library-status" title={note.title}>{note.label}</span>}
                      {card.duration > 0 && card.kind !== 'image' && (
                        <span className="library-status">{shortDuration(card.duration)}</span>
                      )}
                    </div>
                    <strong>{card.name}</strong>
                    {card.description && <span className="library-description">{card.description}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {preview && !menu && <AssetPreviewPopover {...preview} />}

      {menu && !menu.card && (
        <ContextMenu x={menu.x} y={menu.y} onClose={closeMenu}>
          <button className="ctx-menu-item" onClick={act(onExport)}><Download size={13} /> Export saved items…</button>
          <button className="ctx-menu-item" onClick={act(onImport)}><Upload size={13} /> Import saved items…</button>
        </ContextMenu>
      )}
      {menu?.card && (
        <ContextMenu x={menu.x} y={menu.y} onClose={closeMenu}>
          <button className="ctx-menu-item" onClick={act(() => onAdd(menu.card.item))}>
            <Plus size={13} /> Add at the playhead
          </button>
          <button className="ctx-menu-item" onClick={act(() => onCopy(menu.card.item))}>
            <Download size={13} /> Copy to project
          </button>
          {menu.card.saved && (
            <>
              {[null, ...folders].filter((folder) => folder !== menu.card.folder).map((folder) => (
                <button key={folder ?? ''} className="ctx-menu-item" onClick={act(() => onMove(menu.card.saved.id, folder))}>
                  <FolderInput size={13} /> {folder ? `Move to ${folder}` : 'Move out of the folder'}
                </button>
              ))}
              <form
                className="library-new-folder"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = new FormData(e.currentTarget).get('folder').trim();
                  if (name) act(() => onMove(menu.card.saved.id, name))();
                }}
              >
                <FolderPlus size={13} />
                <input name="folder" placeholder="Move to a new folder" aria-label="New folder name" maxLength={60} />
              </form>
              <button className="ctx-menu-item danger" onClick={() => handleRemove(menu.card)}>
                <Trash2 size={13} /> Delete
              </button>
            </>
          )}
        </ContextMenu>
      )}
    </div>
  );
});
