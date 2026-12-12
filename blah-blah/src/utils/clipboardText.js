/**
 * Read plain text from the system clipboard.
 *
 * In the desktop app the webview often refuses navigator.clipboard.readText()
 * (permission prompt, no focus), so the app asks the Rust side first. In a
 * plain browser (npm run dev) it falls back to the web API.
 * Returns the text, or null when the clipboard cannot be read.
 */
export async function readClipboardText() {
  try {
    const { isTauri, invoke } = await import('@tauri-apps/api/core');
    if (isTauri()) {
      const text = await invoke('read_clipboard_text');
      return typeof text === 'string' ? text : '';
    }
  } catch {
    /* fall through to the web API */
  }
  try {
    const text = await navigator.clipboard.readText();
    return typeof text === 'string' ? text : '';
  } catch {
    return null;
  }
}