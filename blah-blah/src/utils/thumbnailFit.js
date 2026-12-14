/**
 * YouTube thumbnail geometry and size rules, kept pure for tests.
 * YouTube asks for 1280x720 (16:9), JPG/PNG, under 2 MB.
 */

export const THUMBNAIL_WIDTH = 1280;
export const THUMBNAIL_HEIGHT = 720;
export const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
/** JPEG qualities tried in order until the file fits. */
export const THUMBNAIL_QUALITIES = [0.92, 0.85, 0.78, 0.7, 0.6, 0.5];

/**
 * The source rectangle to draw so a frame fills the thumbnail with no bars:
 * centred, cropping the sides of a wider frame or the top/bottom of a
 * taller one (a portrait project keeps its middle).
 */
export function thumbnailSourceRect(srcWidth, srcHeight, width = THUMBNAIL_WIDTH, height = THUMBNAIL_HEIGHT) {
  const sw = Math.max(1, Number(srcWidth) || 1);
  const sh = Math.max(1, Number(srcHeight) || 1);
  const target = width / height;
  if (sw / sh > target) {
    const cropW = sh * target;
    return { sx: (sw - cropW) / 2, sy: 0, sw: cropW, sh };
  }
  const cropH = sw / target;
  return { sx: 0, sy: (sh - cropH) / 2, sw, sh: cropH };
}

/**
 * Encode with the first quality whose result fits the size limit.
 * `encode(quality)` resolves to a Blob (or anything with `size`).
 * @returns {Promise<{ blob: any, quality: number, fits: boolean }>}
 */
export async function encodeUnderLimit(encode, { qualities = THUMBNAIL_QUALITIES, maxBytes = THUMBNAIL_MAX_BYTES } = {}) {
  let last = null;
  for (const quality of qualities) {
    const blob = await encode(quality);
    last = { blob, quality, fits: Boolean(blob) && blob.size <= maxBytes };
    if (last.fits) return last;
  }
  return last;
}
