import { EditorState } from '@codemirror/state';
import { defaultKeymap } from '@codemirror/commands';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';

export function mount(parent, text, match) {
  const state = EditorState.create({
    doc: text,
    extensions: [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': 'Treść pliku', 'aria-readonly': 'true' }),
      EditorView.lineWrapping,
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      keymap.of(defaultKeymap)
    ]
  });
  const line = state.doc.line(Math.min(match.line, state.doc.lines));
  const unchanged = match.line === line.number && line.text === match.text;
  const column = unchanged ? match.ranges[0]?.[0] ?? 0 : 0;
  const position = line.from + Math.min(column, line.length);
  const view = new EditorView({
    state: state.update({
      selection: { anchor: position }
    }).state,
    parent
  });
  view.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'center' }) });

  return { view, line: line.number, beyondEnd: match.line > state.doc.lines, unchanged };
}
