// How the file editor looks: syntax colors, indentation guides, and links between Markdown files.
import { HighlightStyle, getIndentUnit, syntaxTree } from "@codemirror/language";
import { countColumn, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, MatchDecorator, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";

export const colors = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--destructive)" },
  { tag: [tags.string, tags.regexp], color: "color-mix(in srgb, var(--primary) 45%, var(--foreground))" },
  { tag: [tags.number, tags.bool, tags.null, tags.propertyName, tags.attributeName], color: "var(--primary)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.function(tags.definition(tags.variableName)), tags.macroName], color: "color-mix(in srgb, var(--status-active) 70%, var(--foreground))" },
  { tag: tags.comment, color: "var(--muted-foreground)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--warning)" },
  { tag: tags.tagName, color: "var(--status-active)" },
  { tag: [tags.meta, tags.annotation], color: "var(--primary)" },
  { tag: tags.heading, color: "var(--primary)", fontWeight: "bold" },
  { tag: tags.list, color: "var(--warning)" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "var(--foreground)" },
  { tag: tags.monospace, color: "color-mix(in srgb, var(--primary) 45%, var(--foreground))" },
]);

const lead = (state: EditorState, n: number) => { const { text } = state.doc.line(n); return text.trim() ? countColumn(text, state.tabSize, text.search(/\S/)) : -1; };
function guides(view: EditorView): DecorationSet {
  const { state } = view, unit = getIndentUnit(state), marks = [];
  let done = 0;
  for (const { from, to } of view.visibleRanges) {
    for (let n = Math.max(done + 1, state.doc.lineAt(from).number); n <= state.doc.lines; n++) {
      const line = state.doc.line(n);
      if (line.from > to) break;
      done = n;
      let size = lead(state, n);
      // A blank line shows the guides of the code around it.
      if (size < 0) {
        let up = n, down = n, above = -1, below = -1;
        while (up > 1 && n - up < 50 && above < 0) above = lead(state, --up);
        while (down < state.doc.lines && down - n < 50 && below < 0) below = lead(state, ++down);
        size = Math.min(Math.max(above, 0), Math.max(below, 0));
      }
      if (size >= unit) marks.push(Decoration.line({ class: "cm-guides", attributes: { style: `--guides:${Math.ceil(size / unit)};--guide-size:${unit}` } }).range(line.from));
    }
  }
  return Decoration.set(marks);
}
export const indentGuides = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = guides(view); }
  update(update: ViewUpdate) { if (update.docChanged || update.viewportChanged || getIndentUnit(update.startState) !== getIndentUnit(update.state) || update.startState.tabSize !== update.state.tabSize) this.decorations = guides(update.view); }
}, { decorations: (value) => value.decorations });

/** Marks the other places of the word at the cursor, in the lines on screen. Words of the language itself stay plain. */
const sameWord = Decoration.mark({ class: "cm-same-word" });
function sameWords(view: EditorView) {
  const { state } = view, { main } = state.selection, word = main.empty && state.selection.ranges.length === 1 ? state.wordAt(main.head) : null;
  if (!word) return Decoration.none;
  const text = state.sliceDoc(word.from, word.to), node = syntaxTree(state).resolveInner(word.from, 1).name;
  if (text.length < 2 || node === text || /keyword|comment|string|paragraph/i.test(node)) return Decoration.none;
  const marks = [];
  for (const { from, to } of view.visibleRanges) {
    const shown = state.sliceDoc(from, to);
    for (let at = shown.indexOf(text); at >= 0; at = shown.indexOf(text, at + text.length)) {
      const start = from + at, whole = state.wordAt(start);
      if (whole?.from === start && whole.to === start + text.length) marks.push(sameWord.range(start, whole.to));
    }
  }
  return marks.length > 1 ? Decoration.set(marks) : Decoration.none;
}
export const wordAtCursor = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = sameWords(view); }
  update(update: ViewUpdate) { if (update.docChanged || update.selectionSet || update.viewportChanged) this.decorations = sameWords(update.view); }
}, { decorations: (value) => value.decorations });

export function openLinkedFile(from: string, to: string) {
  let target = to.replace(/#.*$/, "");
  try { target = decodeURIComponent(target); } catch { /* A plain % in the name. */ }
  const parts = from.split(/[\\/]/).slice(0, -1);
  for (const step of target.split(/[\\/]/)) {
    if (step === "..") parts.pop();
    else if (step && step !== ".") parts.push(step);
  }
  window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: parts.join("\\") }));
}
const fileLinks = new MatchDecorator({
  regexp: /\]\(([^)\s]+)\)/g,
  decorate: (add, from, _to, match) => {
    if (!/^(https?:|mailto:|#)/i.test(match[1])) add(from + 2, from + 2 + match[1].length,
      Decoration.mark({ class: "cm-file-link", attributes: { title: "Open file (Ctrl+click)", "data-wmux-file-link": match[1] } }));
  },
});
/** Ctrl+click on a link to another file. */
export const markdownLinks = (path: string) => [
  ViewPlugin.fromClass(class {
    decorations;
    constructor(view: EditorView) { this.decorations = fileLinks.createDeco(view); }
    update(update: ViewUpdate) { this.decorations = fileLinks.updateDeco(update, this.decorations); }
  }, { decorations: (value) => value.decorations }),
  EditorView.domEventHandlers({ click: (event) => {
    if (!event.ctrlKey && !event.metaKey) return false;
    const link = (event.target as HTMLElement).closest<HTMLElement>("[data-wmux-file-link]");
    if (!link) return false;
    event.preventDefault(); openLinkedFile(path, link.dataset.wmuxFileLink!); return true;
  } }),
];
