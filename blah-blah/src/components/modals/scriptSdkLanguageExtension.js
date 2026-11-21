import { autocompletion } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorView, hoverTooltip } from '@codemirror/view';
import { buildCompletionResult, buildHover, hoverRange } from '../../engine/scriptLanguageMapping';
import { requestCompletions, requestHover, warmUp } from './scriptLanguageClient';

/**
 * SDK completion and hover for the Script Editor (ticket 08).
 *
 * Our own CodeMirror extension (ADR 0005): the language service itself runs in
 * a worker (engine/scriptLanguageWorker.js) on the type definitions that ship
 * with the app; what to offer and how to word it is the pure
 * engine/scriptLanguageMapping.js. This file only connects them to the editor.
 *
 * Nothing waits for the worker: until it has loaded, completion and hover just
 * stay quiet.
 */

const COMMENT_NODES = new Set(['LineComment', 'BlockComment']);

function insideComment(state, pos) {
  const node = syntaxTree(state).resolveInner(pos, -1);
  return COMMENT_NODES.has(node.name);
}

async function sdkCompletionSource(context) {
  if (insideComment(context.state, context.pos)) return null;
  const text = context.state.doc.toString();
  const info = await requestCompletions(text, context.pos);
  if (context.aborted) return null;
  const result = buildCompletionResult(info, text, context.pos, context.explicit);
  return result ? { ...result, validFor: /^[\w$]*$/ } : null;
}

async function sdkHover(view, pos) {
  if (insideComment(view.state, pos)) return null;
  const text = view.state.doc.toString();
  const info = await requestHover(text, pos);
  const hover = buildHover(info);
  if (!hover) return null;
  const { from, to } = hoverRange(info);
  return {
    pos: from,
    end: to,
    above: true,
    create() {
      const dom = document.createElement('div');
      dom.className = 'cm-sdk-hover';
      const sig = document.createElement('code');
      sig.className = 'cm-sdk-hover-type';
      sig.textContent = hover.signature;
      dom.appendChild(sig);
      if (hover.description) {
        const desc = document.createElement('div');
        desc.className = 'cm-sdk-hover-doc';
        desc.textContent = hover.description;
        dom.appendChild(desc);
      }
      return { dom };
    },
  };
}

const theme = EditorView.theme(
  {
    '.cm-tooltip': {
      backgroundColor: 'var(--unity-panel)',
      border: '1px solid var(--unity-border-light)',
      color: '#e5e7eb',
      borderRadius: '4px',
    },
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-mono)', fontSize: '12px', maxHeight: '220px' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'rgba(96, 165, 250, 0.35)',
      color: '#fff',
    },
    '.cm-sdk-hover': { padding: '6px 8px', maxWidth: '520px', fontSize: '11px' },
    '.cm-sdk-hover-type': { display: 'block', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)', color: '#7dd3fc' },
    '.cm-sdk-hover-doc': { marginTop: '4px', whiteSpace: 'pre-wrap', color: 'var(--unity-text-muted)' },
  },
  { dark: true },
);

export function scriptSdkLanguage() {
  // Start loading the language service as soon as an editor exists.
  warmUp();
  return [
    autocompletion({ override: [sdkCompletionSource], activateOnTyping: true }),
    hoverTooltip(sdkHover, { hoverTime: 300 }),
    theme,
  ];
}