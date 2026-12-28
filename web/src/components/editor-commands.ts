// Editing commands of the file editor that CodeMirror does not bring: lines, letter case, growing the selection.
import { cursorMatchingBracket, selectParentSyntax, toggleBlockComment, toggleComment } from "@codemirror/commands";
import { foldAll, unfoldAll } from "@codemirror/language";
import { EditorSelection, StateEffect, StateField, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

type Command = (view: EditorView) => boolean;

/** Changes the selected lines, or every line when nothing is selected. */
const lines = (change: (lines: string[]) => string[]): Command => (view) => {
  const { state } = view, { main } = state.selection;
  if (state.readOnly) return false;
  const first = main.empty ? state.doc.line(1) : state.doc.lineAt(main.from);
  // A selection that ends at the start of a line does not include that line.
  let last = main.empty ? state.doc.line(state.doc.lines) : state.doc.lineAt(main.to > main.from && state.doc.lineAt(main.to).from === main.to ? main.to - 1 : main.to);
  // The empty line after the last line break of a file stays last.
  if (last.number === state.doc.lines && !last.length && last.number > first.number) last = state.doc.line(last.number - 1);
  const before = state.sliceDoc(first.from, last.to), after = change(before.split("\n")).join("\n");
  if (after !== before) view.dispatch({ changes: { from: first.from, to: last.to, insert: after }, selection: main.empty ? undefined : { anchor: first.from, head: first.from + after.length }, userEvent: "input.lines", scrollIntoView: true });
  return true;
};
const byName = new Intl.Collator(undefined, { numeric: true }).compare;

/** Changes the letters of each selection, or of the word at the cursor. */
const letters = (change: (text: string) => string): Command => (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  view.dispatch(state.update(state.changeByRange((range) => {
    const at = range.empty ? state.wordAt(range.head) : range;
    if (!at) return { range };
    const insert = change(state.sliceDoc(at.from, at.to));
    return { changes: { from: at.from, to: at.to, insert }, range: range.empty ? EditorSelection.cursor(Math.min(range.head, at.from + insert.length)) : EditorSelection.range(at.from, at.from + insert.length) };
  }), { userEvent: "input.case", scrollIntoView: true }));
  return true;
};

const joinLines: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  view.dispatch(state.update(state.changeByRange((range) => {
    const first = state.doc.lineAt(range.from), last = state.doc.line(Math.min(state.doc.lines, Math.max(first.number + 1, state.doc.lineAt(range.to).number)));
    if (first.number === last.number) return { range };
    const rows = state.sliceDoc(first.from, last.to).split("\n");
    const insert = rows.reduce((all, row) => { const next = row.trimStart(), kept = all.trimEnd(); return next && kept ? `${kept} ${next}` : kept || next; });
    return { changes: { from: first.from, to: last.to, insert }, range: EditorSelection.cursor(first.from + insert.length) };
  }), { userEvent: "input.lines", scrollIntoView: true }));
  return true;
};

const remember = StateEffect.define<EditorSelection[]>();
/** The smaller selections that Expand selection went through. Any other move or edit forgets them. */
export const growingSelection = StateField.define<EditorSelection[]>({
  create: () => [],
  update: (value, tr) => { for (const effect of tr.effects) if (effect.is(remember)) return effect.value; return tr.docChanged || tr.selection ? [] : value; },
});
const saved = (state: EditorState) => state.field(growingSelection, false) ?? [];
export const expandSelection: Command = (view) => {
  const { state } = view, before = state.selection, list = saved(state);
  const word = before.main.empty ? state.wordAt(before.main.head) : null;
  if (word) { view.dispatch({ selection: word, effects: remember.of([...list, before]), userEvent: "select" }); return true; }
  if (!selectParentSyntax(view)) {
    if (before.main.from === 0 && before.main.to === state.doc.length) return true;
    view.dispatch({ selection: { anchor: 0, head: state.doc.length }, userEvent: "select" });
  }
  view.dispatch({ effects: remember.of([...list, before]) });
  return true;
};
export const shrinkSelection: Command = (view) => {
  const list = saved(view.state), last = list.at(-1);
  if (last) view.dispatch({ selection: last, effects: remember.of(list.slice(0, -1)), scrollIntoView: true, userEvent: "select" });
  return true;
};

/** By name, as the command palette sends them. */
export const editorCommands: Record<string, Command> = {
  "expand-selection": expandSelection, "shrink-selection": shrinkSelection, bracket: cursorMatchingBracket,
  "fold-all": foldAll, "unfold-all": unfoldAll, comment: toggleComment, "block-comment": toggleBlockComment,
  "sort-lines": lines((all) => [...all].sort(byName)), "sort-lines-down": lines((all) => [...all].sort((a, b) => byName(b, a))),
  "unique-lines": lines((all) => [...new Set(all)]), "join-lines": joinLines,
  "trim-lines": lines((all) => all.map((line) => line.replace(/[ \t]+$/, ""))),
  uppercase: letters((text) => text.toUpperCase()), lowercase: letters((text) => text.toLowerCase()),
};
