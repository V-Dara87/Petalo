/**
 * useAiBridgeListener Hook.
 *
 * Runs inside the BlahBlah editor composition shell (App.jsx).
 * Connects the live editor state and playback controller to external AI agents
 * (MCP / CLI) via the .aibridge file IPC.
 */

import { useEffect, useRef } from 'react';
import { isTauri, joinPath } from '../services/tauriFsAdapter';
import {
  verifyBridgeToken,
  isCommandStale,
  findEntityForSelect,
  isSafeBridgeId,
  validateBridgeCommandShape,
  MAX_BRIDGE_COMMAND_BYTES,
  MAX_BRIDGE_TIME_SECONDS,
  resolveFrameMaxSide,
} from '../utils/aiBridgeCore';
import { createLogger } from '../utils/logger.js';

const log = createLogger('bridge');
import {
  getBridgePaths,
  ensureBridgeDirectories,
  readOrGenerateBridgeToken,
  cleanupStaleInboxCommands,
  writeBridgeResult,
  writeBridgeFramePng,
  renderEditorFrame,
  renderBridgeAudio,
} from '../services/aiBridgeService';

export function useAiBridgeListener({
  projectFolderHandle,
  playbackStoreRef,
  setSelectedEntityId,
  reloadProjectFromDisk = null,
  entities = [],
  tracks = [],
  scripts = [],
  resolution,
  mediaAssets = [],
}) {
  const latestStateRef = useRef({ entities, tracks, scripts, resolution, mediaAssets });
  useEffect(() => {
    latestStateRef.current = { entities, tracks, scripts, resolution, mediaAssets };
  }, [entities, tracks, scripts, resolution, mediaAssets]);

  const reloadRef = useRef(reloadProjectFromDisk);
  const folderHandleRef = useRef(projectFolderHandle);
  useEffect(() => {
    reloadRef.current = reloadProjectFromDisk;
    folderHandleRef.current = projectFolderHandle;
  }, [reloadProjectFromDisk, projectFolderHandle]);

  const tokenRef = useRef(null);
  const isProcessingRef = useRef(false);

  useEffect(() => {
    if (!isTauri() || !projectFolderHandle?.path) {
      return;
    }

    const projectDir = projectFolderHandle.path;
    let cancelled = false;

    // 1. Initial setup: directories, token, stale cleanup
    (async () => {
      try {
        await ensureBridgeDirectories(projectDir);
        if (cancelled) return;
        tokenRef.current = await readOrGenerateBridgeToken(projectDir);
        if (cancelled) return;
        await cleanupStaleInboxCommands(projectDir);
      } catch (err) {
        log.warn('AI Bridge initialization error:', err);
      }
    })();

    // 2. File polling loop
    //
    // A fixed 350ms interval kept waking the main thread (and the filesystem,
    // through the Tauri plugin) even when the editor had been idle for minutes
    // with nothing listening. The loop now backs off while it keeps finding
    // nothing — and further while the window is hidden — and returns to the
    // fast cadence as soon as a command shows up. A command is still picked up
    // in the same way, just up to a second later after a long idle stretch.
    const POLL_MS_ACTIVE = 350;
    const POLL_MS_IDLE = 1000;
    const POLL_MS_HIDDEN = 1500;
    let idlePolls = 0;
    let pollTimer = null;

    const pollOnce = async () => {
      if (isProcessingRef.current || cancelled) return;

      const fs = await import('@tauri-apps/plugin-fs').catch(() => null);
      if (!fs) return;

      const paths = getBridgePaths(projectDir);
      if (!paths) return;

      try {
        if (!(await fs.exists(paths.inbox))) return;
        const entries = await fs.readDir(paths.inbox);
        const jsonFiles = entries
          .filter((e) => e.isFile && e.name.endsWith('.json'))
          .map((e) => e.name)
          .sort(); // Sorts chronologically due to timestamp prefix: 00017...-<id>.json

        if (jsonFiles.length === 0) {
          idlePolls += 1;
          return;
        }
        idlePolls = 0;

        isProcessingRef.current = true;
        const targetFileName = jsonFiles[0];
        const filePath = joinPath(paths.inbox, targetFileName);

        let cmd = null;
        try {
          const raw = await fs.readTextFile(filePath);
          // Commands are tiny (id, type, arg, timestamp). A multi-megabyte file
          // in the inbox is not one of ours; drop it without parsing.
          if (raw.length > MAX_BRIDGE_COMMAND_BYTES) {
            log.warn(`AI Bridge: ignored oversized command file ${targetFileName}`);
            await fs.remove(filePath).catch(() => {});
            isProcessingRef.current = false;
            return;
          }
          cmd = JSON.parse(raw);
        } catch {
          // Bad JSON or partial file: remove and continue
          await fs.remove(filePath).catch(() => {});
          isProcessingRef.current = false;
          return;
        }

        // Always delete inbox file so command runs exactly once
        await fs.remove(filePath).catch(() => {});

        const shapeError = validateBridgeCommandShape(cmd);
        if (shapeError) {
          log.warn(`AI Bridge: rejected malformed command: ${shapeError}`);
          if (isSafeBridgeId(cmd?.id)) {
            await writeBridgeResult(projectDir, cmd.id, { ok: false, error: shapeError });
          }
          isProcessingRef.current = false;
          return;
        }

        // Stale command check (>5 min)
        if (isCommandStale(cmd.timestamp)) {
          log.warn(`AI Bridge: ignored stale command ${cmd.id} (${cmd.type})`);
          isProcessingRef.current = false;
          return;
        }

        // Bearer token verification
        if (!verifyBridgeToken(cmd.token, tokenRef.current)) {
          log.warn(`AI Bridge: unauthorized command ${cmd.id} rejected`);
          await writeBridgeResult(projectDir, cmd.id, {
            ok: false,
            error: 'Unauthorized: missing or invalid bridge token.',
          });
          isProcessingRef.current = false;
          return;
        }

        // Command Dispatch
        try {
          switch (cmd.type) {
            case 'seek': {
              const rawTime = cmd.arg && typeof cmd.arg === 'object' ? cmd.arg.time : cmd.arg;
              const targetTime = Math.min(Number(rawTime ?? 0), MAX_BRIDGE_TIME_SECONDS);
              playbackStoreRef.current?.seek(targetTime);
              await writeBridgeResult(projectDir, cmd.id, {
                ok: true,
                command: 'seek',
                time: targetTime,
              });
              break;
            }

            case 'play': {
              playbackStoreRef.current?.play();
              await writeBridgeResult(projectDir, cmd.id, {
                ok: true,
                command: 'play',
              });
              break;
            }

            case 'pause': {
              playbackStoreRef.current?.pause();
              await writeBridgeResult(projectDir, cmd.id, {
                ok: true,
                command: 'pause',
              });
              break;
            }

            case 'select': {
              const target = cmd.arg && typeof cmd.arg === 'object'
                ? (cmd.arg.id || cmd.arg.name)
                : cmd.arg;
              const match = findEntityForSelect(latestStateRef.current.entities, target);
              if (match) {
                setSelectedEntityId(match.id);
                await writeBridgeResult(projectDir, cmd.id, {
                  ok: true,
                  command: 'select',
                  entityId: match.id,
                  name: match.name,
                });
              } else {
                await writeBridgeResult(projectDir, cmd.id, {
                  ok: false,
                  command: 'select',
                  error: `Entity not found: "${target}".`,
                });
              }
              break;
            }

            case 'reload': {
              window.dispatchEvent(new CustomEvent('blahblah:scripts-recompiled'));
              await writeBridgeResult(projectDir, cmd.id, {
                ok: true,
                command: 'reload',
              });
              break;
            }

            case 'reload_project': {
              // The agent just rewrote project.json: take it in now (as one
              // undoable edit) instead of waiting for the file watcher.
              const loaded = reloadRef.current
                ? await reloadRef.current(folderHandleRef.current)
                : false;
              await writeBridgeResult(projectDir, cmd.id, {
                ok: Boolean(loaded),
                command: 'reload_project',
                ...(loaded ? { undo: 'Ctrl+Z in the editor restores the previous state.' } : {
                  error: 'The editor could not reload project.json.',
                }),
              });
              break;
            }

            case 'render_audio': {
              const start = Math.min(Number(cmd.arg.start), MAX_BRIDGE_TIME_SECONDS);
              const duration = Number(cmd.arg.duration);
              const audio = await renderBridgeAudio({
                projectDir,
                id: cmd.id,
                start,
                duration,
                entities: latestStateRef.current.entities,
                tracks: latestStateRef.current.tracks,
                scripts: latestStateRef.current.scripts,
                mediaAssets: latestStateRef.current.mediaAssets,
              });
              await writeBridgeResult(projectDir, cmd.id, {
                ok: true,
                command: 'render_audio',
                start,
                duration,
                ...audio,
              });
              break;
            }

            case 'render_frame': {
              const rawTime = cmd.arg && typeof cmd.arg === 'object' ? cmd.arg.time : cmd.arg;
              const targetTime = Math.min(Number(rawTime ?? 0), MAX_BRIDGE_TIME_SECONDS);
              const maxLongSide = resolveFrameMaxSide(cmd.arg);

              // Seek preview playhead for synchronized visual feedback
              try {
                playbackStoreRef.current?.seek(targetTime);
              } catch {}

              const renderRes = await renderEditorFrame({
                time: targetTime,
                entities: latestStateRef.current.entities,
                tracks: latestStateRef.current.tracks,
                scripts: latestStateRef.current.scripts,
                resolution: latestStateRef.current.resolution,
                mediaAssets: latestStateRef.current.mediaAssets,
                maxLongSide,
              });

              await writeBridgeFramePng(projectDir, cmd.id, renderRes.pngBase64);
              await writeBridgeResult(projectDir, cmd.id, {
                ok: true,
                command: 'render_frame',
                fidelity: 'editor',
                format: 'png',
                file: `outbox/${cmd.id}.png`,
                width: renderRes.width,
                height: renderRes.height,
                // Inline only for the small default frame: a full-size PNG
                // would bloat the result JSON; read `file` instead.
                ...(renderRes.width <= 1280 && renderRes.height <= 1280
                  ? { pngBase64: renderRes.pngBase64 }
                  : {}),
                time: targetTime,
              });
              break;
            }

            default: {
              await writeBridgeResult(projectDir, cmd.id, {
                ok: false,
                error: `Unknown bridge command "${cmd.type}".`,
              });
              break;
            }
          }
        } catch (execErr) {
          log.error(`AI Bridge: error executing command ${cmd.id}:`, execErr);
          await writeBridgeResult(projectDir, cmd.id, {
            ok: false,
            error: execErr?.message || String(execErr),
          });
        }
      } catch (pollErr) {
        log.warn('AI Bridge polling error:', pollErr);
      } finally {
        isProcessingRef.current = false;
      }
    };

    const schedulePoll = () => {
      if (cancelled) return;
      const delay = document.hidden
        ? POLL_MS_HIDDEN
        : (idlePolls >= 3 ? POLL_MS_IDLE : POLL_MS_ACTIVE);
      pollTimer = setTimeout(runPoll, delay);
    };

    const runPoll = () => {
      pollTimer = null;
      if (cancelled) return;
      // Always schedule the next poll, whatever this one decided to do.
      pollOnce().finally(schedulePoll);
    };

    schedulePoll();

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      isProcessingRef.current = false;
    };
  }, [projectFolderHandle?.path, playbackStoreRef, setSelectedEntityId]);
}
