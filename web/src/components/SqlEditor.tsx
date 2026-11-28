import { useEffect, useRef } from 'react';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder, drawSelection, highlightActiveLine, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { sql, MySQL } from '@codemirror/lang-sql';
import { autocompletion, closeBrackets, completionKeymap } from '@codemirror/autocomplete';
import { HighlightStyle, syntaxHighlighting, bracketMatching } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { Compartment } from '@codemirror/state';

const theme = EditorView.theme(
  {
    '&': { backgroundColor: 'transparent', color: 'var(--fg)', fontSize: '12.5px', height: '100%' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.65' },
    '.cm-content': { caretColor: 'var(--accent)', padding: '10px 0' },
    '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--fg-4)', paddingLeft: '6px' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.025)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--fg-2)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'rgba(255,95,31,0.22) !important' },
    '&.cm-focused': { outline: 'none' },
    '.cm-placeholder': { color: 'var(--fg-4)' },
    '.cm-tooltip': { backgroundColor: '#0b0b0a', border: '1px solid var(--line-3)', borderRadius: '4px' },
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', fontSize: '12px' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' },
    '.cm-completionDetail': { color: 'var(--fg-3)', fontStyle: 'normal', marginLeft: '8px' },
    '.cm-matchingBracket': { backgroundColor: 'rgba(255,95,31,0.2)', outline: 'none' },
  },
  { dark: true },
);

const hl = HighlightStyle.define([
  { tag: t.keyword, color: '#ff8a52', fontWeight: '500' },
  { tag: [t.typeName, t.standard(t.name)], color: '#c3a2ff' },
  { tag: [t.number, t.bool, t.null], color: '#b4f04a' },
  { tag: t.string, color: '#8ec5ff' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#7b796f' },
  { tag: t.comment, color: '#57554e', fontStyle: 'italic' },
  { tag: [t.name, t.special(t.name)], color: '#ecebe6' },
]);

interface Props {
  value: string;
  onChange: (v: string) => void;
  onRun: (sqlText: string) => void;
  schema: Record<string, string[]>;
}

export default function SqlEditor({ value, onChange, onRun, schema }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const langConf = useRef(new Compartment());
  const runRef = useRef(onRun);
  const changeRef = useRef(onChange);
  runRef.current = onRun;
  changeRef.current = onChange;

  useEffect(() => {
    const run = (v: EditorView) => {
      const sel = v.state.selection.main;
      const text = sel.empty ? v.state.doc.toString() : v.state.sliceDoc(sel.from, sel.to);
      runRef.current(text);
      return true;
    };
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ icons: false }),
        langConf.current.of(sql({ dialect: MySQL, upperCaseKeywords: true, schema })),
        syntaxHighlighting(hl),
        theme,
        placeholder('Write SQL…  ⌘/Ctrl + Enter to run'),
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run }, { key: 'Shift-Enter', run }])),
        keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => {
          if (u.docChanged) changeRef.current(u.state.doc.toString());
        }),
      ],
    });
    view.current = new EditorView({ state, parent: host.current! });
    return () => view.current?.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // external value updates (quick ops, chips)
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (cur !== value) v.dispatch({ changes: { from: 0, to: cur.length, insert: value }, selection: { anchor: value.length } });
  }, [value]);

  const schemaKey = JSON.stringify(schema);
  useEffect(() => {
    view.current?.dispatch({ effects: langConf.current.reconfigure(sql({ dialect: MySQL, upperCaseKeywords: true, schema })) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaKey]);

  return <div className="editor-host" ref={host} />;
}
