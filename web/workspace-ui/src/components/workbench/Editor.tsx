import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { minimalSetup } from 'codemirror';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter } from '@codemirror/view';
import { indentWithTab, defaultKeymap } from '@codemirror/commands';
import { search, searchKeymap, openSearchPanel, gotoLine } from '@codemirror/search';
import { bracketMatching, foldGutter, indentOnInput } from '@codemirror/language';
import { oneDark } from '@codemirror/theme-one-dark';
import { ext, type FileTab } from './fileSession';

async function language(path: string): Promise<Extension> {
  const suffix = ext(path);
  switch (suffix) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return (await import('@codemirror/lang-javascript')).javascript({
        jsx: suffix.endsWith('x'),
        typescript: suffix.startsWith('t'),
      });
    case 'json':
      return (await import('@codemirror/lang-json')).json();
    case 'py':
      return (await import('@codemirror/lang-python')).python();
    case 'md':
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'css':
      return (await import('@codemirror/lang-css')).css();
    case 'htm':
    case 'html':
      return (await import('@codemirror/lang-html')).html();
    case 'c':
    case 'cc':
    case 'cpp':
    case 'h':
      return (await import('@codemirror/lang-cpp')).cpp();
    case 'rs':
      return (await import('@codemirror/lang-rust')).rust();
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql();
    default:
      return [];
  }
}

export type Selection = { from: number; to: number; col: number; text: string };
export type EditorActions = { find: () => void; goto: () => void; selection: () => Selection };
function selection(state: EditorState): Selection {
  const { from, to, head } = state.selection.main;
  return {
    from: state.doc.lineAt(from).number,
    to: state.doc.lineAt(Math.max(from, to - 1)).number,
    col: head - state.doc.lineAt(head).from + 1,
    text: state.sliceDoc(from, Math.min(to, from + 8193)),
  };
}
type Props = {
  tab: FileTab;
  source: string;
  readOnly: boolean;
  wrap: boolean;
  actions: React.MutableRefObject<EditorActions | undefined>;
  edit: (text: string) => void;
  save: () => void;
  select: (selection: Selection) => void;
};
const colors = () => (document.documentElement.dataset.settingsTheme === 'dark' ? oneDark : []);
const wrapping = (wrap: boolean) => (wrap ? EditorView.lineWrapping : []);
export default function Editor(props: Props) {
  const { tab, readOnly, actions, wrap } = props;
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const editor = useRef<{ view: EditorView; lines: Compartment }>();
  useLayoutEffect(() => {
    latest.current = props;
  });
  useLayoutEffect(() => {
    const { position, path } = tab;
    const theme = new Compartment(),
      lang = new Compartment(),
      lines = new Compartment();
    const source = props.source;
    const doc = source.replace(/\r\n?/g, '\n');
    const eol = source.includes('\r\n') ? '\r\n' : source.includes('\r') ? '\r' : '\n';
    const view = new EditorView({
      parent: host.current!,
      doc,
      selection: { anchor: Math.min(position.anchor, doc.length), head: Math.min(position.head, doc.length) },
      extensions: [
        EditorView.contentAttributes.of({ 'aria-label': path }),
        EditorState.readOnly.of(readOnly),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              latest.current.save();
              return true;
            },
          },
          ...searchKeymap,
          indentWithTab,
          ...defaultKeymap,
        ]),
        minimalSetup,
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter(),
        bracketMatching(),
        indentOnInput(),
        search({ top: true }),
        theme.of(colors()),
        lang.of([]),
        lines.of(wrapping(wrap)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) latest.current.edit(update.state.doc.sliceString(0, undefined, eol));
          if (update.selectionSet || update.docChanged) latest.current.select(selection(update.state));
        }),
      ],
    });
    view.scrollDOM.scrollTop = position.top;
    editor.current = { view, lines };
    actions.current = {
      find: () => openSearchPanel(view),
      goto: () => gotoLine(view),
      selection: () => selection(view.state),
    };
    latest.current.select(selection(view.state));
    const observer = new MutationObserver(() => view.dispatch({ effects: theme.reconfigure(colors()) }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-settings-theme'] });
    let alive = true;
    void language(path)
      .then((mode) => {
        if (alive) view.dispatch({ effects: lang.reconfigure(mode) });
      })
      .catch(() => {});
    return () => {
      alive = false;
      observer.disconnect();
      const { anchor, head } = view.state.selection.main;
      Object.assign(position, { top: view.scrollDOM.scrollTop, anchor, head });
      actions.current = undefined;
      editor.current = undefined;
      view.destroy();
    };
  }, [tab.path, readOnly, actions]);
  useEffect(() => {
    const current = editor.current;
    if (current) current.view.dispatch({ effects: current.lines.reconfigure(wrapping(wrap)) });
  }, [wrap]);
  useEffect(() => {
    const view = editor.current?.view;
    if (view && tab.jump) {
      const line = view.state.doc.line(Math.min(tab.jump.line, view.state.doc.lines));
      const end = view.state.doc.line(Math.min(tab.jump.endLine ?? line.number, view.state.doc.lines));
      view.dispatch({
        selection: { anchor: line.from, head: end.to },
        effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
      });
      view.focus();
      tab.jump = undefined;
    }
  }, [tab.jump]);
  return <div className="wb-editor" ref={host} />;
}
