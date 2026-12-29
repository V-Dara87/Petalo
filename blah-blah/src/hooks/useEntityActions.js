import { cropCues, shiftCues, splitCues } from '../engine/cues';
import { isTimelineDragging } from '../utils/dragState';
import { useCallback, useRef } from 'react';
import {
  createGameObject,
  createDefaultTransform,
  createTransitionClipEntity,
  removeEntitiesByIds,
  syncPrefabInstances,
} from '../engine/ecs';
import { planTransitionPlacement, buildMediaDurationsFromAssets, TRANSITION_DEFAULT_DURATION } from '../engine/renderPipeline';
import { detectScriptKind, extractScriptProps } from '../engine/scriptRunner';
import { computeTrimmedOffset } from '../utils/mediaOffset';
import { splitSubtitleTrack } from '../utils/subtitlePhraseEdit';
import { applyClipOverlapPolicy } from '../utils/overlapPolicy';
import { getClipOverlapMode } from '../services/editorSettings';
import { showNotice } from '../utils/notice';
import { createLayerTrack, insertTrack } from '../utils/trackInsert';

const OVERLAP_BLOCKED_MESSAGE = 'Clips can\'t overlap on the same track (Settings > System > Overlapping clips).';

/**
 * Round a timeline time to the project's frame grid. A cut that lands
 * mid-frame can leave one half starting/ending between two frames, which is
 * what showed up as a 1-frame hiccup after cutting. Falls back to 30 fps.
 */
function snapTimeToFrame(t, fps) {
  const f = Number(fps) > 0 ? Number(fps) : 30;
  return Math.round(t * f) / f;
}

/**
 * Build a fresh ScriptComponent for a script, with every declared prop seeded
 * to its default. Shared by "attach script to clip" and "drop script on the
 * timeline" so the two can never drift apart again.
 */
function buildScriptComponent(scriptDef) {
  let fields = [];
  try {
    fields = extractScriptProps(scriptDef.code || '') || [];
  } catch {
    fields = []; // half-written script: attach it anyway, runtime reports the real error
  }
  const initialProps = {};
  // Action buttons (`{ type: 'button' }`) hold no value — they are methods to
  // call, not props to store (see engine/scriptActions.js).
  fields.forEach(f => { if (f.type !== 'button') initialProps[f.name] = f.defaultVal; });
  return {
    type: 'ScriptComponent',
    scriptId: scriptDef.id,
    scriptName: scriptDef.name,
    enabled: true,
    props: initialProps,
  };
}
import {
  copyToClipboard,
  getClipboardClips,
  buildPastedClips,
} from '../utils/clipClipboard';
 
/**
 * useEntityActions — entity/clip editing, splitting, media/prefab/script
 * placement onto the timeline, and track management.
 *
 * Extracted from useProjectStore.js. This is the one slice that genuinely
 * spans multiple undo-scoped state pieces at once (placing a video clip
 * can add a track AND two entities in the same history step; attaching a
 * script reads `scripts` to build the new component), so it takes the
 * full { entities, tracks, scripts, prefabs } read side plus every setter,
 * rather than being scoped to a single slice like usePrefabScriptActions.
 *
 * A faithful move: no logic changes, useCallback dep arrays preserved
 * verbatim (several of these were plain, non-memoized functions in
 * useProjectStore already — those stay plain here too, so handler
 * identity/cadence for memoized consumers — Timeline, UnityInspector,
 * Dopesheet, dock panels — is unchanged).
 *
 * @param {object} args
 * @param {Array}    args.entities
 * @param {Array}    args.tracks
 * @param {Array}    args.scripts
 * @param {Array}    args.prefabs
 * @param {Array}    args.mediaAssets
 * @param {Function} args.setEntities
 * @param {Function} args.setTracks
 * @param {Function} args.setProjectHistoryState  raw setter, used when an
 *   edit must touch tracks + entities atomically in one undo step
 * @param {string|null} args.selectedEntityId
 * @param {Function} args.setSelectedEntityId
 * @param {Function} args.getPlaybackTime
 */
export function useEntityActions({
  entities,
  tracks,
  scripts,
  prefabs,
  mediaAssets,
  setEntities,
  setTracks,
  setProjectHistoryState,
  selectedEntityId,
  setSelectedEntityId,
  getPlaybackTime,
  handleUpdatePrefab,
  fps = 30,
}) {
  // Latest entities for use INSIDE callbacks whose identity must not change
  // with every edit (selection clean-up after a delete). Reading it here keeps
  // setSelectedEntityId out of the setEntities updater, which must stay pure.
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;

  // Update entity properties / components. Coalesced: this fires on every
  // intermediate value while dragging a clip or scrubbing an Inspector
  // number field, so we merge those into one undo step per gesture instead
  // of one per pixel/tick.
  const handleUpdateEntity = useCallback((entityId, updates) => {
    // Support _delete flag for context menu deletion
    if (updates._delete) {
      if (selectedEntityId
        && !removeEntitiesByIds(entitiesRef.current, [entityId]).some((e) => e.id === selectedEntityId)) {
        setSelectedEntityId(null);
      }
      setEntities((prev) => removeEntitiesByIds(prev, [entityId]));
      return;
    }
    // Overlap policy for position/length edits (trim drags, Inspector start/duration,
    // track changes). A speed change goes through the original path below, which also
    // rescales children.
    const overlapMode = getClipOverlapMode();
    const touchesTiming = updates.startTime !== undefined || updates.duration !== undefined || updates.trackId !== undefined;
    const newSpeedInUpdate = updates.speed !== undefined
      || updates.components?.some((c) => c.type === 'Transform' && c.speed !== undefined);
    if (overlapMode !== 'allow' && touchesTiming && !newSpeedInUpdate) {
      setProjectHistoryState((prev) => {
        if (!prev.entities.some((e) => e.id === entityId)) return prev;
        const next = prev.entities.map((e) => (e.id === entityId ? { ...e, ...updates } : e));
        const res = applyClipOverlapPolicy({
          prevEntities: prev.entities, nextEntities: next, tracks: prev.tracks, mode: overlapMode, changedIds: [entityId],
        });
        if (res.blocked) { showNotice(OVERLAP_BLOCKED_MESSAGE); return prev; }
        return res.tracksChanged ? { ...prev, entities: res.entities, tracks: res.tracks } : { ...prev, entities: res.entities };
      }, { coalesce: `entity:${entityId}` });
      return;
    }
    setEntities((prev) => {
      const target = prev.find((e) => e.id === entityId);
      if (!target) return prev;
 
      // Check if speed has changed on target
      const oldTransform = target.components?.find((c) => c.type === 'Transform');
      const newTransform = updates.components?.find((c) => c.type === 'Transform');
      const oldSpeed = Number(oldTransform?.speed ?? 1) || 1;
      const newSpeed = updates.speed !== undefined
        ? (Number(updates.speed) || 1)
        : (newTransform && newTransform.speed !== undefined ? (Number(newTransform.speed) || 1) : oldSpeed);
 
      if (newSpeed > 0 && oldSpeed > 0 && newSpeed !== oldSpeed) {
        const speedRatio = oldSpeed / newSpeed;
 
        // If updates does not specify duration, scale target duration by speedRatio
        const targetUpdates = updates.duration !== undefined
          ? updates
          : { ...updates, duration: Math.max(0.2, (target.duration || 0) * speedRatio) };
 
        // Find all descendants of target
        const descendantIds = new Set();
        let queue = [target.id];
        while (queue.length > 0) {
          const pId = queue.shift();
          for (const e of prev) {
            if (e.parentId === pId && !descendantIds.has(e.id)) {
              descendantIds.add(e.id);
              queue.push(e.id);
            }
          }
        }
 
        if (descendantIds.size > 0) {
          return prev.map((e) => {
            if (e.id === entityId) {
              return { ...e, ...targetUpdates };
            }
            if (descendantIds.has(e.id)) {
              const relStart = e.startTime - target.startTime;
              const newStart = target.startTime + relStart * speedRatio;
              const newDuration = Math.max(0.2, (e.duration || 0) * speedRatio);
              const updatedComps = (e.components || []).map((c) =>
                c.type === 'Transform' ? { ...c, speed: newSpeed } : c
              );
              if (!e.components?.some((c) => c.type === 'Transform')) {
                updatedComps.unshift({ type: 'Transform', speed: newSpeed });
              }
              return {
                ...e,
                startTime: newStart,
                duration: newDuration,
                components: updatedComps,
              };
            }
            return e;
          });
        }
 
        return prev.map((e) => (e.id === entityId ? { ...e, ...targetUpdates } : e));
      }
 
      return prev.map((e) => (e.id === entityId ? { ...e, ...updates } : e));
    }, { coalesce: `entity:${entityId}` });
  }, [setEntities, setProjectHistoryState, selectedEntityId, setSelectedEntityId]);
 
  // Delete entity.
  const handleDeleteEntity = useCallback((entityIdOrIds) => {
    const ids = Array.isArray(entityIdOrIds) ? entityIdOrIds : [entityIdOrIds];
    if (selectedEntityId
      && !removeEntitiesByIds(entitiesRef.current, ids).some((e) => e.id === selectedEntityId)) {
      setSelectedEntityId(null);
    }
    setEntities((prev) => removeEntitiesByIds(prev, ids));
  }, [setEntities, selectedEntityId, setSelectedEntityId]);
 
  // Ripple trim the selected clip to the playhead — 'before' cuts off
  // everything in the clip before the playhead (start moves up to the
  // playhead, duration shrinks, mediaOffset advances so the remaining
  // media content doesn't jump); 'after' cuts off everything after the
  // playhead (duration shrinks to end at the playhead, start/mediaOffset
  // untouched). No-op if the clip doesn't exist or the playhead isn't
  // strictly inside the clip's range. Mirrors the offset math
  // handleSplitEntity uses for its second half.
  const handleRippleTrimToPlayhead = useCallback((entityId, direction) => {
    const target = entities.find((e) => e.id === entityId);
    if (!target) return;
 
    const start = target.startTime;
    const end = target.startTime + target.duration;
    const rawPlayhead = getPlaybackTime();
    // Cut on a whole frame when that still leaves the playhead inside the clip.
    const snappedPlayhead = snapTimeToFrame(rawPlayhead, fps);
    const playhead = (snappedPlayhead > start + 0.001 && snappedPlayhead < end - 0.001)
      ? snappedPlayhead
      : rawPlayhead;
    if (playhead <= start + 0.001 || playhead >= end - 0.001) return;
 
    if (direction === 'before') {
      // trimmedAmount is a TIMELINE delta; scale by each component's own
      // speed to get the correct SOURCE-time mediaOffset shift.
      const trimmedAmount = playhead - start;
      const newComponents = target.components?.map((c) => {
        if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
          const origOffset = c.mediaOffset || 0;
          const speed = c.speed || 1;
          return { ...c, mediaOffset: computeTrimmedOffset(origOffset, trimmedAmount, speed) };
        }
        return c;
      }) || [];
      setEntities((prev) => prev.map((e) => e.id === entityId
        ? {
          ...e,
          startTime: playhead,
          duration: end - playhead,
          components: newComponents,
          ...(e.cues ? { cues: shiftCues(e.cues, trimmedAmount) } : {}),
        }
        : e
      ));
    } else if (direction === 'after') {
      setEntities((prev) => prev.map((e) => e.id === entityId
        ? { ...e, duration: playhead - start }
        : e
      ));
    }
  }, [entities, getPlaybackTime, setEntities, fps]);
 
  // Batch update multiple entities atomically
  const handleUpdateClips = useCallback((updatesList) => {
    if (!updatesList || updatesList.length === 0) return;
    const len = updatesList.length;

    // Fast path: for single-clip updates (most frequent during drag/trim),
    // skip Map allocation and key array sorting to reduce GC pressure.
    let coalesceKey;
    let applyUpdates;
    let changedIds;

    if (len === 1) {
      const item = updatesList[0];
      const singleId = item.id;
      const singleUpd = item.updates !== undefined ? item.updates : item;
      coalesceKey = `clip:${singleId}`;
      changedIds = [singleId];
      applyUpdates = (list) => list.map((e) => (e.id === singleId ? { ...e, ...singleUpd } : e));
    } else {
      const updatesMap = new Map();
      let keyStr = '';
      for (let i = 0; i < len; i++) {
        const u = updatesList[i];
        updatesMap.set(u.id, u.updates !== undefined ? u.updates : u);
        keyStr += (i > 0 ? ',' : '') + u.id;
      }
      coalesceKey = `clips:${keyStr}`;
      changedIds = updatesMap.keys();
      applyUpdates = (list) => list.map((e) => {
        const u = updatesMap.get(e.id);
        return u ? { ...e, ...u } : e;
      });
    }

    const coalesce = { coalesce: coalesceKey };
    const overlapMode = getClipOverlapMode();
    const touchesTiming = updatesList.some((u) => {
      const upd = u.updates !== undefined ? u.updates : u;
      return upd.startTime !== undefined || upd.duration !== undefined || upd.trackId !== undefined;
    });

    if (overlapMode === 'allow' || !touchesTiming) {
      setEntities(applyUpdates, coalesce);
      return;
    }
    // Move/trim of one or many clips: enforce the overlap policy atomically with
    // any track it has to create, so one Ctrl+Z undoes both.
    setProjectHistoryState((prev) => {
      const next = applyUpdates(prev.entities);
      const res = applyClipOverlapPolicy({
        prevEntities: prev.entities, nextEntities: next, tracks: prev.tracks, mode: overlapMode, changedIds,
      });
      if (res.blocked) {
        // Suppress notification popups on every intermediate tick of a drag
        if (!isTimelineDragging()) showNotice(OVERLAP_BLOCKED_MESSAGE);
        return prev;
      }
      return res.tracksChanged ? { ...prev, entities: res.entities, tracks: res.tracks } : { ...prev, entities: res.entities };
    }, coalesce);
  }, [setEntities, setProjectHistoryState]);
 
  // Duplicate one or more entities. Each copy gets a fresh id, cloned
  // components, and is offset by the extent of the selection so copies land
  // right after the originals on their own tracks.
  const handleDuplicateClips = useCallback((clipIds) => {
    const ids = Array.isArray(clipIds) ? clipIds : [clipIds];
    if (ids.length === 0) return [];
 
    const targets = entities.filter((e) => ids.includes(e.id));
    if (targets.length === 0) return [];
 
    const minStart = Math.min(...targets.map((m) => m.startTime));
    const maxEnd = Math.max(...targets.map((m) => m.startTime + m.duration));
    const delta = maxEnd - minStart;
 
    // Map old target ids to new generated ids
    const idMap = new Map();
    targets.forEach((t) => {
      idMap.set(t.id, `go-${crypto.randomUUID()}`);
    });
 
    const newClips = targets.map((target) => {
      const { linkGroupId: _linkGroupId, ...rest } = target;
      // If the parent was also duplicated in this batch, link to the new parent copy;
      // otherwise, make the duplicated clip independent.
      const mappedParentId = target.parentId && idMap.has(target.parentId) ? idMap.get(target.parentId) : null;
      return {
        ...rest,
        id: idMap.get(target.id),
        parentId: mappedParentId,
        name: `${target.name} (Copy)`,
        startTime: target.startTime + delta,
        components: target.components
          ? JSON.parse(JSON.stringify(target.components))
          : [],
      };
    });
 
    const newIds = newClips.map(c => c.id);
    // 'up'/'down' also apply to copies. 'block' deliberately does not: an Alt-drag
    // copy is created on top of its original and then moved, and that move is
    // where the policy applies.
    const overlapMode = getClipOverlapMode();
    if (overlapMode === 'up' || overlapMode === 'down') {
      const res = applyClipOverlapPolicy({
        prevEntities: entities, nextEntities: [...entities, ...newClips], tracks, mode: overlapMode, changedIds: newIds,
      });
      setProjectHistoryState((prev) => ({ ...prev, entities: res.entities, tracks: res.tracks }));
    } else {
      setEntities(prev => [...prev, ...newClips]);
    }
    if (newIds.length > 0) {
      setSelectedEntityId(newIds[0]);
    }
    return newIds;
  }, [entities, tracks, setEntities, setProjectHistoryState, setSelectedEntityId]);
 
  // Copy the given clips (plus their descendants — a Cut deletes children
  // along with the parent, so they must travel with it) to the clipboard.
  // Returns how many clips were stored (0 = nothing to copy).
  const handleCopyClips = useCallback((clipIds) => {
    const ids = Array.isArray(clipIds) ? clipIds : (clipIds ? [clipIds] : []);
    return copyToClipboard(entities, ids);
  }, [entities]);
 
  // Paste the clipboard at the playhead: the group's left edge lands on the
  // playhead and every clip keeps its relative offset and its own track.
  // Overlaps with existing clips are left as-is (same as Duplicate).
  // Returns the new ids so the caller can select them.
  const handlePasteClips = useCallback(() => {
    const clips = getClipboardClips();
    if (clips.length === 0) return [];
    const newClips = buildPastedClips(clips, getPlaybackTime(), tracks.map((t) => t.id));
    if (newClips.length === 0) return [];
    const newIds = newClips.map((c) => c.id);
    const overlapMode = getClipOverlapMode();
    if (overlapMode !== 'allow') {
      const res = applyClipOverlapPolicy({
        prevEntities: entities, nextEntities: [...entities, ...newClips], tracks, mode: overlapMode, changedIds: newIds,
      });
      if (res.blocked) { showNotice(OVERLAP_BLOCKED_MESSAGE); return []; }
      setProjectHistoryState((prev) => ({ ...prev, entities: res.entities, tracks: res.tracks }));
      setSelectedEntityId(newIds[0]);
      return newIds;
    }
    setEntities((prev) => [...prev, ...newClips]);
    setSelectedEntityId(newIds[0]);
    return newIds;
  }, [entities, tracks, getPlaybackTime, setEntities, setProjectHistoryState, setSelectedEntityId]);
 
  // Split entity (or entities) at playhead
  const handleSplitEntity = useCallback((entityIdOrIds) => {
    const rawIds = Array.isArray(entityIdOrIds)
      ? entityIdOrIds
      : entityIdOrIds
        ? [entityIdOrIds]
        : selectedEntityId ? [selectedEntityId] : [];
    if (rawIds.length === 0) return;
 
    // Expand to include any child clips whose parent is being split
    const splitSet = new Set(rawIds);
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const e of entities) {
        if (!splitSet.has(e.id) && e.parentId && splitSet.has(e.parentId)) {
          splitSet.add(e.id);
          expanded = true;
        }
      }
    }
    const ids = Array.from(splitSet);
 
    const splitPoint = snapTimeToFrame(getPlaybackTime(), fps);
    // Only reject a cut that sits on (or within half a frame of) a clip edge.
    const edgeGuard = 0.5 / (Number(fps) > 0 ? Number(fps) : 30);
    let anySplit = false;
    const toAdd = [];
    const updatedMap = new Map();
    const parentPart2Map = new Map();
 
    ids.forEach(id => {
      const target = entities.find(e => e.id === id);
      if (!target) return;
      const start = target.startTime;
      const end = target.startTime + target.duration;
      if (splitPoint <= start + edgeGuard || splitPoint >= end - edgeGuard) return;
 
      anySplit = true;
      const part1Dur = splitPoint - start;
      // Part 2 starts at EXACTLY the number part 1 ends at (start + part1Dur,
      // the same expression the renderer evaluates), so there is no
      // floating-point sliver between the halves.
      const part2Start = start + part1Dur;
      const part2Dur = end - part2Start;
 
      // SubtitleTrack phrase times are entity-LOCAL (0 = this clip's start), so
      // each half needs its own phrases: the first keeps everything before the
      // cut, the second gets the rest re-based to its own 0. Copying the whole
      // list into both halves made the second half replay the subtitles from
      // the beginning.
      const subtitleTrack = target.components?.find(c => c.type === 'SubtitleTrack');
      const [subtitleFirst, subtitleSecond] = subtitleTrack
        ? splitSubtitleTrack(subtitleTrack, part1Dur)
        : [null, null];
 
      // part1Dur is a TIMELINE delta; scale by each component's own speed
      // to get the correct SOURCE-time mediaOffset for the second half.
      const part2Components = target.components?.map(c => {
        if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
          const origOffset = c.mediaOffset || 0;
          const speed = c.speed || 1;
          return { ...c, mediaOffset: computeTrimmedOffset(origOffset, part1Dur, speed) };
        }
        if (c.type === 'SubtitleTrack' && subtitleSecond) return subtitleSecond;
        return JSON.parse(JSON.stringify(c));
      }) || [];
 
      const [cuesFirst, cuesSecond] = target.cues ? splitCues(target.cues, part1Dur) : [];
      const part1 = { ...target, name: `${target.name}_001`, duration: part1Dur };
      if (cuesFirst) part1.cues = cuesFirst;
      if (subtitleFirst) {
        part1.components = target.components.map(c => (c.type === 'SubtitleTrack' ? subtitleFirst : c));
      }
      const newId = `go-${crypto.randomUUID()}`;
      parentPart2Map.set(target.id, newId);
      const part2 = {
        ...target,
        id: newId,
        name: `${target.name}_002`,
        startTime: part2Start,
        duration: part2Dur,
        components: part2Components,
        ...(cuesSecond ? { cues: cuesSecond } : {}),
      };
 
      updatedMap.set(target.id, part1);
      toAdd.push(part2);
    });
 
    // Fix up parentId on newly created part2 items if their parent was also split
    toAdd.forEach((item) => {
      if (item.parentId && parentPart2Map.has(item.parentId)) {
        item.parentId = parentPart2Map.get(item.parentId);
      }
    });
 
    if (!anySplit) return;
    setEntities(prev => prev.map(e => updatedMap.has(e.id) ? updatedMap.get(e.id) : e).concat(toAdd));
    if (toAdd.length > 0) {
      setSelectedEntityId(toAdd[0].id);
    }
  }, [entities, selectedEntityId, getPlaybackTime, setEntities, setSelectedEntityId, fps]);
 
  // Cut silence from a clip (or clips in a track), with ripple shift and video-audio sync
  const handleCutSilence = useCallback(({ targetType = 'clip', targetId, keptSegments, cutsByClipId, ripple = true }) => {
    if (!targetId) return;
 
    if (targetType === 'clip') {
      const target = entities.find((e) => e.id === targetId);
      if (!target) return;
 
      // Identify companion video/audio entities
      let primaryEntity = target;
      let childEntities = [];
 
      if (target.parentId) {
        const parent = entities.find((e) => e.id === target.parentId);
        if (parent && (parent.type === 'video' || parent.components?.some((c) => c.type === 'VideoRenderer'))) {
          primaryEntity = parent;
          childEntities = entities.filter((e) => e.parentId === parent.id);
        }
      } else {
        childEntities = entities.filter((e) => e.parentId === target.id);
      }
 
      const allGroupEntities = [primaryEntity, ...childEntities];
      const origStart = primaryEntity.startTime;
      const origDur = primaryEntity.duration;
 
      const segments = Array.isArray(keptSegments) ? keptSegments : [];
      if (segments.length === 0) {
        // Entire clip was silent -> remove all in group
        const groupIds = new Set(allGroupEntities.map((e) => e.id));
        setEntities((prev) => {
          let updated = prev.filter((e) => !groupIds.has(e.id));
          if (ripple) {
            const affectedTrackIds = new Set(allGroupEntities.map((e) => e.trackId));
            updated = updated.map((e) => {
              if (affectedTrackIds.has(e.trackId) && e.startTime >= origStart + origDur - 0.05) {
                return { ...e, startTime: Math.max(origStart, e.startTime - origDur) };
              }
              return e;
            });
          }
          return updated;
        });
        return;
      }
 
      // Generate replacement segments
      const toAdd = [];
      const updatedMap = new Map();
      let rippleAccumTime = 0;
 
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const segStartTime = ripple ? origStart + rippleAccumTime : origStart + seg.start;
        const segDur = seg.duration;
        rippleAccumTime += segDur;
 
        // Primary entity slice
        const isFirst = i === 0;
        const primaryId = isFirst ? primaryEntity.id : `go-${crypto.randomUUID()}`;
 
        const primaryComponents = primaryEntity.components?.map((c) => {
          if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
            const origOffset = c.mediaOffset || 0;
            const speed = c.speed || 1;
            return { ...c, mediaOffset: computeTrimmedOffset(origOffset, seg.start, speed) };
          }
          return JSON.parse(JSON.stringify(c));
        }) || [];
 
        const primarySlice = {
          ...primaryEntity,
          id: primaryId,
          name: isFirst ? primaryEntity.name : `${primaryEntity.name}_${String(i + 1).padStart(3, '0')}`,
          startTime: segStartTime,
          duration: segDur,
          components: primaryComponents,
          ...(primaryEntity.cues ? { cues: cropCues(primaryEntity.cues, seg.start, segDur) } : {}),
        };
 
        if (isFirst) {
          updatedMap.set(primaryEntity.id, primarySlice);
        } else {
          toAdd.push(primarySlice);
        }
 
        // Child entities slices (e.g. linked audio or callouts)
        for (const child of childEntities) {
          const childId = isFirst ? child.id : `go-${crypto.randomUUID()}`;
          const childComponents = child.components?.map((c) => {
            if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
              const origOffset = c.mediaOffset || 0;
              const speed = c.speed || 1;
              return { ...c, mediaOffset: computeTrimmedOffset(origOffset, seg.start, speed) };
            }
            return JSON.parse(JSON.stringify(c));
          }) || [];
 
          const childSlice = {
            ...child,
            id: childId,
            parentId: primaryId,
            name: isFirst ? child.name : `${child.name}_${String(i + 1).padStart(3, '0')}`,
            startTime: segStartTime,
            duration: segDur,
            components: childComponents,
            ...(child.cues ? { cues: cropCues(child.cues, seg.start, segDur) } : {}),
          };
 
          if (isFirst) {
            updatedMap.set(child.id, childSlice);
          } else {
            toAdd.push(childSlice);
          }
        }
      }
 
      const totalKept = segments.reduce((sum, s) => sum + s.duration, 0);
      const totalCut = Math.max(0, origDur - totalKept);
      const affectedTrackIds = new Set(allGroupEntities.map((e) => e.trackId));
      const groupIds = new Set(allGroupEntities.map((e) => e.id));
 
      setEntities((prev) => {
        const next = prev.map((e) => {
          if (updatedMap.has(e.id)) {
            return updatedMap.get(e.id);
          }
          if (ripple && totalCut > 0 && affectedTrackIds.has(e.trackId) && !groupIds.has(e.id)) {
            if (e.startTime >= origStart + origDur - 0.05) {
              return { ...e, startTime: Math.max(origStart + totalKept, e.startTime - totalCut) };
            }
          }
          return e;
        });
        return next.concat(toAdd);
      });
      return;
    }
 
    if (targetType === 'track') {
      const trackClips = entities
        .filter((e) => e.trackId === targetId && !e.parentId)
        .sort((a, b) => a.startTime - b.startTime);
 
      if (trackClips.length === 0) return;
 
      const clipMap = cutsByClipId instanceof Map ? cutsByClipId : new Map(Object.entries(cutsByClipId || {}));
      let currentEntities = [...entities];
 
      for (const clip of trackClips) {
        const segs = clipMap.get(clip.id);
        if (segs && Array.isArray(segs)) {
          // Re-query clip in currentEntities in case its startTime changed from previous ripple
          const liveClip = currentEntities.find((e) => e.id === clip.id);
          if (!liveClip) continue;
 
          // Apply cut to this single clip within currentEntities
          let childEntities = currentEntities.filter((e) => e.parentId === liveClip.id);
          const allGroup = [liveClip, ...childEntities];
          const origStart = liveClip.startTime;
          const origDur = liveClip.duration;
          const groupIds = new Set(allGroup.map((e) => e.id));
 
          if (segs.length === 0) {
            currentEntities = currentEntities.filter((e) => !groupIds.has(e.id));
            if (ripple) {
              const affTrackIds = new Set(allGroup.map((e) => e.trackId));
              currentEntities = currentEntities.map((e) => {
                if (affTrackIds.has(e.trackId) && e.startTime >= origStart + origDur - 0.05) {
                  return { ...e, startTime: Math.max(origStart, e.startTime - origDur) };
                }
                return e;
              });
            }
            continue;
          }
 
          const toAdd = [];
          const updatedMap = new Map();
          let accum = 0;
 
          for (let i = 0; i < segs.length; i++) {
            const seg = segs[i];
            const segStartTime = ripple ? origStart + accum : origStart + seg.start;
            const segDur = seg.duration;
            accum += segDur;
            const isFirst = i === 0;
            const primaryId = isFirst ? liveClip.id : `go-${crypto.randomUUID()}`;
 
            const compPrim = liveClip.components?.map((c) => {
              if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
                const origOffset = c.mediaOffset || 0;
                const speed = c.speed || 1;
                return { ...c, mediaOffset: computeTrimmedOffset(origOffset, seg.start, speed) };
              }
              return JSON.parse(JSON.stringify(c));
            }) || [];
 
            const pSlice = {
              ...liveClip,
              id: primaryId,
              name: isFirst ? liveClip.name : `${liveClip.name}_${String(i + 1).padStart(3, '0')}`,
              startTime: segStartTime,
              duration: segDur,
              components: compPrim,
              ...(liveClip.cues ? { cues: cropCues(liveClip.cues, seg.start, segDur) } : {}),
            };
 
            if (isFirst) updatedMap.set(liveClip.id, pSlice);
            else toAdd.push(pSlice);
 
            for (const ch of childEntities) {
              const chId = isFirst ? ch.id : `go-${crypto.randomUUID()}`;
              const compCh = ch.components?.map((c) => {
                if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
                  const origOffset = c.mediaOffset || 0;
                  const speed = c.speed || 1;
                  return { ...c, mediaOffset: computeTrimmedOffset(origOffset, seg.start, speed) };
                }
                return JSON.parse(JSON.stringify(c));
              }) || [];
 
              const chSlice = {
                ...ch,
                id: chId,
                parentId: primaryId,
                name: isFirst ? ch.name : `${ch.name}_${String(i + 1).padStart(3, '0')}`,
                startTime: segStartTime,
                duration: segDur,
                components: compCh,
                ...(ch.cues ? { cues: cropCues(ch.cues, seg.start, segDur) } : {}),
              };
 
              if (isFirst) updatedMap.set(ch.id, chSlice);
              else toAdd.push(chSlice);
            }
          }
 
          const totKept = segs.reduce((s, x) => s + x.duration, 0);
          const totCut = Math.max(0, origDur - totKept);
          const affTracks = new Set(allGroup.map((e) => e.trackId));
 
          currentEntities = currentEntities.map((e) => {
            if (updatedMap.has(e.id)) return updatedMap.get(e.id);
            if (ripple && totCut > 0 && affTracks.has(e.trackId) && !groupIds.has(e.id)) {
              if (e.startTime >= origStart + origDur - 0.05) {
                return { ...e, startTime: Math.max(origStart + totKept, e.startTime - totCut) };
              }
            }
            return e;
          }).concat(toAdd);
        }
      }
 
      setEntities(currentEntities);
    }
  }, [entities, setEntities]);

  // Create an Empty Clip — a Transform and nothing else.
  //
  // It used to ship with a ShapeRenderer (a white 140x140 rect), which meant
  // every "New Clip" arrived pre-loaded with a renderer the user then had to
  // delete before adding the one they actually wanted, and it drew a white box
  // in the preview. Empty means empty: `type: 'empty'` so no video/audio
  // meaning is implied either, and createGameObject() prepends the default
  // Transform because the component list has none.
  const handleAddEmptyClip = useCallback((targetTrackId = 'track-1', startTime) => {
    const playheadTime = getPlaybackTime();
    const newGO = createGameObject({
      name: 'New Clip',
      trackId: targetTrackId || 'track-1',
      startTime: startTime !== undefined ? startTime : playheadTime,
      duration: 5,
      type: 'empty',
      components: []
    });

    setEntities(prev => [...prev, newGO]);
    setSelectedEntityId(newGO.id);
  }, [getPlaybackTime]);
 
  // Add a TransitionClip on the cut between two back-to-back video clips.
  //
  // All of the "which cut, how long" logic is planTransitionPlacement in
  // engine/renderPipeline.js (a pure function, so the menu, the drop path and
  // this action cannot disagree, and it is checked by a Node script). This
  // function only feeds it the project state, then applies the result.
  //
  //   targetTrackId  track to look on; defaults to the selected clip's track,
  //                  then the first track that has a touching pair.
  //   referenceTime  picks the nearest cut when a track has several; defaults
  //                  to the playhead.
  //   options        { preset, duration } — preset id and requested length.
  //
  // Returns the new clip's id, or null when nothing was added. When nothing
  // can be added the user is told why (alert(), like the project's other
  // refusals) instead of the action silently doing nothing.
  const handleAddTransitionClip = useCallback((targetTrackId, referenceTime, options = {}) => {
    const at = Number.isFinite(referenceTime) ? referenceTime : getPlaybackTime();

    // { [clipId]: source file seconds }, so A's tail handle can be measured.
    const mediaDurations = buildMediaDurationsFromAssets(entities, mediaAssets);

    // Which track: explicit > selected clip's track > any track with a pair.
    const candidateTrackIds = [];
    if (targetTrackId) candidateTrackIds.push(targetTrackId);
    else {
      const selected = entities.find((e) => e.id === selectedEntityId);
      if (selected?.trackId) candidateTrackIds.push(selected.trackId);
      for (const t of tracks) if (!candidateTrackIds.includes(t.id)) candidateTrackIds.push(t.id);
    }

    let plan = null;
    let firstFailure = null;
    for (const trackId of candidateTrackIds) {
      const track = tracks.find((t) => t.id === trackId);
      if (track?.locked) continue;
      const attempt = planTransitionPlacement({
        entities,
        trackId,
        referenceTime: at,
        duration: options.duration ?? TRANSITION_DEFAULT_DURATION,
        mediaDurations,
      });
      if (attempt.ok) { plan = attempt; break; }
      // Report the most useful reason: "already has one" beats "no pair".
      if (!firstFailure || attempt.reason === 'already-has-transition') firstFailure = attempt;
    }

    if (!plan) {
      showNotice(firstFailure?.message
        || 'A transition needs two video clips that touch on the same track. Place the clips back to back first.');
      return null;
    }

    const clip = createTransitionClipEntity({
      name: 'Transition',
      trackId: plan.trackId,
      startTime: plan.startTime,
      duration: plan.duration,
      preset: options.preset,
    });
    setEntities((prev) => [...prev, clip]);
    setSelectedEntityId(clip.id);

    // Tell the user when we had to shorten it, or when there is nothing to
    // borrow, so a 0.4s transition never looks like a bug.
    if (plan.noHandles) {
      showNotice('Added a short transition. These clips have no spare footage past their cut, so each side will hold its first/last frame during the blend.');
    } else if (plan.clamped) {
      showNotice(`Transition shortened to ${plan.duration.toFixed(2)}s, the most the spare footage around this cut allows.`);
    }
    return clip.id;
  }, [entities, tracks, mediaAssets, selectedEntityId, setEntities, setSelectedEntityId, getPlaybackTime]);

  // Attach a script to an entity (Add Component click, or dropping a script
  // card from the Project panel onto a timeline clip / the Inspector).
  const handleAttachScriptToEntity = useCallback((entityId, scriptId) => {
    const scriptDef = scripts.find(s => s.id === scriptId);
    const target = entities.find(e => e.id === entityId);
    if (!scriptDef || !target) return;
    const newComp = buildScriptComponent(scriptDef);
    setEntities(prev => prev.map(e => e.id === entityId
      ? { ...e, components: [...(e.components || []), newComp] }
      : e
    ));
  }, [entities, scripts, setEntities]);
 
  // Add Prefab to Timeline. Handles BOTH prefab shapes:
  //  - Legacy flat prefabs (a `components` snapshot of one entity) — a
  //    single independent clip.
  //  - Nested prefabs (`entities`: a root + children snapshot, saved by
  //    older builds) — every snapshot is instantiated as its own
  //    INDEPENDENT clip with a fresh id: the root lands on targetTrackId
  //    at the placement time, each additional snapshot keeps its saved
  //    track (when it still exists) and its saved time offset from the
  //    root. No parent/child relationship is created.
  const handleAddPrefabToTimeline = (prefab, targetTrackId = 'track-1', startTime = getPlaybackTime()) => {
    const snapshots = Array.isArray(prefab.entities) && prefab.entities.length > 0
      ? prefab.entities
      : null;
 
    const prefabInstanceId = `pinst-${crypto.randomUUID()}`;
 
    if (!snapshots) {
      const newGO = createGameObject({
        name: prefab.name.replace(/\.prefab(\.json)?$/i, ''),
        trackId: targetTrackId,
        startTime: startTime ?? getPlaybackTime(),
        duration: 5,
        type: prefab.type || 'text',
        components: JSON.parse(JSON.stringify(prefab.components || [])),
        prefabAssetId: prefab.id,
        prefabInstanceId,
        prefabSourceSnapId: prefab.rootId || 'root',
      });
      setEntities(prev => [...prev, newGO]);
      setSelectedEntityId(newGO.id);
      return;
    }
 
    const snapRoot = snapshots.find((e) => e.id === prefab.rootId) || snapshots[0];
    if (!snapRoot) return;
    const start = startTime ?? getPlaybackTime();
    const rootStart = snapRoot.startTime ?? 0;
    const trackIds = new Set((tracks || []).map((t) => t.id));
 
    const oldToNew = new Map();
    snapshots.forEach((snap) => {
      oldToNew.set(snap.id, `go-${crypto.randomUUID()}`);
    });
 
    const newClips = snapshots.map((snap) => {
      const isSnapRoot = snap.id === snapRoot.id;
      const trackId = isSnapRoot
        ? targetTrackId
        : (trackIds.has(snap.trackId) ? snap.trackId : targetTrackId);
      const mappedParentId = snap.parentId ? (oldToNew.get(snap.parentId) || null) : null;
      const { linkGroupId: _linkGroupId, parentId: _parentId, ...rest } = snap;
      return {
        ...rest,
        id: oldToNew.get(snap.id),
        prefabAssetId: prefab.id,
        prefabInstanceId,
        prefabSourceSnapId: snap.id,
        trackId,
        parentId: isSnapRoot ? null : mappedParentId,
        startTime: isSnapRoot
          ? Math.max(0, start)
          : Math.max(0, start + ((snap.startTime ?? rootStart) - rootStart)),
        duration: snap.duration ?? 5,
        components: snap.components
          ? JSON.parse(JSON.stringify(snap.components))
          : [],
      };
    });
 
    // If the prefab has embeddedScripts that are missing from the project, auto-restore them!
    const missingScripts = (prefab.embeddedScripts || []).filter(
      (es) => !scripts.some((s) => s.id === es.id || s.name === es.name)
    );
 
    if (missingScripts.length > 0 && setProjectHistoryState) {
      const newScriptsToAdd = missingScripts.map((es) => ({
        id: es.id || `script-${crypto.randomUUID()}`,
        name: es.name,
        description: es.description || `Auto-imported from ${prefab.name}`,
        code: es.code || '',
      }));
      setProjectHistoryState((prev) => ({
        ...prev,
        scripts: [...(prev.scripts || []), ...newScriptsToAdd],
        entities: [...(prev.entities || []), ...newClips],
      }));
      setSelectedEntityId(newClips[0]?.id || null);
      return;
    }
 
    setEntities(prev => [...prev, ...newClips]);
    setSelectedEntityId(newClips[0]?.id || null);
  };
 
  // Detach / Unpack Prefab: breaks the link to the prefab asset, turning it into regular clips
  const handleDetachPrefab = useCallback((entityId) => {
    if (!entityId) return;
    setEntities((prev) => {
      const target = prev.find((e) => e.id === entityId);
      if (!target) return prev;
      const instId = target.prefabInstanceId;
      return prev.map((e) => {
        if ((instId && e.prefabInstanceId === instId) || e.id === entityId) {
          const { prefabAssetId: _pa, prefabInstanceId: _pi, prefabSourceSnapId: _ps, ...rest } = e;
          return rest;
        }
        return e;
      });
    });
  }, [setEntities]);
 
  // Revert timeline instance to original prefab snapshot values
  const handleRevertToPrefab = useCallback((entityId) => {
    if (!entityId) return;
    const target = entities.find((e) => e.id === entityId);
    if (!target || !target.prefabAssetId) return;
    const prefab = prefabs.find((p) => p.id === target.prefabAssetId);
    if (!prefab) return;
 
    const snapshots = Array.isArray(prefab.entities) && prefab.entities.length > 0
      ? prefab.entities
      : [{ id: prefab.rootId || 'root', name: prefab.name.replace(/\.prefab(\.json)?$/i, ''), components: prefab.components || [] }];
 
    const snapRoot = snapshots.find((e) => e.id === prefab.rootId) || snapshots[0];
    const instId = target.prefabInstanceId;
 
    setEntities((prev) => {
      return prev.map((e) => {
        if (instId ? e.prefabInstanceId === instId : e.id === entityId) {
          const snap = snapshots.find((s) => s.id === e.prefabSourceSnapId) ||
            (e.id === target.id ? snapRoot : null);
          if (snap) {
            return {
              ...e,
              name: snap.name || e.name,
              duration: snap.duration ?? e.duration,
              components: JSON.parse(JSON.stringify(snap.components || [])),
            };
          }
        }
        return e;
      });
    });
  }, [entities, prefabs, setEntities]);
 
  // Apply timeline instance changes back to the source Prefab asset
  const handleApplyToPrefab = useCallback(async (entityId) => {
    if (!entityId || !handleUpdatePrefab) return;
    const target = entities.find((e) => e.id === entityId);
    if (!target || !target.prefabAssetId) return;
    const prefab = prefabs.find((p) => p.id === target.prefabAssetId);
    if (!prefab) return;
 
    const instId = target.prefabInstanceId;
    const instanceClips = instId
      ? entities.filter((e) => e.prefabInstanceId === instId)
      : [target];
 
    // Find the root clip of this instance group
    const rootClip = instanceClips.find((e) => !e.parentId) || target;
    const rootStartTime = rootClip.startTime || 0;
 
    // Map clip.id to snapId to preserve existing snapshot IDs
    const clipIdToSnapId = new Map();
    instanceClips.forEach((obj) => {
      const snapId = obj.prefabSourceSnapId || obj.id;
      clipIdToSnapId.set(obj.id, snapId);
    });
 
    const rootSnapId = clipIdToSnapId.get(rootClip.id);
 
    // Snapshot each object in the instance group, normalizing relative start times
    const updatedSnapshots = instanceClips.map((obj) => {
      const clone = JSON.parse(JSON.stringify(obj));
      const snapId = clipIdToSnapId.get(obj.id);
      clone.id = snapId;
      if (obj.id === rootClip.id || !obj.parentId) {
        clone.parentId = null;
      } else {
        clone.parentId = clipIdToSnapId.get(obj.parentId) || null;
      }
      clone.startTime = Math.max(0, (obj.startTime || 0) - rootStartTime);
      delete clone.prefabAssetId;
      delete clone.prefabInstanceId;
      delete clone.prefabSourceSnapId;
      return clone;
    });
 
    const maxDuration = Math.max(
      ...updatedSnapshots.map((s) => (s.startTime || 0) + (s.duration || 0)),
    );
 
    // Extract any scripts referenced
    const usedScriptIds = new Set();
    updatedSnapshots.forEach((snap) => {
      (snap.components || []).forEach((c) => {
        if (isScriptComponent(c) && c.scriptId) {
          usedScriptIds.add(c.scriptId);
        }
      });
    });
    const embeddedScripts = (scripts || [])
      .filter((s) => usedScriptIds.has(s.id))
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description || '',
        code: s.code || '',
      }));
 
    const updatedData = {
      rootId: rootSnapId,
      entities: updatedSnapshots,
      components: rootClip.components ? JSON.parse(JSON.stringify(rootClip.components)) : [],
      duration: maxDuration,
      embeddedScripts,
    };
 
    await handleUpdatePrefab(prefab.id, updatedData);
 
    // Sync all instances of this prefab on the timeline so they receive the applied changes!
    setEntities((prev) => syncPrefabInstances(prev, prefab.id, updatedSnapshots, rootSnapId));
  }, [entities, prefabs, scripts, handleUpdatePrefab, setEntities]);
 
  // Add Media to Timeline. When placing a video asset, split into Video and Audio clips,
  // where the Audio clip is always parented to the Video clip.
  const handleAddMediaToTimeline = (asset, targetTrackId = 'track-3', startTime = getPlaybackTime()) => {
    const clipName = asset.name.replace(/\.[^.]+$/, '');
    const duration = asset.duration || 8;
    const finalStartTime = startTime ?? getPlaybackTime();
 
    if (asset.type === 'image') {
      // Start at natural size, shrunk to fit 1280x720; scale with the gizmo.
      const w = asset.width || 640;
      const h = asset.height || 360;
      const fit = Math.min(1, 1280 / w, 720 / h);
      const imageGO = createGameObject({
        name: clipName,
        trackId: targetTrackId,
        startTime: finalStartTime,
        duration,
        type: 'image',
        src: asset.url,
        components: [
          createDefaultTransform({ x: 0, y: 0 }),
          { type: 'ImageRenderer', src: asset.url, width: Math.round(w * fit), height: Math.round(h * fit) },
        ],
      });
      setEntities((prev) => [...prev, imageGO]);
      setSelectedEntityId(imageGO.id);
      return;
    }

    if (asset.type !== 'audio') {
      const targetIdx = tracks.findIndex((t) => t.id === targetTrackId);
      let audioTrackId = targetTrackId;
      let newTracks = null;
      if (targetIdx >= 0 && targetIdx + 1 < tracks.length) {
        audioTrackId = tracks[targetIdx + 1].id;
      } else if (targetIdx >= 0) {
        // `track-${count + 1}` collided with an existing id once a track had
        // been deleted (two tracks, one id): always a fresh unique id.
        const extraTrack = createLayerTrack(tracks);
        audioTrackId = extraTrack.id;
        newTracks = [...tracks, extraTrack];
      }
 
      const videoGO = createGameObject({
        name: clipName,
        trackId: targetTrackId,
        startTime: finalStartTime,
        duration,
        type: 'video',
        src: asset.url,
        components: [
          createDefaultTransform({ x: 0, y: 0 }),
          {
            type: 'VideoRenderer',
            src: asset.url,
            volume: 0, // Video sound is owned by the child AudioSource clip
            speed: 1,
            mediaOffset: 0,
          },
        ],
      });
 
      const audioGO = createGameObject({
        name: `${clipName} (Audio)`,
        trackId: audioTrackId,
        startTime: finalStartTime,
        duration,
        type: 'audio',
        src: asset.url,
        parentId: videoGO.id, // Audio is ALWAYS child of video
        components: [
          createDefaultTransform({ x: 0, y: 0 }),
          {
            type: 'AudioSource',
            src: asset.url,
            volume: 1,
            speed: 1,
            mediaOffset: 0,
          },
        ],
      });
 
      if (newTracks) {
        setProjectHistoryState((prev) => ({
          ...prev,
          tracks: newTracks,
          entities: [...prev.entities, videoGO, audioGO],
        }));
      } else {
        setEntities((prev) => [...prev, videoGO, audioGO]);
      }
      setSelectedEntityId(videoGO.id);
      return;
    }
 
    // Pure audio clips are a single entity
    const newGO = createGameObject({
      name: clipName,
      trackId: targetTrackId || 'track-3',
      startTime: finalStartTime,
      duration,
      type: 'audio',
      src: asset.url,
      components: [
        createDefaultTransform({ x: 0, y: 0 }),
        {
          type: 'AudioSource',
          src: asset.url,
          volume: 1,
          speed: 1,
          mediaOffset: 0,
        },
      ],
    });
    setEntities((prev) => [...prev, newGO]);
    setSelectedEntityId(newGO.id);
    return newGO.id;
  };
 
  // Explicitly split an existing video clip into Video and Audio clips (with Audio as child)
  const handleSplitVideoAndAudio = useCallback((videoEntityId) => {
    const video = entities.find((e) => e.id === videoEntityId);
    if (!video) return;
 
    const videoComp = video.components?.find((c) => c.type === 'VideoRenderer');
    const src = videoComp?.src || video.src;
    if (!src) return;
 
    const existingAudioChild = entities.find(
      (e) => e.parentId === video.id && (e.type === 'audio' || e.components?.some((c) => c.type === 'AudioSource'))
    );
    if (existingAudioChild) return;
 
    const targetIdx = tracks.findIndex((t) => t.id === video.trackId);
    let audioTrackId = video.trackId;
    let newTracks = null;
    if (targetIdx >= 0 && targetIdx + 1 < tracks.length) {
      audioTrackId = tracks[targetIdx + 1].id;
    } else if (targetIdx >= 0) {
      const extraTrack = createLayerTrack(tracks);
      audioTrackId = extraTrack.id;
      newTracks = [...tracks, extraTrack];
    }
 
    const audioGO = createGameObject({
      name: `${video.name} (Audio)`,
      trackId: audioTrackId,
      startTime: video.startTime,
      duration: video.duration,
      type: 'audio',
      src,
      parentId: video.id,
      components: [
        createDefaultTransform({ x: 0, y: 0 }),
        {
          type: 'AudioSource',
          src,
          volume: 1,
          speed: videoComp?.speed || 1,
          mediaOffset: videoComp?.mediaOffset || 0,
        },
      ],
    });
 
    const updatedVideoComponents = (video.components || []).map((c) =>
      c.type === 'VideoRenderer' ? { ...c, volume: 0 } : c
    );
 
    if (newTracks) {
      setProjectHistoryState((prev) => ({
        ...prev,
        tracks: newTracks,
        entities: prev.entities.map((e) => (e.id === video.id ? { ...e, components: updatedVideoComponents } : e)).concat(audioGO),
      }));
    } else {
      setEntities((prev) =>
        prev.map((e) => (e.id === video.id ? { ...e, components: updatedVideoComponents } : e)).concat(audioGO)
      );
    }
  }, [entities, tracks, setEntities, setProjectHistoryState]);
 
  // Drag-and-Drop from Project Panel onto a Timeline Track. Accepts either
  // an itemId (looked up in the live lists) or the full itemData object
  // (used by OS-file drops, where the asset was just created in the same
  // tick and hasn't flushed into state yet). Every drop spawns independent
  // flat clips on the target track.
  const handleDropItemOnTrack = ({ itemType, itemId, itemData, targetTrackId, startTime }) => {
    if (itemType === 'prefab') {
      const prefab = prefabs.find(p => p.id === itemId) || itemData;
      if (prefab) handleAddPrefabToTimeline(prefab, targetTrackId, startTime);
    } else if (itemType === 'media') {
      const asset = mediaAssets.find(m => m.id === itemId) || itemData;
      if (asset) handleAddMediaToTimeline(asset, targetTrackId, startTime);
    } else if (itemType === 'script') {
      // Prefer the live script (current code) over the drag payload's
      // snapshot; fall back to the payload for scripts that aren't in this
      // project's list yet (e.g. dragged in from the shared library).
      const live = scripts.find(s => s.id === itemId);
      const script = live || (itemData && itemData.id && typeof itemData.code === 'string' ? itemData : null);
      if (script) {
        // ONE script component type — the runtime dispatches per the
        // script's detected kind (motion / react / canvas). Motion scripts
        // get a shape fallback to animate; react/canvas scripts render
        // their own visual output.
        const kind = detectScriptKind(script.code || '');
        // IMPORTANT: build the component exactly like Add Component does
        // (buildScriptComponent seeds every prop with its declared default).
        // A bare `props: {}` made scripts read undefined props -> runtime
        // errors, or silently render nothing.
        const components = [
          createDefaultTransform({ x: 0, y: 0 }),
          buildScriptComponent(script),
        ];
        if (kind === 'motion') {
          components.push({
            type: 'ShapeRenderer',
            shapeType: 'rounded-rect',
            width: 140,
            height: 140,
            color: '#3b82f6',
            strokeColor: '#60a5fa',
            strokeWidth: 2,
            borderRadius: 12
          });
        }
        const newGO = createGameObject({
          name: `${(script.name || 'Script').replace(/\.[^.]+$/, '')} Clip`,
          trackId: targetTrackId || 'track-1',
          startTime: startTime ?? getPlaybackTime(),
          duration: 5,
          // Same clip type as the manual flow (empty clip + Add Component)
          // for react/canvas scripts; motion keeps its shape clip.
          type: kind === 'motion' ? 'shape' : 'empty',
          components
        });
        setEntities(prev => [...prev, newGO]);
        setSelectedEntityId(newGO.id);
      }
    }
  };
 
  // Track management
  const handleAddTrack = () => {
    setTracks((prev) => [...prev, createLayerTrack(prev)]);
  };

  // Insert an empty track directly above or below another one.
  const handleInsertTrack = useCallback((anchorTrackId, where = 'below') => {
    setTracks((prev) => insertTrack(prev, createLayerTrack(prev), anchorTrackId, where));
  }, [setTracks]);
 
  // Coalesced for the same reason as handleUpdateEntity — track volume
  // sliders etc. fire continuously while dragging.
  const handleUpdateTrack = useCallback((trackId, updates) => {
    setTracks(prev => prev.map(t => t.id === trackId ? { ...t, ...updates } : t), { coalesce: `track:${trackId}` });
  }, [setTracks]);
 
  // Delete track and all clips on it
  const handleDeleteTrack = useCallback((trackId) => {
    if (tracks.length <= 1) return;
    setTracks(prev => prev.filter(t => t.id !== trackId));
    setEntities(prev => prev.filter(e => e.trackId !== trackId));
  }, [tracks.length, setTracks, setEntities]);
 
  return {
    handleUpdateEntity,
    handleUpdateClips,
    handleDuplicateClips,
    handleCopyClips,
    handlePasteClips,
    handleDeleteEntity,
    handleRippleTrimToPlayhead,
    handleSplitEntity,
    handleCutSilence,
    handleAddEmptyClip,
    handleAddTransitionClip,
    handleAddPrefabToTimeline,
    handleAddMediaToTimeline,
    handleSplitVideoAndAudio,
    handleDropItemOnTrack,
    handleAttachScriptToEntity,
    handleAddTrack,
    handleInsertTrack,
    handleUpdateTrack,
    handleDeleteTrack,
    handleDetachPrefab,
    handleRevertToPrefab,
    handleApplyToPrefab,
  };
}