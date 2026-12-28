// Editing a sent message starts a new version of the chat from there, after KokonutUI's AI Conversation Branches
// (MIT, https://kokonutui.com/docs/ai/ai-branches). The versions live in the task (store.ts, `forks`).
import { Brain, ChevronLeft, ChevronRight, Pencil, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Message } from "../store";
import { Collapse } from "../ui";

const icon = "interactive flex size-6 items-center justify-center rounded-md text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground disabled:opacity-40";

/** Under a message you sent: Edit, Go back, and the arrows between its versions. */
export function BranchControls({ at, count, locked, onEdit, onBack, onStep }: { at: number; count: number; locked: boolean; onEdit?: () => void; onBack?: () => void; onStep: (by: number) => void }) {
  return (
    // Takes no room of its own while there is only one version.
    <div className={`flex h-6 items-center justify-end gap-0.5 ${count > 1 ? "" : "-mb-7"}`}>
      {onEdit && <button type="button" aria-label="Edit message" title="Edit and start a new branch" disabled={locked} onClick={onEdit}
        className={`${icon} opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}><Pencil className="size-3" /></button>}
      {onBack && <button type="button" aria-label="Go back to before this message" title="Go back to before this message" disabled={locked} onClick={onBack}
        className={`${icon} opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}><Undo2 className="size-3" /></button>}
      {count > 1 && <>
        <button type="button" aria-label="Previous version" disabled={locked || at === 0} onClick={() => onStep(-1)} className={icon}><ChevronLeft className="size-3" /></button>
        <span className="min-w-7 text-center text-tiny text-muted-foreground tabular-nums">{at + 1}/{count}</span>
        <button type="button" aria-label="Next version" disabled={locked || at === count - 1} onClick={() => onStep(1)} className={icon}><ChevronRight className="size-3" /></button>
      </>}
    </div>
  );
}

export function EditMessage({ initial, onCancel, onSubmit }: { initial: string; onCancel: () => void; onSubmit: (text: string) => void }) {
  const [draft, setDraft] = useState(initial);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { area.current?.focus(); area.current?.setSelectionRange(initial.length, initial.length); }, []);
  const submit = () => { if (draft.trim()) onSubmit(draft.trim()); };
  return (
    <div className="message ml-auto w-full max-w-[85%] rounded-xl bg-accent p-2">
      <textarea ref={area} aria-label="Edit message" value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
          if (e.key === "Escape") { e.stopPropagation(); onCancel(); }
        }}
        className="block field-sizing-content max-h-60 min-h-12 w-full resize-none bg-transparent px-2 py-1 outline-none" />
      <div className="mt-1 flex flex-wrap items-center gap-2 px-2 text-tiny text-muted-foreground">
        <span className="min-w-0 flex-1">Starts a new branch of the chat. Files stay as they are.</span>
        <button type="button" onClick={onCancel} className="interactive rounded-md px-2 py-1 hover:text-foreground">Cancel</button>
        <button type="button" onClick={submit} disabled={!draft.trim()} className="interactive rounded-md bg-primary px-2 py-1 text-primary-foreground disabled:opacity-50">Send</button>
      </div>
    </div>
  );
}

/** What the model thought before it answered. Only Codex says it in words; without words nothing is shown. */
export function Thought({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="message text-tiny text-muted-foreground">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="interactive flex items-center gap-2 rounded-md px-2 py-1 hover:bg-accent hover:text-foreground">
        <Brain className="size-3" />Thought<ChevronRight className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      <Collapse open={open}><p className="ml-5 border-l line py-1 pl-3 whitespace-pre-wrap">{message.text}</p></Collapse>
    </div>
  );
}
