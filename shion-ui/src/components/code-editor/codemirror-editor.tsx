import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { Annotation, Compartment, EditorState, Transaction } from '@codemirror/state';
import { drawSelection, EditorView, placeholder as editorPlaceholder, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useTheme } from 'next-themes';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { CodeEditorProps } from './index';

const externalChange = Annotation.define<boolean>();
const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--bg-inset)', color: 'var(--fg-1)', fontSize: '12px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { overflow: 'auto', fontFamily: "'Geist Mono', ui-monospace, monospace", lineHeight: '20px' },
  '.cm-content': { padding: '12px 0', caretColor: 'var(--accent-text)' },
  '.cm-line': { padding: '0 12px' },
  '.cm-gutters': { backgroundColor: 'var(--bg-inset)', color: 'var(--fg-4)', border: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--accent-text)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--accent-soft)',
  },
  '.cm-placeholder': { color: 'var(--fg-4)' },
});
const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.comment, color: 'var(--fg-3)', fontStyle: 'italic' },
    { tag: [tags.propertyName, tags.keyword], color: 'var(--accent-text)' },
    { tag: [tags.string, tags.special(tags.string)], color: 'var(--data-teal)' },
    { tag: [tags.number, tags.bool, tags.null], color: 'var(--data-sky)' },
    { tag: [tags.punctuation, tags.meta], color: 'var(--fg-2)' },
  ]),
);

export default function EditorSurface({
  value,
  onChange,
  language = 'yaml',
  readOnly = false,
  ariaLabel,
  placeholder,
}: CodeEditorProps) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const configuration = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    const parent = container.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          indentUnit.of('  '),
          EditorState.tabSize.of(2),
          EditorView.lineWrapping,
          theme,
          highlight,
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged &&
              !update.transactions.some((transaction) => transaction.annotation(externalChange))
            ) {
              onChangeRef.current?.(update.state.doc.toString());
            }
          }),
          configuration.current.of([]),
        ],
      }),
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    editor.current?.dispatch({
      effects: configuration.current.reconfigure([
        language === 'yaml' || language === 'json' ? yaml() : [],
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel, 'aria-readonly': String(readOnly) }),
        editorPlaceholder(placeholder ?? ''),
        EditorView.theme({}, { dark: resolvedTheme === 'dark' }),
      ]),
    });
  }, [language, readOnly, ariaLabel, placeholder, resolvedTheme]);

  useEffect(() => {
    const view = editor.current;
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: [externalChange.of(true), Transaction.addToHistory.of(false)],
      });
    }
  }, [value]);

  return <div ref={container} className="h-full min-w-0" />;
}
