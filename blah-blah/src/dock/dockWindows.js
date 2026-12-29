/**
 * Registry of all available dock windows in BlahBlah: the SINGLE source of truth.
 * The Window menu, the tab-bar "+" dropdown, the radial menu titles and the
 * panel-opening hooks all read from here. A new window needs an entry here, a
 * component in DOCK_COMPONENTS (DockLayout.jsx) and an icon in dockWindowIcons.js.
 */
export const AVAILABLE_DOCK_WINDOWS = [
  { id: 'project', component: 'project', title: 'Project', iconName: 'FolderOpen', desc: 'Media, prefabs & scripts' },
  { id: 'preview', component: 'preview', title: 'Preview', iconName: 'PlaySquare', desc: 'Video canvas player' },
  { id: 'inspector', component: 'inspector', title: 'Inspector', iconName: 'Sliders', desc: 'Entity properties & components' },
  { id: 'timeline', component: 'timeline', title: 'Timeline', iconName: 'Clock', desc: 'Multi-track sequencer' },
  { id: 'dopesheet', component: 'dopesheet', title: 'Dopesheet', iconName: 'Layers', desc: 'Keyframe timing' },
  { id: 'curveEditor', component: 'curveEditor', title: 'Curves', iconName: 'Activity', desc: 'Curve editor' },
  { id: 'silenceRemover', component: 'silenceRemover', title: 'Silence Remover', iconName: 'Scissors', desc: 'Audio silence detection' },
  { id: 'mixer', component: 'mixer', title: 'Mixer', iconName: 'Volume2', desc: 'Audio track mixer' },
  { id: 'console', component: 'console', title: 'Console', iconName: 'Terminal', desc: 'Output logs & debug' },
  { id: 'packageManager', component: 'packageManager', title: 'Package Manager', iconName: 'Package', desc: 'Models, presets & libraries' },
  { id: 'notes', component: 'notes', title: 'Notes', iconName: 'MessageSquare', desc: 'Frame notes for AI agents' },
  { id: 'subtitles', component: 'subtitles', title: 'Subtitles', iconName: 'Captions', desc: 'Subtitle editor & voice sync' },
  { id: 'library', component: 'library', title: 'Library', iconName: 'Library', desc: 'Scripts, media & prefabs for every project' },
  { id: 'scriptEditor', component: 'scriptEditor', title: 'Script Editor', iconName: 'FileCode', desc: 'Edit Scripts beside the preview' },
];

/** component id -> tab title, derived from the registry above. */
export const DOCK_WINDOW_TITLES = Object.fromEntries(
  AVAILABLE_DOCK_WINDOWS.map((w) => [w.component, w.title])
);

/** Tab title for a component; falls back to the raw id for unknown ones. */
export function getDockWindowTitle(component) {
  return DOCK_WINDOW_TITLES[component] || component;
}

/**
 * Core logic to open or add a window to a specific dock group.
 * Exported for clean testing and reuse.
 */
export function openOrAddWindowToGroup({ win, containerApi, group }) {
  if (!containerApi || !group) return;

  // 1. If already active in THIS group, just focus it
  const inThisGroup = containerApi.panels?.find(
    (p) => p.component === win.component && (p.group?.id === group.id || p.group === group)
  );
  if (inThisGroup) {
    inThisGroup.api?.setActive?.();
    return inThisGroup;
  }

  // 2. If open in ANOTHER group elsewhere, move it into this group
  const existingElsewhere = containerApi.panels?.find(
    (p) => p.component === win.component
  );
  if (existingElsewhere) {
    try {
      if (typeof existingElsewhere.api?.moveTo === 'function') {
        existingElsewhere.api.moveTo({ group });
        existingElsewhere.api.setActive?.();
        return existingElsewhere;
      }
    } catch (err) {
      console.warn('dockview: moveTo failed, falling back to addPanel:', err);
    }
  }

  // 3. Not open anywhere (or moveTo fallback): add to this group
  const panelId = containerApi.getPanel?.(win.id) ? `${win.id}-${crypto.randomUUID()}` : win.id;
  return containerApi.addPanel?.({
    id: panelId,
    component: win.component,
    title: win.title,
    position: { referenceGroup: group, direction: 'within' },
  });
}

/**
 * Core logic to add a new instance (duplicate tab) to a specific dock group.
 */
export function addNewWindowInstanceToGroup({ win, containerApi, group }) {
  if (!containerApi || !group) return;

  const count = (containerApi.panels || []).filter((p) => p.component === win.component).length;
  const title = count > 0 ? `${win.title} (${count + 1})` : win.title;

  return containerApi.addPanel?.({
    id: `${win.component}-${crypto.randomUUID()}`,
    component: win.component,
    title,
    position: { referenceGroup: group, direction: 'within' },
  });
}