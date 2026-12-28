// Rewrites the selected text of a file in place, after KokonutUI's AI Inline Edit (MIT,
// https://kokonutui.com/docs/ai/ai-inline-edit), drawn over the file editor.
// Suggestions stay outside the document until Keep, so autosave cannot persist rejected edits.
import { Compartment, EditorState, Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, type DecorationSet } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { ArrowUp, PenLine, RotateCw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ask } from "../engine";
import { useVmuxSettings } from "../settings/store";

const PROSE = ["Shorter", "Clearer", "Friendlier", "Fix grammar"];
const CODE = ["Simplify", "Fix bugs", "Add comments", "Handle errors"];
const button = "interactive rounded-md px-2 py-1 text-small hover:bg-accent disabled:opacity-50";
const around = 4000;

function promptFor(path: string, before: string, selected: string, after: string, instruction: string, last: string) {
  return `Rewrite the selected part of the file ${path}.
Instruction: ${instruction}
${last ? `\nThe user did not want this version, so give a different one:\n<rejected>\n${last}\n</rejected>\n` : ""}
Reply with only the text that replaces the selection: no explanation and no code fences. Keep its indentation and language. Any rules about a short or special chat style do not apply to this text.

<before>
${before}
</before>
<selection>
${selected}
</selection>
<after>
${after}
</after>`;
}

/** The answer without a code fence the model added anyway, with the line ends of the selection. */
function clean(answer: string, selected: string) {
  const fence = /^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(answer);
  const text = fence && !selected.trimStart().startsWith("```") ? fence[1] : answer;
  return selected.match(/^\n*/)![0] + text.replace(/^\n+|\s+$/g, "") + selected.match(/\s*$/)![0];
}

type Phase = "idle" | "prompt" | "working" | "review";

const lock = new Compartment();
const mark = StateEffect.define<{ from: number; to: number } | null>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    value = value.map(transaction.changes);
    for (const effect of transaction.effects) if (effect.is(mark)) {
      value = effect.value && effect.value.from < effect.value.to
        ? Decoration.set([Decoration.mark({ class: "inline-edit-new" }).range(effect.value.from, effect.value.to)]) : Decoration.none;
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
export const inlineEditExtensions = [lock.of([]), marks];

export function InlineEdit({ editor, path }: { editor: EditorView; path: string }) {
  const prefs = useVmuxSettings();
  const [phase, setPhase] = useState<Phase>("idle");
  const [selected, setSelected] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState("");
  const [old, setOld] = useState("");
  const job = useRef<AbortController>(undefined);
  const range = useRef<{ from: number; to: number }>(undefined);
  const bindings = useRef(new Compartment());
  const result = useRef("");
  const actions = /\.(md|markdown|mdx|txt)$/i.test(path) ? PROSE : CODE;

  const open = useRef(() => {});
  open.current = () => {
    const at = editor.state.selection.main;
    if (at.empty || phase === "working" || phase === "review") return;
    range.current = { from: at.from, to: at.to };
    setError("");
    setPhase("prompt");
  };
  useEffect(() => {
    setSelected(!editor.state.selection.main.empty);
    const extensions = [
      EditorView.updateListener.of((update) => {
        if (update.selectionSet) setSelected(!update.state.selection.main.empty);
        if (update.docChanged && range.current) range.current = {
          from: update.changes.mapPos(range.current.from, -1), to: update.changes.mapPos(range.current.to, 1),
        };
      }),
      keymap.of([{ key: "Alt-i", run: () => { open.current(); return true; } }, { key: "Mod-i", run: () => { open.current(); return true; } }]),
    ];
    const installed = bindings.current.get(editor.state) !== undefined;
    editor.dispatch({ effects: installed ? bindings.current.reconfigure(extensions)
      : StateEffect.appendConfig.of(bindings.current.of(extensions)) });
    return () => { job.current?.abort(); editor.dispatch({ effects: bindings.current.reconfigure([]) }); };
  }, [editor]);

  const setReadOnly = (value: boolean) => editor.dispatch({ effects: lock.reconfigure(value
    ? Prec.highest([EditorState.readOnly.of(true), EditorView.editable.of(false)]) : []) });
  const close = () => {
    editor.dispatch({ effects: mark.of(null) });
    setReadOnly(false);
    setPhase("idle"); setInstruction(""); result.current = "";
    editor.focus();
  };
  const replace = (text: string) => {
    const at = range.current!;
    setReadOnly(false);
    const insert = editor.state.toText(text);
    editor.dispatch({ changes: { from: at.from, to: at.to, insert }, annotations: isolateHistory.of("full") });
    range.current = { from: at.from, to: at.from + insert.length };
  };
  const discard = close;
  const keep = () => { replace(result.current); close(); };

  const rewrite = async (wish: string, again = false) => {
    if (!wish.trim()) return;
    const last = again ? result.current : "";
    editor.dispatch({ effects: mark.of(null) });
    const at = range.current!;
    const text = editor.state.sliceDoc(at.from, at.to);
    const all = editor.state.doc;
    const { from, to } = at;
    setOld(text); setInstruction(wish); setError(""); setPhase("working");
    // The place of the selection must not move while the model writes.
    setReadOnly(true);
    const controller = new AbortController();
    job.current = controller;
    try {
      const answer = await ask(promptFor(path, all.sliceString(Math.max(0, from - around), from), text, all.sliceString(to, to + around), wish, last),
        String(prefs.values["agents.defaultModel"] || "Opus 5.6"), path.replace(/[\\/][^\\/]*$/, ""), controller.signal);
      if (controller.signal.aborted) return;
      result.current = clean(answer, text);
      editor.dispatch({ effects: [mark.of(range.current!), EditorView.scrollIntoView(range.current!.from, { y: "center" })] });
      setReadOnly(true);
      setPhase("review");
    } catch (e) {
      if (controller.signal.aborted) return;
      setReadOnly(false);
      setError(e instanceof Error ? e.message : String(e));
      setPhase("prompt");
    }
  };
  const stop = () => { job.current?.abort(); setReadOnly(false); setPhase("prompt"); };

  if (phase === "idle" && !selected) return null;
  return (
    <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 flex justify-center">
      {phase === "idle" ? (
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => open.current()}
          className="surface-raised interactive pointer-events-auto flex items-center gap-2 rounded-md px-3 py-1 text-small">
          <PenLine className="size-3" />Edit with AI<kbd className="text-tiny text-muted-foreground">Alt+I</kbd>
        </button>
      ) : (
        <div role="dialog" aria-label="Edit with AI" className="surface-raised pointer-events-auto w-full max-w-lg rounded-xl p-2"
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); if (phase === "working") stop(); else if (phase === "review") discard(); else close(); } }}>
          {phase === "review" ? <>
            <p className="max-h-32 overflow-auto px-2 py-1 font-mono text-tiny whitespace-pre-wrap text-muted-foreground line-through">{old}</p>
            <pre aria-label="Proposed replacement" className="max-h-60 overflow-auto rounded-md bg-review-bg px-2 py-1 font-mono text-tiny whitespace-pre-wrap text-foreground">{result.current}</pre>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <span className="min-w-24 flex-1 truncate px-2 text-tiny text-muted-foreground">{instruction}</span>
              <button type="button" aria-label="Try again" title="Try again" onClick={() => rewrite(instruction, true)} className={button}><RotateCw className="size-4" /></button>
              <button type="button" onClick={discard} className={button}>Discard</button>
              <button type="button" autoFocus onClick={keep} className="interactive rounded-md bg-primary px-3 py-1 text-small text-primary-foreground">Keep</button>
            </div>
          </> : <>
            <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (phase === "prompt") rewrite(instruction); }}>
              <input autoFocus aria-label="How to change the selection" placeholder="How should the selection change?" value={instruction} readOnly={phase === "working"}
                onChange={(e) => setInstruction(e.target.value)} className="min-w-0 flex-1 bg-transparent px-2 py-1 text-small outline-none placeholder:text-muted-foreground" />
              {phase === "working"
                ? <button type="button" aria-label="Stop" title="Stop (Esc)" onClick={stop} className={button}><Square className="size-4" /></button>
                : <button type="submit" aria-label="Rewrite" disabled={!instruction.trim()} className={button}><ArrowUp className="size-4" /></button>}
            </form>
            {phase === "working" ? <p role="status" className="px-2 py-1 text-tiny text-muted-foreground">Rewriting…</p>
              : <div className="flex flex-wrap gap-1">{actions.map((a) => <button key={a} type="button" onClick={() => rewrite(a)} className={`${button} text-muted-foreground`}>{a}</button>)}</div>}
            {error && <p role="alert" className="px-2 py-1 text-tiny text-destructive">{error}</p>}
          </>}
        </div>
      )}
    </div>
  );
}
