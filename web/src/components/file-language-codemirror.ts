// What a language adds to the editor: problems, suggestions, hover text, parameter hints and go to definition.
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { autocompletion, closeCompletion, insertCompletionText, pickedCompletion, snippet, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import { nextDiagnostic, previousDiagnostic, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { Decoration, EditorView, ViewPlugin, hoverTooltip, keymap, showTooltip, type DecorationSet, type Tooltip } from "@codemirror/view";
import type { LanguageBackend } from "./file-language-service";
import type { LanguageCompletion, LanguageProblem, LanguageSignature } from "./file-language-project";

export type LanguageCommand = "definitions" | "references" | "rename" | "problems" | "actions";
export const refreshLanguageDiagnostics = StateEffect.define<void>();

const element = (tag: string, className: string, text?: string) => { const el = document.createElement(tag); el.className = className; if (text !== undefined) el.textContent = text; return el; };

/** Hover text: code in a code font, the rest as plain paragraphs. The text is never read as HTML. */
export function describe(code: string, text: string) {
  const dom = element("div", "cm-describe");
  if (code) dom.append(element("pre", "", code));
  text.split(/```[^\n]*\n([\s\S]*?)```/g).forEach((part, i) => {
    if (!part.trim()) return;
    if (i % 2) { dom.append(element("pre", "", part.trimEnd())); return; }
    const block = element("div", "cm-describe-text");
    const clean = part.trim().replace(/^\s*(---|\*\*\*)\s*$/gm, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^#+\s*/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\\([_*`<>[\]])/g, "$1").replace(/\n{3,}/g, "\n\n");
    clean.split(/`([^`\n]+)`/).forEach((piece, j) => block.append(j % 2 ? element("code", "", piece) : piece));
    dom.append(block);
  });
  return dom;
}

const link = StateEffect.define<{ from: number; to: number } | null>();
/** Underlines the word that Ctrl+click would open. */
const linked = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, tr) => {
    value = value.map(tr.changes);
    for (const effect of tr.effects) if (effect.is(link)) value = effect.value ? Decoration.set([Decoration.mark({ class: "cm-definition-link" }).range(effect.value.from, effect.value.to)]) : Decoration.none;
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const hint = StateEffect.define<LanguageSignature | null>();
const hinted = StateField.define<Tooltip | null>({
  create: () => null,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(hint)) {
      const help = effect.value;
      if (!help) return null;
      return { pos: tr.state.selection.main.head, above: true, strictSide: true, create: () => {
        const dom = element("div", "cm-describe"), pre = element("pre", ""), at = help.params[help.param];
        if (at) pre.append(help.label.slice(0, at[0]), element("b", "", help.label.slice(at[0], at[1])), help.label.slice(at[1])); else pre.textContent = help.label;
        dom.append(pre);
        if (help.text) dom.append(element("div", "cm-describe-text", help.text));
        if (help.more > 0) dom.append(element("div", "cm-describe-more", `${help.more} more ${help.more === 1 ? "form" : "forms"}`));
        return { dom };
      } };
    }
    return value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
  },
  provide: (field) => showTooltip.from(field),
});

export function languageExtensions(backend: LanguageBackend, path: string, readOnly: boolean, call: {
  problems: (items: LanguageProblem[]) => void; failure: (error: string) => void; command: (name: LanguageCommand) => void;
  /** Hands a problem to the agent. */ fix: (problem: LanguageProblem) => void;
}): Extension {
  const word = (view: EditorView, event: MouseEvent) => { const at = view.posAtCoords({ x: event.clientX, y: event.clientY }); return at === null ? null : view.state.wordAt(at); };
  const complete = async (context: CompletionContext) => {
    const typed = context.matchBefore(/[\w$]+/), before = context.state.sliceDoc(context.pos - 1, context.pos);
    if (!context.explicit && !typed && !/[.:<"'/@#>]/.test(before)) return null;
    const text = context.state.doc.toString(), at = { path, text, position: context.pos };
    let answer: { incomplete: boolean; options: LanguageCompletion[] };
    try { answer = await backend.request({ method: "completions", ...at }); } catch { return null; }
    if (context.aborted || !answer.options.length) return null;
    return { from: typed?.from ?? context.pos, validFor: answer.incomplete ? undefined : /^[\w$]*$/, options: answer.options.map((c): Completion => {
      const resolve = () => backend.request<{ text: string; changes: { start: number; length: number; newText: string }[] }>({ method: "resolve", ...at, data: c.data });
      return { label: c.label, displayLabel: c.displayLabel, type: c.type, detail: c.detail, boost: c.boost,
        info: async () => { try { const { text } = await resolve(); return text ? describe("", text) : null; } catch { return null; } },
        apply: (view, completion, from, to) => {
          from = Math.min(c.from ?? from, from);
          const first = view.state.sliceDoc(0, from);
          if (c.snippet) snippet(c.snippet)(view, completion, from, to);
          else view.dispatch({ ...insertCompletionText(view.state, c.apply ?? c.label, from, to), annotations: pickedCompletion.of(completion) });
          // Added imports sit above the word, so they still fit while nothing above it changed.
          resolve().then(({ changes }) => {
            if (changes.length && view.state.sliceDoc(0, from) === first && changes.every((e) => e.start + e.length <= from)) view.dispatch({ changes: changes.map((e) => ({ from: e.start, to: e.start + e.length, insert: e.newText })) });
          }).catch(() => {});
        } };
    }) };
  };
  return [
    ViewPlugin.fromClass(class {
      timer: ReturnType<typeof setTimeout> | undefined;
      version = 0;
      dead = false;
      stops: (() => void)[] = [];
      constructor(readonly view: EditorView) {
        if (backend.watch) this.stops.push(backend.watch(path, view.state.doc.toString()));
        this.stops.push(backend.subscribe(() => this.schedule(50)));
        this.schedule(50);
      }
      schedule(wait: number) {
        clearTimeout(this.timer);
        const version = ++this.version;
        this.timer = setTimeout(async () => {
          const text = this.view.state.doc.toString();
          backend.sync?.(path, text);
          try {
            const items = await backend.request<LanguageProblem[]>({ method: "problems", path, text, position: 0 });
            if (this.dead || this.version !== version) return;
            const size = this.view.state.doc.length;
            this.view.dispatch(setDiagnostics(this.view.state, items.filter((d) => d.start <= size).map((d): Diagnostic => ({
              from: d.start, to: Math.min(size, d.start + Math.max(d.unused ? 0 : 1, d.length)), severity: d.severity, message: d.message, source: [d.source, d.code].filter(Boolean).join(" "),
              markClass: d.unused ? "cm-language-unused" : d.severity === "error" ? "cm-language-error" : d.severity === "warning" ? "cm-language-warning" : "cm-language-info",
              actions: readOnly || d.unused ? undefined : [{ name: "Ask the agent to fix it", apply: () => call.fix(d) }],
            }))));
            call.problems(items); call.failure("");
          } catch (e) { if (!this.dead && this.version === version) call.failure(e instanceof Error ? e.message : String(e)); }
        }, wait);
      }
      update(update: { docChanged: boolean; transactions: readonly { effects: readonly StateEffect<unknown>[] }[] }) {
        if (update.docChanged || update.transactions.some((t) => t.effects.some((e) => e.is(refreshLanguageDiagnostics)))) this.schedule(300);
      }
      destroy() { this.dead = true; clearTimeout(this.timer); this.stops.forEach((stop) => stop()); }
    }),
    ...(readOnly ? [] : [
      autocompletion({ override: [complete], activateOnTypingDelay: 60, icons: false, addToOptions: [{ position: 20, render: (completion) => element("span", `cm-kind cm-kind-${completion.type ?? "text"}`, (completion.type ?? "text").slice(0, 1).toUpperCase()) }] }),
      hinted,
      EditorView.updateListener.of((update) => {
        const open = update.state.field(hinted);
        const typed = update.transactions.some((t) => t.isUserEvent("input.type") || t.isUserEvent("input.complete"));
        const at = update.state.selection.main.head, last = update.state.sliceDoc(at - 1, at);
        const close = update.state.sliceDoc(at - 2, at);
        if (!(typed && /[(,]/.test(last) || typed && /^\(.$/.test(close) || open && (update.docChanged || update.selectionSet))) return;
        const { view } = update, text = update.state.doc.toString();
        backend.request<LanguageSignature | null>({ method: "signature", path, text, position: at }).then((help) => {
          if (view.state.selection.main.head === at && view.state.doc.length === text.length && (help || view.state.field(hinted, false))) view.dispatch({ effects: hint.of(help) });
        }).catch(() => {});
      }),
    ]),
    hoverTooltip(async (view, position) => {
      if (!view.state.wordAt(position)) return null;
      const text = view.state.doc.toString();
      try {
        const info = await backend.request<{ start: number; length: number; code: string; text: string } | null>({ method: "hover", path, text, position });
        if (!info || view.state.doc.toString() !== text) return null;
        return { pos: info.start, end: info.start + info.length, above: true, create: () => ({ dom: describe(info.code, info.text) }) };
      } catch { return null; }
    }, { hoverTime: 400 }),
    linked,
    EditorView.domEventHandlers({
      mousemove: (event, view) => { const at = event.ctrlKey ? word(view, event) : null; if (at || view.state.field(linked).size) view.dispatch({ effects: link.of(at && { from: at.from, to: at.to }) }); return false; },
      keyup: (event, view) => { if (event.key === "Control" && view.state.field(linked).size) view.dispatch({ effects: link.of(null) }); return false; },
      mousedown: (event, view) => {
        if (event.button !== 0 || !event.ctrlKey || event.altKey || event.shiftKey || !word(view, event)) return false;
        const at = view.posAtCoords({ x: event.clientX, y: event.clientY })!;
        event.preventDefault();
        view.dispatch({ selection: { anchor: at }, effects: link.of(null) });
        call.command("definitions");
        return true;
      },
    }),
    keymap.of([
      { key: "F12", run: () => { call.command("definitions"); return true; } },
      { key: "Shift-F12", run: () => { call.command("references"); return true; } },
      { key: "F8", run: nextDiagnostic, shift: previousDiagnostic },
      ...(!readOnly ? [{ key: "F2", run: () => { call.command("rename"); return true; } }, { key: "Mod-.", run: () => { call.command("actions"); return true; } },
        { key: "Escape", run: (view: EditorView) => { if (!view.state.field(hinted)) return false; view.dispatch({ effects: hint.of(null) }); closeCompletion(view); return true; } }] : []),
    ]),
  ];
}
