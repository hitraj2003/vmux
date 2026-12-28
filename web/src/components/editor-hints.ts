// Names of parameters and types that the language knows, shown small inside the text. They are not part of the file.
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { LanguageHint } from "./file-language-project";
import type { LanguageBackend } from "./file-language-service";

const LONGEST = 40;
/** Files with very long lines, such as minified ones, ask for no more text than this at once. */
const MOST = 60_000;

class Hint extends WidgetType {
  constructor(readonly hint: LanguageHint) { super(); }
  eq(other: Hint) { return other.hint.text === this.hint.text && other.hint.kind === this.hint.kind; }
  toDOM() {
    const el = document.createElement("span"), { text, kind, before, after } = this.hint;
    el.className = `cm-hint${before ? " cm-hint-before" : ""}${after ? " cm-hint-after" : ""}`;
    el.dataset.kind = kind;
    el.textContent = text.length > LONGEST ? `${text.slice(0, LONGEST - 1)}…` : text;
    if (text.length > LONGEST) el.title = text;
    // Screen readers read the line as it is in the file.
    el.setAttribute("aria-hidden", "true");
    return el;
  }
  ignoreEvent() { return false; }
}

const show = StateEffect.define<DecorationSet>();
const shown = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, tr) => {
    value = value.map(tr.changes);
    for (const effect of tr.effects) if (effect.is(show)) value = effect.value;
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function inlayHints(backend: LanguageBackend, path: string, kinds: "parameters" | "all"): Extension {
  return [shown, ViewPlugin.fromClass(class {
    timer: ReturnType<typeof setTimeout> | undefined;
    version = 0;
    dead = false;
    stop: () => void;
    constructor(readonly view: EditorView) { this.stop = backend.subscribe(() => this.schedule(400)); this.schedule(100); }
    update(update: ViewUpdate) { if (update.docChanged || update.viewportChanged) this.schedule(update.docChanged ? 400 : 120); }
    schedule(wait: number) {
      clearTimeout(this.timer);
      const version = ++this.version;
      this.timer = setTimeout(async () => {
        const { doc } = this.view.state, { from, to } = this.view.viewport;
        try {
          const found = await backend.request<LanguageHint[]>({ method: "hints", path, text: doc.toString(), position: from, end: Math.min(to, from + MOST) });
          // Text or place moved on while the answer was made: the next round draws it.
          if (this.dead || this.version !== version || this.view.state.doc !== doc) return;
          const marks = found.filter((h) => h.at >= from && h.at <= to && (kinds === "all" || h.kind === "parameter"))
            .map((h) => Decoration.widget({ widget: new Hint(h), side: h.kind === "parameter" ? -1 : 1 }).range(h.at));
          if (marks.length || this.view.state.field(shown).size) this.view.dispatch({ effects: show.of(Decoration.set(marks, true)) });
        } catch { /* Hints are extra; problems and the status line report a broken service. */ }
      }, wait);
    }
    destroy() { this.dead = true; clearTimeout(this.timer); this.stop(); }
  })];
}
