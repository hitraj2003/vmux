import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { autocompletion, completionKeymap, type Completion } from "@codemirror/autocomplete";
import { Decoration, EditorView, ViewPlugin, hoverTooltip, keymap, type DecorationSet } from "@codemirror/view";
import type { acquireLanguageService } from "./file-language-service";
import type { LanguageProblem } from "./file-language-project";

type Service = ReturnType<typeof acquireLanguageService>["service"];
export type LanguageCommand = "definitions" | "references" | "rename" | "problems" | "actions";
export const refreshLanguageDiagnostics = StateEffect.define<void>();

export function languageExtensions(service: Service, path: string, readOnly: boolean,
  problems: (items: LanguageProblem[]) => void, failure: (error: string) => void, command: (name: LanguageCommand) => void): Extension {
  const diagnostics = StateEffect.define<LanguageProblem[]>();
  const marks = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update: (value, transaction) => {
      value = value.map(transaction.changes);
      for (const effect of transaction.effects) if (effect.is(diagnostics)) {
        value = Decoration.set(effect.value.filter((d) => d.start < transaction.state.doc.length).map((d) => Decoration.mark({
          class: d.severity === "error" ? "cm-language-error" : "cm-language-warning", attributes: { title: d.message },
        }).range(d.start, Math.min(transaction.state.doc.length, d.start + Math.max(1, d.length)))), true);
      }
      return value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
  return [marks, EditorView.baseTheme({
    ".cm-language-error": { textDecoration: "underline wavy var(--destructive)", textUnderlineOffset: "calc(var(--space-4) / 2)" },
    ".cm-language-warning": { textDecoration: "underline wavy var(--status-review)", textUnderlineOffset: "calc(var(--space-4) / 2)" },
    ".cm-tooltip": { backgroundColor: "var(--popover)", color: "var(--foreground)", borderColor: "var(--border)", fontSize: "var(--text-body-small)" },
    ".cm-tooltip-autocomplete ul li[aria-selected=true]": { backgroundColor: "var(--accent)", color: "var(--foreground)" },
  }), ViewPlugin.fromClass(class {
    timer: ReturnType<typeof setTimeout> | undefined;
    version = 0;
    dead = false;
    constructor(readonly view: EditorView) { this.schedule(); }
    schedule() {
      clearTimeout(this.timer);
      const version = ++this.version;
      this.timer = setTimeout(async () => {
        const text = this.view.state.doc.toString();
        try {
          const items = await service.request<LanguageProblem[]>({ method: "problems", path, text, position: 0 });
          if (this.dead || this.version !== version) return;
          this.view.dispatch({ effects: diagnostics.of(items) }); problems(items); failure("");
        } catch (e) { if (!this.dead && this.version === version) failure(String(e)); }
      }, 400);
    }
    update(update: { docChanged: boolean; transactions: readonly { effects: readonly StateEffect<unknown>[] }[] }) {
      if (update.docChanged || update.transactions.some((t) => t.effects.some((e) => e.is(refreshLanguageDiagnostics)))) this.schedule();
    }
    destroy() { this.dead = true; clearTimeout(this.timer); }
  }), ...(readOnly ? [] : [autocompletion({ override: [async (context) => {
    const word = context.matchBefore(/[\w$]+/);
    if (!context.explicit && !word && context.state.sliceDoc(context.pos - 1, context.pos) !== ".") return null;
    try {
      const options = await service.request<Completion[]>({ method: "completions", path, text: context.state.doc.toString(), position: context.pos });
      return { from: word?.from ?? context.pos, options, validFor: /^[\w$]*$/ };
    } catch (e) { failure(String(e)); return null; }
  }] }), keymap.of(completionKeymap)]), hoverTooltip(async (view, position) => {
    const text = view.state.doc.toString();
    try {
      const info = await service.request<{ start: number; length: number; text: string } | null>({ method: "hover", path, text, position });
      if (!info || view.state.doc.toString() !== text) return null;
      return { pos: info.start, end: info.start + info.length, create: () => {
        const dom = document.createElement("pre"); dom.className = "whitespace-pre-wrap p-2 font-mono text-small"; dom.textContent = info.text; return { dom };
      } };
    } catch (e) { failure(String(e)); return null; }
  }), keymap.of([
    { key: "F12", run: () => { command("definitions"); return true; } },
    { key: "Shift-F12", run: () => { command("references"); return true; } },
    ...(!readOnly ? [{ key: "F2", run: () => { command("rename"); return true; } }, { key: "Mod-.", run: () => { command("actions"); return true; } }] : []),
  ])];
}
