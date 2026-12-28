// Go back to an earlier message, like /rewind in Claude Code: the chat, the files, or both. The engine keeps every
// file from before and after each turn (engine/src/review.rs, `restore`); what is replaced is kept too, for Undo.
import { Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { send } from "../engine";
import { laterReviews, type Back, type Mark, type Message, type Review, type State, type Task } from "../store";
import { Button, Checkbox, Dialog } from "../ui";
import { PickList } from "./pick-list";
import { splitAttachments } from "./prompt-input";

interface Restored { files: { path: string; name: string; state: "ready" | "same" | "changed" | "restored" | "failed"; reviews: string[] }[]; missing: number; undo?: string }

/** Asks the engine to put files back; with `check` it only says what would happen. */
export function restoreFiles(id: string, steps: { review: string; skip?: string[] }[], { check = false, overwrite = false } = {}): Promise<Restored> {
  if (!steps.length) return Promise.resolve({ files: [], missing: 0 });
  const request = `restore-${Date.now()}-${Math.random()}`;
  return new Promise((resolve, reject) => {
    const end = (finish: () => void) => { clearTimeout(timer); window.removeEventListener("wmux:restored", on); finish(); };
    const timer = setTimeout(() => end(() => reject(new Error("No answer from the Vmux engine. If Vmux was updated, restart it."))), 60000);
    const on = (e: Event) => {
      const answer = (e as CustomEvent<Restored & { request: string; error?: string }>).detail;
      if (answer.request === request) end(() => (answer.error ? reject(new Error(answer.error)) : resolve(answer)));
    };
    window.addEventListener("wmux:restored", on);
    send({ op: "restore", id, request, steps, check, overwrite }).catch((e) => end(() => reject(e)));
  });
}

const steps = (found: { task: string; review: Review }[]) => found.map(({ review }) => ({ review: review.id, skip: Object.entries(review.decisions).filter(([, d]) => d === "rejected").map(([path]) => path) }));

export interface Went { message?: number; undo?: string; marks: Mark[] }

/** What to put back, for the message in `at`. */
export function GoBackDialog({ state, task, at: open, onClose, onDone, onProblem }: {
  state: State; task: Task; at?: Message; onClose: () => void; onDone: (went: Went) => void; onProblem: (text: string) => void;
}) {
  // The last message stays on screen while the dialog fades out.
  const last = useRef(open);
  if (open) last.current = open;
  const at = last.current;
  const [look, setLook] = useState<Restored | null>(null);
  const [failed, setFailed] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !at) return;
    let live = true;
    setLook(null); setFailed(""); setOverwrite(false); setBusy(false);
    restoreFiles(task.id, steps(laterReviews(state, task, at.id)), { check: true }).then((found) => { if (live) setLook(found); }, (e) => { if (live) setFailed(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [open]);
  const files = look?.files ?? [], ready = files.filter((f) => f.state === "ready"), changed = files.filter((f) => f.state === "changed"), stuck = files.filter((f) => f.state === "failed");
  const some = ready.length > 0 || changed.length > 0, chat = at?.turns !== undefined;
  const canFiles = ready.length > 0 || (overwrite && changed.length > 0);
  const go = async (withChat: boolean, withFiles: boolean) => {
    if (!at || busy) return;
    if (!withFiles) { onDone({ message: at.id, marks: [] }); onClose(); return; }
    setBusy(true);
    try {
      const later = laterReviews(state, task, at.id), done = await restoreFiles(task.id, steps(later), { overwrite });
      const put = done.files.filter((f) => f.state === "restored" || f.state === "same");
      const marks = later.flatMap(({ task: owner, review }) => review.files.filter((f) => review.decisions[f.path] !== "rejected" && put.some((p) => p.name === f.path && p.reviews.includes(review.id)))
        .map((f): Mark => ({ task: owner, review: review.id, path: f.path, before: review.decisions[f.path] })));
      onDone({ ...(withChat ? { message: at.id } : {}), undo: done.undo, marks });
      const bad = done.files.filter((f) => f.state === "failed");
      if (bad.length) onProblem(`Not put back: ${bad.map((f) => f.name).join(", ")}`);
      onClose();
    } catch (e) { setFailed(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  const names = (list: Restored["files"]) => (
    <ul className="mt-1 max-h-40 overflow-auto">{list.map((f) => <li key={f.path} title={f.path} className="truncate font-mono text-tiny text-muted-foreground">{f.name}</li>)}</ul>
  );
  const count = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
  return (
    <Dialog open={!!open} onClose={onClose} title="Go back to before this message" footer={<>
      <Button onClick={onClose}>Cancel</Button>
      {some && <Button disabled={busy || !canFiles} onClick={() => void go(false, true)}>Files only</Button>}
      {chat && <Button variant={some ? undefined : "primary"} disabled={busy || (!look && !failed)} onClick={() => void go(true, false)}>Chat only</Button>}
      {chat && some && <Button variant="primary" disabled={busy || !canFiles} onClick={() => void go(true, true)}>Chat and files</Button>}
    </>}>
      <div className="flex flex-col gap-3 text-small">
        <p className="line-clamp-3 rounded-md bg-muted px-3 py-2 break-words whitespace-pre-wrap">{at && splitAttachments(at.text).text}</p>
        {chat ? <p>This message and everything after it leave the chat. You can edit it and send it again.</p>
          : <p>The chat was compacted after this message, so only the files can go back.</p>}
        {!look && !failed && <p role="status" className="text-muted-foreground">Checking the files</p>}
        {failed && <p role="alert" className="text-destructive">{failed}</p>}
        {ready.length > 0 && <div><p>{count(ready.length)} {ready.length === 1 ? "goes" : "go"} back to how {ready.length === 1 ? "it was" : "they were"}:</p>{names(ready)}</div>}
        {changed.length > 0 && <div>
          <p>{count(changed.length)} changed after the agent was done, by you or another agent. {overwrite ? "Those changes will be replaced." : "Kept as is."}</p>{names(changed)}
          <label className="mt-2 flex cursor-pointer items-center gap-2"><Checkbox checked={overwrite} onChange={setOverwrite} label="Put these back too" /><span onClick={() => setOverwrite(!overwrite)}>Put these back too</span></label>
        </div>}
        {stuck.length > 0 && <div><p>{count(stuck.length)} can't be put back:</p>{names(stuck)}</div>}
        {look && !some && <p className="text-muted-foreground">{look.missing ? "The saved copies of these turns were deleted. Vmux keeps them for 30 days." : "No files to put back."}</p>}
        {look && some && look.missing > 0 && <p className="text-muted-foreground">Some turns are older than 30 days. Their copies were deleted, so those changes stay.</p>}
        <p className="text-tiny text-muted-foreground">Files that only terminal commands changed stay as they are.</p>
      </div>
    </Dialog>
  );
}

/** The messages you sent, newest first. Opened with Escape twice in an empty message box, or /rewind. */
export function GoBackList({ task, open, onClose, onPick }: { task: Task; open: boolean; onClose: () => void; onPick: (message: Message) => void }) {
  const sent = open ? task.messages.filter((m) => m.role === "user").reverse() : [];
  return <PickList open={open} title="Go back to an earlier message" placeholder="Find a message" empty="No messages yet." onClose={onClose}
    items={sent.map((m) => ({ id: String(m.id), label: splitAttachments(m.text).text.replace(/\s+/g, " "), detail: m.at ? new Date(m.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : undefined }))}
    onPick={(item) => { const found = sent.find((m) => String(m.id) === item.id); if (found) onPick(found); }} />;
}

/** Above the message box after going back, until the next message is sent. */
export function WentBack({ back, onUndo }: { back: Back; onUndo: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div role="status" className="surface-raised mb-2 flex items-center gap-3 rounded-xl px-4 py-2 text-small">
      <Undo2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">{!back.tail ? "Files were put back." : back.undo.length ? "The chat and its files went back." : "The chat went back. The files stay as they are."}</span>
      <Button variant="ghost" disabled={busy} onClick={() => { setBusy(true); void onUndo().finally(() => setBusy(false)); }}>Undo</Button>
    </div>
  );
}
