import { useState, useEffect, useRef } from 'react';
import {
  saveMediaFileToFolder,
  deleteMediaFileFromFolder,
  moveMediaFileOnDisk,
} from '../services/projectFileSystem';
import { probeFileDuration, MEDIA_FALLBACK_DURATION, detectMediaKind, probeImageSize } from '../services/mediaImport';
import { safeFileName } from '../utils/mediaNames';
import { showNotice } from '../utils/notice';
import {
  setPeakProjectDirectory,
  setMediaAssetsSource,
  ensurePeaksForAssets,
  enqueuePeakGeneration,
  resetPeakStatusForAsset,
  deletePeaksForAsset,
} from '../services/peakCache';

/** URL that streams a file from disk (desktop app only). */
async function fileUrl(path) {
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return convertFileSrc(path);
}

/** Releases a blob URL; Tauri's asset:// URLs are not owned by the browser. */
function revokeBlobUrl(url) {
  if (typeof url === 'string' && url.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Already revoked, or not a real blob URL.
    }
  }
}
 
/**
 * useMediaAssets — the media-asset library (state + import/remove logic).
 *
 * Owns `mediaAssets` and the handlers that mutate it:
 *   - handleAddMediaAsset: prepends an asset (and, when imported via the
 *     file picker with `originalFile`, persists it into the project's
 *     media/ folder on disk)
 *   - handleRemoveMediaAsset: drops an asset from the library
 *   - handleMoveMediaAsset: reassigns an asset's folder (folder tree drag)
 *   - handleReplaceMediaAsset: swaps the underlying file of an asset
 *     WITHOUT changing its id (so timeline references keep working); only
 *     url/size/duration/type update, and the on-disk copy in media/ is
 *     overwritten in place when a project folder is attached
 *
 * Extracted out of App.jsx during the shell split. Deliberately separate
 * from useProjectStore (entities/tracks/scripts/prefabs): mediaAssets is
 * OUT of the undo scope by design (asset imports are non-undoable
 * housekeeping, matching how most editors treat media), so it doesn't live
 * in the same useUndoableState history stack and doesn't belong in the
 * store that owns undo.
 *
 * `projectFolderHandle` is injected as a hook param (the shell owns that
 * state) purely so handleAddMediaAsset can still persist imported files
 * next to the project. The full `setMediaAssets` is returned because the
 * project-swap load paths (in useProjectStore) and the Project-JSON apply
 * replace the whole list at once.
 *
 * Tauri note: after persisting an imported file into media/, the asset's
 * URL is re-pointed at the on-disk copy via convertFileSrc (HTTP Range
 * streaming instead of holding the whole file in memory as a blob), and
 * the temporary blob URL used to probe it is revoked. saveMediaFileToFolder
 * returns the saved absolute path (and final name) so this works even when the imported
 * file was never readable as a blob.
 */
export function useMediaAssets({ projectFolderHandle, onReconcileAssetUrl } = {}) {
  const [mediaAssets, setMediaAssets] = useState([]);

  // The peak cache resolves assets out of the live library (by id and by
  // url) and needs to know which project's `.cache/peaks` it is reading and
  // writing. Keep both in sync here rather than threading handles through
  // every caller.
  const mediaAssetsRef = useRef(mediaAssets);

  useEffect(() => {
    mediaAssetsRef.current = mediaAssets;
  }, [mediaAssets]);

  useEffect(() => {
    setMediaAssetsSource(() => mediaAssetsRef.current);
  }, []);

  useEffect(() => {
    setPeakProjectDirectory(projectFolderHandle);
  }, [projectFolderHandle]);

  // Fill in missing peak files in the background whenever the library or the
  // open project changes. enqueuePeakGeneration is idempotent and a no-op
  // outside Tauri, and this only ever produces status + files — the timeline
  // keeps drawing through the old path until peaks are actually ready.
  useEffect(() => {
    ensurePeaksForAssets(mediaAssets);
  }, [mediaAssets, projectFolderHandle]);
 
  // Upload Media File
  // Returns the FINAL resolved URL for the saved asset — the disk URL if
  // a save happened, otherwise the original asset.url unchanged. Callers
  // that create a timeline clip right after adding an asset (e.g. voice
  // recording's stop handler) MUST use this return value for the clip's
  // src, not the asset object they originally passed in — see the long
  // comment below for why using the stale object silently breaks
  // playback after a reload.
  const handleAddMediaAsset = async (asset, originalFile = null) => {
    setMediaAssets(prev => [asset, ...prev]);
    if (!projectFolderHandle || !originalFile) return asset.url;

    let saved;
    try {
      saved = await saveMediaFileToFolder(projectFolderHandle, originalFile, asset.folder || null);
    } catch (err) {
      console.error('Could not copy media into the project:', err);
      showNotice(`"${asset.name}" could not be copied into the project folder. It will be missing after a restart. (${err?.message || err})`, { durationMs: 9000 });
      return asset.url;
    }
    if (!saved) return asset.url;

    // The same file is in this folder already: keep the one library entry.
    const existing = saved.reused
      ? mediaAssetsRef.current.find((a) => a.id !== asset.id && a.name === saved.name && (a.folder || null) === (asset.folder || null))
      : null;
    if (existing) {
      setMediaAssets((prev) => prev.filter((a) => a.id !== asset.id));
      onReconcileAssetUrl?.(asset.url, existing.url);
      return existing.url;
    }

    // Tauri: swap the in-memory blob for a streamed URL of the copy now
    // sitting in media/, and free the blob (it was only for probing).
    const diskUrl = saved.path ? await fileUrl(saved.path) : asset.url;
    const diskAsset = { ...asset, name: saved.name, url: diskUrl, ...(saved.path ? { path: saved.path } : {}) };
    setMediaAssets(prev => prev.map(a => a.id === asset.id ? { ...a, name: diskAsset.name, url: diskUrl, ...(saved.path ? { path: saved.path } : {}) } : a));
    // Now that the file is on disk with a real path, background peak
    // generation can actually run for it.
    if (saved.path) enqueuePeakGeneration(diskAsset);
    // For callers that already made a clip from `asset` (a drop on the
    // timeline): re-point it, in the undo history too. Callers that place the
    // clip afterwards (voice recording) use the returned URL instead.
    onReconcileAssetUrl?.(asset.url, diskUrl);
    return diskUrl;
  };
 
  const handleRemoveMediaAsset = async (assetId) => {
    const asset = mediaAssets.find((a) => a.id === assetId);
    setMediaAssets((prev) => prev.filter((a) => a.id !== assetId));
    // The asset is gone from every consumer; free its blob-backed object URL.
    revokeBlobUrl(asset?.url);
    // Another library entry may still use the same file.
    const isShared = asset?.path && mediaAssets.some((a) => a.id !== assetId && a.path === asset.path);
    if (projectFolderHandle && asset && !isShared) {
      // Delete the generated peak file first, while the media file is still
      // on disk for the size/mtime-based name to resolve.
      await deletePeaksForAsset(asset);
      await deleteMediaFileFromFolder(
        projectFolderHandle,
        asset.name,
        asset.folder || null,
        asset.path || null
      ).catch((err) => {
        console.warn('Could not delete media file from disk:', err);
      });
    }
  };
 
  // Move or rename an asset's file and keep every clip that plays it connected.
  const relocateMediaAsset = async (assetId, { folder, name }) => {
    const asset = mediaAssets.find((a) => a.id === assetId);
    if (!asset) return;
    const patch = (fields) => setMediaAssets((prev) => prev.map((a) => (a.id === assetId ? { ...a, ...fields } : a)));
    patch({ folder, name });
    if (!projectFolderHandle) return;
    try {
      const moved = await moveMediaFileOnDisk(
        projectFolderHandle, asset.name, asset.folder || null, folder, asset.path || null, name,
      );
      if (!moved) return;
      const url = moved.path ? await fileUrl(moved.path) : asset.url;
      patch({ name: moved.name, url, ...(moved.path ? { path: moved.path } : {}) });
      onReconcileAssetUrl?.(asset.url, url);
    } catch (err) {
      console.error('Could not move media file:', err);
      patch({ folder: asset.folder || null, name: asset.name });
      showNotice(`"${asset.name}" could not be moved: ${err?.message || err}`, { durationMs: 6000 });
    }
  };

  // Reassign an asset's folder (null = root media folder). Used by the
  // Project panel folder drag-and-drop.
  const handleMoveMediaAsset = (assetId, targetFolderName) => {
    const asset = mediaAssets.find((a) => a.id === assetId);
    return asset ? relocateMediaAsset(assetId, { folder: targetFolderName || null, name: asset.name }) : undefined;
  };

  // Rename the file too, or the old name comes back when the project is
  // reopened. The extension stays: it says what kind of file it is.
  const handleRenameMediaAsset = (assetId, newName) => {
    const asset = mediaAssets.find((a) => a.id === assetId);
    if (!asset) return undefined;
    const ext = /\.[^.]+$/.exec(asset.name)?.[0] || '';
    const typed = safeFileName(newName);
    const stem = ext && typed.toLowerCase().endsWith(ext.toLowerCase()) ? typed.slice(0, -ext.length) : typed;
    const name = `${stem}${ext}`;
    if (!stem || name === asset.name) return undefined;
    return relocateMediaAsset(assetId, { folder: asset.folder || null, name });
  };
 
  // Replace the underlying file of an existing asset. The id is preserved
  // (the whole codebase locates assets by id, so anything referencing this
  // asset keeps working without re-linking); only url/size/duration/type
  // change. Cross-type replace (video → audio) is allowed and flagged — it
  // may desync consumers that assumed a stable type.
  const handleReplaceMediaAsset = async (assetId, newFile) => {
    const asset = mediaAssets.find(a => a.id === assetId);
    if (!asset || !newFile) return;
    // FIXED — same MIME-only detection bug as mediaImport.js: relying
    // solely on newFile.type mis-detects (or, in importMediaFiles' case,
    // outright rejects) files like .wav when the platform doesn't report
    // a MIME type. detectMediaKind falls back to the extension.
    const kind = detectMediaKind(newFile) || 'audio';
 
    const replacementUrl = URL.createObjectURL(newFile);
    const imageSize = kind === 'image' ? await probeImageSize(replacementUrl) : null;
    const duration = imageSize
      ? MEDIA_FALLBACK_DURATION.image
      : (await probeFileDuration(newFile, kind === 'video')) || MEDIA_FALLBACK_DURATION[kind];
    setMediaAssets(prev => prev.map(a => a.id === assetId ? {
      ...a,
      url: replacementUrl,
      size: newFile.size,
      duration,
      type: kind,
      ...imageSize,
    } : a));
    // The previous file's blob URL is no longer displayed. Defer the revoke so
    // React has committed the replacement before the old URL goes away.
    setTimeout(() => revokeBlobUrl(asset.url), 1000);
 
    // Persist the replacement over the SAME on-disk location (keep the
    // asset's existing filename) so paths already referencing it stay
    // valid — saveMediaFileToFolder takes an explicit target name.
    if (projectFolderHandle) {
      const saved = await saveMediaFileToFolder(projectFolderHandle, newFile, asset.folder || null, asset.name).catch((err) => {
        showNotice(`"${asset.name}" could not be replaced on disk: ${err?.message || err}`, { durationMs: 6000 });
        return null;
      });
      if (saved?.path) {
        const replaced = { ...asset, type: kind, ...imageSize, duration, size: newFile.size, url: await fileUrl(saved.path), path: saved.path };
        setMediaAssets(prev => prev.map(a => a.id === assetId ? replaced : a));
        // The temporary blob URL is replaced by the asset:// URL above.
        setTimeout(() => revokeBlobUrl(replacementUrl), 1000);
        // The bytes changed, so the asset's old peak file no longer applies;
        // forget its status and queue a fresh generation for the new file.
        resetPeakStatusForAsset(assetId);
        enqueuePeakGeneration(replaced);
      }
    }
  };
 
  return {
    mediaAssets,
    setMediaAssets,
    handleAddMediaAsset,
    handleRemoveMediaAsset,
    handleMoveMediaAsset,
    handleRenameMediaAsset,
    handleReplaceMediaAsset,
  };
}