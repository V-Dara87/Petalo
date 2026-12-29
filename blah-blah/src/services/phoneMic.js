import { createEditorStore, useSelectorFromStore } from '../hooks/editorStore.js';

/**
 * The phone as a microphone: the app's side of src-tauri/petalo-phone-mic.
 *
 * Choosing "Phone" as the input device starts a small server; the phone opens
 * its page by QR code, records, and uploads each finished take as a WAV. The
 * app decides what is being recorded (startTake / stopTake); the buttons on
 * the phone only ask for it (onRecordPressed / onStopPressed / onRedoPressed).
 *
 * A take arrives through onTake some time after stopTake: usually under a
 * second, but later when the phone was out of reach.
 */

/** The input device id that means "the phone" in the audio settings. */
export const PHONE_INPUT_ID = 'phone';

const START_TIMEOUT_MS = 4000;
const OFF = { status: 'off', links: [], error: null };

/** Seconds of audio in a PCM WAV made by the phone page (44-byte header). */
export function wavDuration(bytes) {
  if (bytes.byteLength < 44) return 0;
  const bytesPerSecond = new DataView(bytes.buffer, bytes.byteOffset, 44).getUint32(28, true);
  return bytesPerSecond > 0 ? (bytes.byteLength - 44) / bytesPerSecond : 0;
}

/**
 * @param {object} io  the outside world, injected for tests
 * @param {(command: string, args?: object) => Promise<any>} io.invoke
 * @param {(onEvent: (event: object) => void) => Promise<() => void>} io.listen
 * @param {(path: string) => Promise<Uint8Array>} io.readFile
 * @param {(path: string) => Promise<void>} io.removeFile
 */
export function createPhoneMic({ invoke, listen, readFile, removeFile }) {
  const store = createEditorStore(OFF);
  const received = new Set();
  let handlers = {};
  let started = null; // { take, resolve }
  let unlisten = null;
  // start and stop run one after the other, however quickly they are called.
  let queue = Promise.resolve();
  const inOrder = (work) => {
    queue = queue.then(work, work);
    return queue;
  };
  const patch = (change) => store.setState({ ...store.getState(), ...change });

  async function receive({ take, path }) {
    // The phone sends a take again when it did not hear that it arrived.
    if (!received.has(take)) {
      received.add(take);
      try {
        const bytes = await readFile(path);
        await handlers.onTake?.({
          take,
          blob: new Blob([bytes], { type: 'audio/wav' }),
          durationSec: wavDuration(bytes),
          mimeType: 'audio/wav',
        });
      } catch (err) {
        received.delete(take);
        patch({ error: `A recording arrived but could not be added. It is saved at ${path} (${err?.message || err})` });
        return;
      }
    }
    await removeFile(path).catch(() => {});
  }

  function onEvent(event) {
    switch (event.type) {
      case 'connected': patch({ status: 'connected', error: null }); break;
      case 'disconnected':
        patch({ status: 'waiting' });
        handlers.onLevel?.(0);
        break;
      case 'level': handlers.onLevel?.(event.level); break;
      case 'started': if (started?.take === event.take) started.resolve(); break;
      case 'recordPressed': handlers.onRecordPressed?.(); break;
      case 'stopPressed': handlers.onStopPressed?.(); break;
      case 'redoPressed': handlers.onRedoPressed?.(); break;
      case 'take': receive(event); break;
      case 'phoneError': patch({ error: event.message }); break;
      default:
    }
  }

  return {
    store,
    setHandlers(next) { handlers = next; },
    isConnected: () => store.getState().status === 'connected',

    start: () => inOrder(async () => {
      if (unlisten) return;
      try {
        unlisten = await listen(onEvent);
        patch({ status: 'waiting', error: null });
        patch({ links: await invoke('phone_mic_start') });
      } catch (err) {
        unlisten?.();
        unlisten = null;
        store.setState({ ...OFF, status: 'error', error: String(err?.message || err) });
      }
    }),

    stop: () => inOrder(async () => {
      unlisten?.();
      unlisten = null;
      store.setState(OFF);
      await invoke('phone_mic_stop').catch(() => {});
    }),

    /** Read the addresses again; joining another network changes them. */
    async refreshLinks() {
      if (!unlisten) return;
      const links = await invoke('phone_mic_links').catch(() => null);
      if (links && JSON.stringify(links) !== JSON.stringify(store.getState().links)) patch({ links });
    },

    /** Resolves once the phone is recording; throws if it does not answer. */
    async startTake(take) {
      const answered = new Promise((resolve, reject) => {
        started = { take, resolve };
        setTimeout(() => reject(new Error('The phone did not start recording.')), START_TIMEOUT_MS);
      });
      try {
        await Promise.all([answered, invoke('phone_mic_set_recording', { take })]);
      } catch (err) {
        await invoke('phone_mic_set_recording', { take: null }).catch(() => {});
        throw err;
      } finally {
        if (started?.take === take) started = null;
      }
    },

    /** Whether the phone offers "Redo last take". */
    setCanRedo: (canRedo) => invoke('phone_mic_set_can_redo', { canRedo }),

    stopTake: () => invoke('phone_mic_set_recording', { take: null }),
  };
}

export const phoneMic = createPhoneMic({
  invoke: async (command, args) => (await import('@tauri-apps/api/core')).invoke(command, args),
  listen: async (onEvent) =>
    (await import('@tauri-apps/api/event')).listen('phone-mic', ({ payload }) => onEvent(payload)),
  readFile: async (path) => (await import('@tauri-apps/plugin-fs')).readFile(path),
  removeFile: async (path) => (await import('@tauri-apps/plugin-fs')).remove(path),
});

/** { status: 'off'|'waiting'|'connected'|'error', links, error } */
export function usePhoneMicState() {
  return useSelectorFromStore(phoneMic.store, (state) => state);
}
