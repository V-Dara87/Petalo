/**
 * Ask the user to confirm something. Resolves to true (OK) or false (Cancel,
 * Escape, or the question could not be shown).
 *
 *   if (!(await confirmDialog('Delete this note?', { okLabel: 'Delete' }))) return;
 *
 * Use this instead of window.confirm: in the desktop app the Tauri dialog
 * plugin replaces window.confirm with an ASYNC function, so
 * `if (!window.confirm(...))` tests a Promise, is never true, and the action
 * goes ahead without an answer.
 */
import './confirm-dialog.css';

export function confirmDialog(message, { okLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'confirm-dialog';

    const text = document.createElement('p');
    text.textContent = message;

    const actions = document.createElement('div');
    actions.className = 'confirm-dialog-actions';
    const button = (label, value, className) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = label;
      el.className = className;
      el.dataset.answer = value;
      el.addEventListener('click', () => dialog.close(value));
      return el;
    };
    const ok = button(okLabel, 'ok', danger ? 'is-danger' : 'is-ok');
    actions.append(button(cancelLabel, 'cancel', ''), ok);
    dialog.append(text, actions);

    // Editor shortcuts (Space, Delete, …) must not run behind the question.
    dialog.addEventListener('keydown', (e) => e.stopPropagation());
    // Escape closes with an empty returnValue: that is a Cancel.
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'ok');
    });

    document.body.append(dialog);
    try {
      dialog.showModal();
      ok.focus();
    } catch (err) {
      console.error('Could not show a confirmation:', err);
      dialog.remove();
      resolve(false);
    }
  });
}
