import { useEffect, useRef } from 'react';
import { isTauri } from '@tauri-apps/api/core';

/**
 * Hold the window open until the project is on disk. A save is many small file
 * operations, and the app used to end in the middle of them.
 *
 * @param {() => Promise<boolean>} settleBeforeLeaving false = stay open
 */
export function useCloseGuard(settleBeforeLeaving) {
  const settleRef = useRef(settleBeforeLeaving);
  settleRef.current = settleBeforeLeaving;

  useEffect(() => {
    if (!isTauri()) return undefined;
    let unlisten = null;
    let disposed = false;
    let isClosing = false;
    (async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const appWindow = getCurrentWindow();
      const off = await appWindow.onCloseRequested(async (event) => {
        event.preventDefault();
        if (isClosing) return;
        isClosing = true;
        try {
          if (await settleRef.current()) await appWindow.destroy();
        } catch (err) {
          // Never trap the person in the window.
          console.error('Could not finish saving before closing:', err);
          await appWindow.destroy();
        } finally {
          isClosing = false;
        }
      });
      if (disposed) off();
      else unlisten = off;
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
