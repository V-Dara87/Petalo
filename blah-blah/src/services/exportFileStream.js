/**
 * exportFileStream — write the muxer's output straight to disk, as it is
 * produced, instead of buffering the whole file in memory.
 *
 * WHY. `mp4-muxer`'s ArrayBufferTarget appends every encoded video and audio
 * chunk to one growing in-memory buffer, and the export then built a SECOND
 * full copy on top of it (`new Blob([buffer])` / `new Uint8Array(buffer)` for
 * `writeFile`). A one-hour 1080p H.264 export at 8 Mbps is ~3.6 GB of encoded
 * video alone, so that path needed roughly 7 GB+ of live memory before a byte
 * reached disk. Backing the muxer with a `StreamTarget` whose `onData` writes
 * to an open file handle removes both copies: each finalized chunk is written
 * where the muxer says it goes and then dropped.
 *
 * ORDERING. mp4-muxer's StreamTarget contract is `onData(data, position)`
 * where `position` is the ABSOLUTE byte offset the data belongs at — the
 * library explicitly warns that ignoring `position` produces broken output.
 * Chunks arrive in order in every mode this app uses, but seeking to
 * `position` before each write makes the writer correct even if that ever
 * changes. Writes are serialized
 * through a promise chain, since `onData` is synchronous and `FileHandle.write`
 * is not — otherwise two chunks could interleave and corrupt the file.
 *
 * Tauri only. Outside Tauri there is no writable file handle from a save path
 * (the browser gets an object URL download instead), so callers keep the
 * in-memory path there — see ExportModal.jsx.
 */
import { joinPath, removeFileIfExists } from './tauriFsAdapter.js';

// Contiguous muxer output is gathered up to this size before one seek+write.
// The muxer emits one small chunk per encoded frame (~20-60 KB at 1080p), and
// one IPC call per chunk made writing a 1-minute export take ~10 s.
const WRITE_BATCH_BYTES = 1024 * 1024;
 
/**
 * Open `filePath` for streamed writing and return an mp4-muxer-compatible
 * `onData` sink plus a `close`/`abort` pair.
 *
 * @param {string} filePath absolute destination path
 * @returns {Promise<{
 *   filePath: string,
 *   onData: (data: Uint8Array, position: number) => void,
 *   close: () => Promise<number>,
 *   abort: () => Promise<void>,
 *   bytesWritten: () => number,
 * }>}
 */
export async function openExportFileStream(filePath) {
  if (!filePath) throw new Error('openExportFileStream requires a destination path.');
 
  const fs = await import('@tauri-apps/plugin-fs');
  // NOT `append: true`: appending would ignore the muxer's positions. `truncate`
  // makes a re-export over an existing file deterministic.
  const handle = await fs.open(filePath, { write: true, create: true, truncate: true });
 
  /** Serializes writes; a rejection here poisons the chain so later writes are skipped. */
  let chain = Promise.resolve();
  let written = 0;
  let fileEnd = 0; // bytes on disk so far
 
  const enqueue = (operation) => {
    const next = chain.then(operation);
    // Keep the chain rejecting for close() while making sure the rejection is
    // always "handled" (no unhandled-rejection noise if the caller only calls
    // close() after the export already failed for another reason).
    next.catch(() => {});
    chain = next;
    return next;
  };
 
  // The batch being gathered: parts that follow each other in the file.
  let batch = null; // { position, parts: Uint8Array[], size }

  const flush = () => {
    if (!batch) return;
    const { position, parts, size } = batch;
    batch = null;
    enqueue(async () => {
      let bytes = parts[0];
      if (parts.length > 1) {
        bytes = new Uint8Array(size);
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.byteLength;
        }
      }
      if (position === fileEnd) {
        // Nearly every write continues the file. writeFile sends the bytes as
        // they are; FileHandle.write turns them into a JSON list of numbers,
        // which took ~10x longer (14 s for a 20 MB export).
        await fs.writeFile(filePath, bytes, { append: true });
      } else {
        // The muxer patching a few header bytes. Tauri's FileHandle.seek
        // REQUIRES `whence`: without it the call fails and the export aborts.
        await handle.seek(position, fs.SeekMode.Start);
        await handle.write(bytes);
      }
      fileEnd = Math.max(fileEnd, position + size);
      written += size;
    });
  };

  return {
    filePath,
 
    onData: (data, position) => {
      // `data` is a subarray of a chunk buffer the muxer has already dropped
      // references to, so it is safe to hold until the batch is written.
      // A write that does not continue the batch (e.g. the muxer patching a
      // header earlier in the file) flushes it first, so writes stay in order.
      if (batch && position !== batch.position + batch.size) flush();
      if (!batch) batch = { position, parts: [], size: 0 };
      batch.parts.push(data);
      batch.size += data.byteLength;
      if (batch.size >= WRITE_BATCH_BYTES) flush();
    },
 
    /** Flush every pending write, close the file and report the byte count. */
    async close() {
      flush();
      await chain;
      await handle.close();
      return written;
    },
 
    /** Stop early (abort/error): flush what we can, close, and delete the partial file. */
    async abort() {
      batch = null;
      try {
        await chain;
      } catch {
        // A failed write is the usual reason we are here; nothing more to flush.
      }
      try {
        await handle.close();
      } catch {
        // already closed
      }
      await removeFileIfExists(filePath);
    },
 
    bytesWritten: () => written,
  };
}
 
/**
 * Default name for a temp PCM file used by the windowed audio decode
 * (exportRunner.js decodeAudioWindow) — kept here so both the encoder-side
 * and decode-side temp files follow one naming convention.
 */
export function exportTempFileName(prefix, sourcePath) {
  const base = String(sourcePath || 'source').split(/[/\\]/).pop() || 'source';
  const safe = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
  return `${prefix}-${safe}-${crypto.randomUUID()}.raw`;
}
 
/** Join a directory with a generated temp file name (see exportTempFileName). */
export function exportTempPath(dirPath, prefix, sourcePath) {
  return joinPath(dirPath, exportTempFileName(prefix, sourcePath));
}