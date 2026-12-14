import { renderEditorFrame } from './aiBridgeService';
import { isTauri } from './tauriFsAdapter';
import { showNotice } from '../utils/notice';
import {
  THUMBNAIL_WIDTH,
  THUMBNAIL_HEIGHT,
  thumbnailSourceRect,
  encodeUnderLimit,
} from '../utils/thumbnailFit';

/**
 * Captures the actual composited screen frame at the current playhead time
 * and saves it as a PNG image file.
 */
export async function captureAndExportScreenPng({
  time = 0,
  entities = [],
  tracks = [],
  scripts = [],
  resolution = { width: 1920, height: 1080 },
  mediaAssets = [],
  projectName = 'snapshot',
}) {
  try {
    showNotice('Capturing full-resolution frame...');
    const result = await renderEditorFrame({
      time,
      entities,
      tracks,
      scripts,
      resolution,
      mediaAssets,
      maxLongSide: 0, // Full resolution (unscaled)
    });

    if (!result || !result.pngBase64) {
      throw new Error('Frame capture returned empty image data.');
    }

    const { width, height, pngBase64 } = result;
    const timeFormatted = time.toFixed(2).replace('.', '_');
    const safeProject = String(projectName || 'frame').replace(/[^a-zA-Z0-9_-]/g, '_');
    const defaultFilename = `${safeProject}_${timeFormatted}s_${width}x${height}.png`;

    // 1. In Tauri environment, attempt to use native save dialog
    if (isTauri()) {
      try {
        const dialog = await import('@tauri-apps/plugin-dialog');
        const fs = await import('@tauri-apps/plugin-fs');
        const savePath = await dialog.save({
          defaultPath: defaultFilename,
          filters: [{ name: 'PNG Image', extensions: ['png'] }],
        });

        if (savePath) {
          const binary = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));
          await fs.writeFile(savePath, binary);
          showNotice(`✓ Frame saved to ${savePath} (${width}x${height})`);
          return { success: true, path: savePath, width, height };
        }
        return { success: false, cancelled: true };
      } catch (tauriErr) {
        console.warn('Native dialog failed, falling back to browser download:', tauriErr);
      }
    }

    // 2. Browser fallback: trigger automatic download via anchor element
    const binary = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));
    const blob = new Blob([binary], { type: 'image/png' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = defaultFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showNotice(`✓ Frame downloaded: ${defaultFilename} (${width}x${height})`);
    return { success: true, filename: defaultFilename, width, height };
  } catch (err) {
    console.error('Failed to export screen PNG:', err);
    showNotice(`✗ Frame export failed: ${err.message}`);
    return { success: false, error: err.message };
  }
}

/**
 * YouTube thumbnail from the frame at `time`: rendered at full resolution,
 * cropped to fill 1280x720 (utils/thumbnailFit.js), saved as a JPEG under
 * YouTube's 2 MB limit. Compose the thumbnail on the timeline (a title clip
 * over a still) and put the playhead on it.
 */
export async function captureAndExportThumbnail({
  time = 0,
  entities = [],
  tracks = [],
  scripts = [],
  resolution = { width: 1920, height: 1080 },
  mediaAssets = [],
  projectName = 'thumbnail',
}) {
  try {
    showNotice('Rendering thumbnail...');
    const result = await renderEditorFrame({ time, entities, tracks, scripts, resolution, mediaAssets, maxLongSide: 0 });
    if (!result?.pngBase64) throw new Error('Frame capture returned empty image data.');

    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not read the rendered frame.'));
      img.src = `data:image/png;base64,${result.pngBase64}`;
    });
    const canvas = document.createElement('canvas');
    canvas.width = THUMBNAIL_WIDTH;
    canvas.height = THUMBNAIL_HEIGHT;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const { sx, sy, sw, sh } = thumbnailSourceRect(image.naturalWidth, image.naturalHeight);
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT);

    const { blob, quality, fits } = await encodeUnderLimit(
      (q) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q)),
    );
    if (!blob) throw new Error('Could not encode the thumbnail.');
    const sizeKb = Math.round(blob.size / 1024);
    const note = fits ? '' : ' (still over 2 MB: simplify the image)';
    const safeProject = String(projectName || 'thumbnail').replace(/[^a-zA-Z0-9_-]/g, '_');
    const defaultFilename = `${safeProject}_thumbnail_1280x720.jpg`;
    const bytes = new Uint8Array(await blob.arrayBuffer());

    if (isTauri()) {
      try {
        const dialog = await import('@tauri-apps/plugin-dialog');
        const fs = await import('@tauri-apps/plugin-fs');
        const savePath = await dialog.save({
          defaultPath: defaultFilename,
          filters: [{ name: 'JPEG Image', extensions: ['jpg'] }],
        });
        if (!savePath) return { success: false, cancelled: true };
        await fs.writeFile(savePath, bytes);
        showNotice(`✓ Thumbnail saved: ${savePath} (1280x720, ${sizeKb} KB, quality ${Math.round(quality * 100)})${note}`, { durationMs: 6000 });
        return { success: true, path: savePath, bytes: blob.size, quality, fits };
      } catch (tauriErr) {
        console.warn('Native dialog failed, falling back to browser download:', tauriErr);
      }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showNotice(`✓ Thumbnail downloaded: ${defaultFilename} (${sizeKb} KB)${note}`, { durationMs: 6000 });
    return { success: true, filename: defaultFilename, bytes: blob.size, quality, fits };
  } catch (err) {
    console.error('Failed to export thumbnail:', err);
    showNotice(`✗ Thumbnail export failed: ${err.message}`);
    return { success: false, error: err.message };
  }
}
