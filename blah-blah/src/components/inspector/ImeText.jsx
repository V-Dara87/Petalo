import { useEffect, useRef, useState } from 'react';

/**
 * ImeText — a text <input> / <textarea> that is safe for IME input
 * (Japanese, Chinese, Korean, Khmer, ...).
 *
 * A plain controlled input pushes every keystroke straight into app state.
 * While an IME is composing (the underlined, unconfirmed text) that round
 * trip makes the webview cancel the composition, so the author can only
 * type Latin letters. This component keeps the text in local state while
 * composing and only reports it to `onChange` when it is confirmed
 * (compositionend). Normal typing still reports on every keystroke.
 *
 * Props: the same as <input> / <textarea>, plus
 *   as — 'input' (default) or 'textarea'
 */
export function ImeText({ as = 'input', value, onChange, onBlur, onCompositionStart, onCompositionEnd, ...rest }) {
  const external = value ?? '';
  const [local, setLocal] = useState(external);
  const composing = useRef(false);
  const focused = useRef(false);

  // Follow outside changes (undo, another panel, reset to default), but never
  // while the author is typing in this field.
  useEffect(() => {
    if (!composing.current && !focused.current) setLocal(external);
  }, [external]);

  const Tag = as === 'textarea' ? 'textarea' : 'input';

  return (
    <Tag
      {...rest}
      value={local}
      onFocus={(e) => {
        focused.current = true;
        rest.onFocus?.(e);
      }}
      onBlur={(e) => {
        focused.current = false;
        composing.current = false;
        setLocal(external);
        onBlur?.(e);
      }}
      onCompositionStart={(e) => {
        composing.current = true;
        onCompositionStart?.(e);
      }}
      onCompositionEnd={(e) => {
        composing.current = false;
        const v = e.currentTarget.value;
        setLocal(v);
        onChange?.({ target: { value: v }, currentTarget: { value: v } });
        onCompositionEnd?.(e);
      }}
      onChange={(e) => {
        const v = e.target.value;
        setLocal(v);
        if (composing.current || e.nativeEvent?.isComposing) return;
        onChange?.(e);
      }}
    />
  );
}