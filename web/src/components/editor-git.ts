// Git inside the file editor: marks beside changed lines with the old text and Revert, who last changed the current
// line, and buttons on merge conflicts.
import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutter, keymap, showTooltip, type DecorationSet, type Tooltip, type ViewUpdate } from "@codemirror/view";
import { diffLines } from "diff";
import { gitBlame, gitShow, type Blame } from "../api";
import { changeTouches, onDiskChange } from "./file-watch";

/** Lines `from` up to but not including `to` replaced the `old` ones. No lines means only a deletion, above `from`. */
export interface LineChange { from: number; to: number; old: string[] }

const ended = (text: string) => (!text || text.endsWith("\n") ? text : `${text}\n`);
export function lineChanges(before: string, after: string): LineChange[] {
  const parts = diffLines(ended(before), ended(after), { maxEditLength: 4000 });
  const changes: LineChange[] = [];
  let line = 1, open: LineChange | null = null;
  for (const part of parts ?? []) {
    const lines = part.value.split("\n").slice(0, -1);
    if (!part.added && !part.removed) { line += lines.length; open = null; continue; }
    if (!open) changes.push(open = { from: line, to: line, old: [] });
    if (part.removed) open.old.push(...lines); else { line += lines.length; open.to = line; }
  }
  return changes;
}
/** The edit that puts the old lines back. */
export function revertChange(doc: Text, change: LineChange) {
  const start = change.from <= doc.lines ? doc.line(change.from).from : doc.length, end = change.to <= doc.lines ? doc.line(change.to).from : doc.length;
  if (change.to <= doc.lines) return { from: start, to: end, insert: change.old.length ? `${change.old.join("\n")}\n` : "" };
  // The last line has no line end of its own.
  if (change.from > doc.lines) return { from: start, to: end, insert: `\n${change.old.join("\n")}` };
  return { from: change.old.length ? start : Math.max(0, start - 1), to: end, insert: change.old.join("\n") };
}

const setChanges = StateEffect.define<LineChange[]>();
const changesField = StateField.define<LineChange[]>({ create: () => [], update: (value, tr) => { for (const e of tr.effects) if (e.is(setChanges)) value = e.value; return value; } });
export const changesOf = (state: EditorState) => state.field(changesField, false) ?? [];
const at = (changes: LineChange[], line: number) => changes.find((c) => (c.from === c.to ? line === c.from || line === c.from - 1 && !changes.some((d) => d.from <= line && line < d.to) : line >= c.from && line < c.to));
export const changeAt = (state: EditorState) => at(changesOf(state), state.doc.lineAt(state.selection.main.head).number);

const peek = StateEffect.define<LineChange | null>();
const button = (label: string, run: () => void) => { const el = document.createElement("button"); el.type = "button"; el.textContent = label; el.className = "cm-inline-button"; el.onmousedown = (e) => e.preventDefault(); el.onclick = run; return el; };
const peekField = StateField.define<Tooltip | null>({
  create: () => null,
  update: (value, tr) => {
    for (const e of tr.effects) if (e.is(peek)) {
      const change = e.value;
      if (!change) return null;
      const line = tr.state.doc.line(Math.min(tr.state.doc.lines, change.from));
      return { pos: line.from, above: true, create: (view) => {
        const dom = document.createElement("div"), bar = document.createElement("div");
        dom.className = "cm-describe"; bar.className = "cm-inline-bar";
        const said = document.createElement("span");
        said.textContent = change.from === change.to ? "Deleted" : change.old.length ? "Before" : "New lines";
        bar.append(said);
        if (!view.state.readOnly) bar.append(button("Revert", () => { view.dispatch({ changes: revertChange(view.state.doc, change), effects: peek.of(null), userEvent: "input.revert" }); view.focus(); }));
        bar.append(button("Previous", () => { step(view, -1); }), button("Next", () => { step(view, 1); }), button("Close", () => { view.dispatch({ effects: peek.of(null) }); view.focus(); }));
        dom.append(bar);
        if (change.old.length) { const pre = document.createElement("pre"); pre.className = "cm-old-lines"; pre.textContent = change.old.join("\n"); dom.append(pre); }
        return { dom };
      } };
    }
    return tr.docChanged ? null : value;
  },
  provide: (field) => showTooltip.from(field),
});
const step = (view: EditorView, by: 1 | -1) => {
  const changes = changesOf(view.state), line = view.state.doc.lineAt(view.state.selection.main.head).number;
  if (!changes.length) return false;
  const next = by > 0 ? changes.find((c) => c.from > line) ?? changes[0] : changes.filter((c) => c.from < line).at(-1) ?? changes.at(-1)!;
  const pos = view.state.doc.line(Math.min(view.state.doc.lines, next.from)).from;
  view.dispatch({ selection: { anchor: pos }, effects: [EditorView.scrollIntoView(pos, { y: "center" }), peek.of(next)] });
  view.focus();
  return true;
};
export const nextChange = (view: EditorView) => step(view, 1), previousChange = (view: EditorView) => step(view, -1);

class Bar extends GutterMarker { constructor(readonly kind: string) { super(); } eq(other: Bar) { return other.kind === this.kind; } toDOM() { const el = document.createElement("div"); el.className = `cm-change cm-change-${this.kind}`; return el; } }
const bars = { add: new Bar("add"), mod: new Bar("mod"), del: new Bar("del") };

/** Marks beside lines that differ from what is staged or committed. */
export function gitMarks(root: string, path: string, seen: (changes: LineChange[]) => void): Extension {
  const relative = path.replace(/\\/g, "/").slice(root.replace(/[\\/]+$/, "").length + 1);
  return [changesField, peekField,
    ViewPlugin.fromClass(class {
      base = ""; dead = false; timer: ReturnType<typeof setTimeout> | undefined; stop: () => void;
      constructor(readonly view: EditorView) {
        void this.read();
        this.stop = onDiskChange((change) => { if (change.git || changeTouches(change, path)) void this.read(); });
      }
      async read() {
        // A file git does not track has no text there, and gets no marks.
        const base = await gitShow(root, relative, "").catch(() => "");
        if (this.dead) return;
        this.base = (base ?? "").replace(/\r\n/g, "\n"); this.schedule(0);
      }
      schedule(wait: number) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          const changes = this.base ? lineChanges(this.base, this.view.state.doc.toString()) : [];
          if (!changes.length && !changesOf(this.view.state).length) return;
          this.view.dispatch({ effects: setChanges.of(changes) }); seen(changes);
        }, wait);
      }
      update(update: ViewUpdate) { if (update.docChanged && this.base) this.schedule(150); }
      destroy() { this.dead = true; clearTimeout(this.timer); this.stop(); }
    }),
    gutter({ class: "cm-changes",
      lineMarker: (view, block) => {
        const line = view.state.doc.lineAt(block.from).number, change = changesOf(view.state).find((c) => c.from === c.to ? c.from === line : line >= c.from && line < c.to);
        return change ? bars[change.from === change.to ? "del" : change.old.length ? "mod" : "add"] : null;
      },
      lineMarkerChange: (update) => changesOf(update.startState) !== changesOf(update.state),
      domEventHandlers: { mousedown: (view, block) => {
        const change = at(changesOf(view.state), view.state.doc.lineAt(block.from).number);
        if (!change) return false;
        view.dispatch({ effects: peek.of(change) }); return true;
      } } }),
    keymap.of([{ key: "Alt-F5", run: nextChange, shift: previousChange }, { key: "Escape", run: (view) => { if (!view.state.field(peekField)) return false; view.dispatch({ effects: peek.of(null) }); return true; } }]),
  ];
}

export function ago(seconds: number, now = Date.now() / 1000) {
  const past = Math.max(0, now - seconds);
  for (const [size, name] of [[31536000, "year"], [2592000, "month"], [604800, "week"], [86400, "day"], [3600, "hour"], [60, "minute"]] as const) if (past >= size) { const n = Math.floor(past / size); return `${n} ${name}${n === 1 ? "" : "s"} ago`; }
  return "just now";
}
const setBlame = StateEffect.define<{ pos: number; blame: Blame } | null>();
class BlameText extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: BlameText) { return other.text === this.text; }
  toDOM() { const el = document.createElement("span"); el.className = "cm-blame"; el.textContent = this.text; el.setAttribute("aria-hidden", "true"); return el; }
}
const blameField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, tr) => {
    for (const e of tr.effects) if (e.is(setBlame)) return e.value ? Decoration.set([Decoration.widget({ widget: new BlameText(`${e.value.blame.author}, ${ago(e.value.blame.time)}: ${e.value.blame.subject}`), side: 1 }).range(e.value.pos)]) : Decoration.none;
    return tr.docChanged || tr.selection && tr.state.doc.lineAt(tr.state.selection.main.head).number !== tr.startState.doc.lineAt(tr.startState.selection.main.head).number ? Decoration.none : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
/** Who last changed the line with the cursor, after a short rest on it. */
export const lineBlame = (root: string, path: string): Extension => [blameField, ViewPlugin.fromClass(class {
  timer: ReturnType<typeof setTimeout> | undefined; version = 0;
  constructor(readonly view: EditorView) {}
  update(update: ViewUpdate) { if (update.docChanged || update.selectionSet || update.focusChanged) this.schedule(); }
  schedule() {
    clearTimeout(this.timer);
    const version = ++this.version;
    this.timer = setTimeout(async () => {
      const { state } = this.view, line = state.doc.lineAt(state.selection.main.head);
      if (!this.view.hasFocus || !line.text.trim()) return;
      const blame = await gitBlame(root, path, line.number, state.doc.toString()).catch(() => null);
      if (this.version === version && blame && !/^0+$/.test(blame.hash)) this.view.dispatch({ effects: setBlame.of({ pos: line.to, blame }) });
    }, 700);
  }
  destroy() { this.version++; clearTimeout(this.timer); }
})];

export interface Conflict { start: number; base: number; middle: number; end: number }
/** Line numbers of the markers git leaves in a file it could not merge. */
export function conflictsIn(doc: Text): Conflict[] {
  const found: Conflict[] = [];
  let open: Conflict | null = null, n = 0;
  for (const text of doc.iterLines()) {
    n++;
    if (text.startsWith("<<<<<<< ")) open = { start: n, base: 0, middle: 0, end: 0 };
    else if (open && !open.middle && text.startsWith("||||||| ")) open.base = n;
    else if (open && !open.middle && text === "=======") open.middle = n;
    else if (open?.middle && text.startsWith(">>>>>>> ")) { found.push({ ...open, end: n }); open = null; }
  }
  return found;
}
/** The text of a conflict once a side is picked. */
export function resolved(doc: Text, c: Conflict, side: "current" | "incoming" | "both") {
  const lines = (from: number, to: number) => (from < to ? doc.sliceString(doc.line(from).from, doc.line(to).from) : "");
  const current = lines(c.start + 1, c.base || c.middle), incoming = lines(c.middle + 1, c.end);
  const to = c.end < doc.lines ? doc.line(c.end + 1).from : doc.length;
  return { from: doc.line(c.start).from, to, insert: side === "current" ? current : side === "incoming" ? incoming : current + incoming };
}
class ConflictBar extends WidgetType {
  constructor(readonly at: number, readonly ask: ((from: number, to: number) => void) | null) { super(); }
  eq(other: ConflictBar) { return other.at === this.at; }
  toDOM(view: EditorView) {
    const bar = document.createElement("div");
    bar.className = "cm-inline-bar cm-conflict-bar";
    // Its place is looked up on click, because edits above move it.
    const here = () => { const line = view.state.doc.lineAt(view.posAtDOM(bar)).number; return conflictsIn(view.state.doc).find((c) => c.start >= line); };
    for (const [label, side] of [["Keep current", "current"], ["Keep incoming", "incoming"], ["Keep both", "both"]] as const)
      bar.append(button(label, () => { const c = here(); if (c) view.dispatch({ changes: resolved(view.state.doc, c, side), userEvent: "input.resolve" }); view.focus(); }));
    if (this.ask) bar.append(button("Ask the agent", () => { const c = here(); if (c) this.ask!(c.start, c.end); }));
    return bar;
  }
  ignoreEvent() { return true; }
}
export function mergeConflicts(ask: ((from: number, to: number) => void) | null): Extension {
  const draw = (doc: Text): { any: boolean; set: DecorationSet } => {
    const list = conflictsIn(doc), build = new RangeSetBuilder<Decoration>();
    for (const c of list) for (let n = c.start; n <= c.end; n++) {
      const from = doc.line(n).from, side = n === c.start || n === c.middle || n === c.end || n === c.base ? "mark" : n < (c.base || c.middle) ? "current" : n < c.middle ? "base" : "incoming";
      if (n === c.start) build.add(from, from, Decoration.widget({ widget: new ConflictBar(c.start, ask), side: -1, block: true }));
      build.add(from, from, Decoration.line({ class: `cm-conflict-${side}` }));
    }
    return { any: !!list.length, set: build.finish() };
  };
  return StateField.define<{ any: boolean; set: DecorationSet }>({
    create: (state) => draw(state.doc),
    update: (value, tr) => {
      if (!tr.docChanged) return value;
      let added = value.any;
      tr.changes.iterChanges((_a, _b, _c, _d, text) => { added ||= text.length > 6 && text.toString().includes("<<<<<<< "); });
      return added ? draw(tr.state.doc) : value;
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.set),
  });
}
