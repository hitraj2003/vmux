// Source control like VS Code's: branch picker, sync, stash, commit with amend / push / undo,
// Staged Changes and Changes groups with stage, unstage and discard, and a History view.
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Cloud, File, GitBranch, GitCommitHorizontal, Minus, MoreHorizontal, Plus, RefreshCw, RotateCw, Search, Undo2, X } from "lucide-react";
import { IconButton } from "./icon-button";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  changeLetter, gitBranches, gitCommit, gitCommitFiles, gitDiscard, gitLog, gitStage, gitStash, gitSwitch, gitSync, gitUndoCommit,
  type Branch, type Change, type CommitInfo, type GitStatus,
  type RevisionDiff,
} from "../api";
import { commitFiles } from "./file-git";
import { cn } from "../lib/utils";
import { askFirst } from "./ask-first";
import { openMenu, useFileMenu } from "./context-menu";
import { Floating } from "./floating";
import { Button, small } from "../ui";

export interface GitHandle { status: GitStatus | null; error?: string; loading?: boolean; refresh: () => void }

const LETTER_COLOR: Record<string, string> = { M: "text-review", A: "text-active", U: "text-active", D: "text-destructive", R: "text-primary" };
const isConflict = (c: Change) => ["UU", "AA", "DD", "AU", "UA", "DU", "UD"].includes(c.code);
const isStaged = (c: Change) => !isConflict(c) && c.code[0] !== " " && c.code !== "??";
const isUnstaged = (c: Change) => !isConflict(c) && (c.code === "??" || c.code[1] !== " ");
const split = (path: string) => { const p = path.split(/[\\/]/); return { name: p.pop() ?? path, dir: p.join("/") }; };

/** Runs a git action, shows its first output line or error, refreshes status. */
function useRunner(git: GitHandle) {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const lock = useRef(false);
  const run = async (label: string, action: () => Promise<unknown>, done?: string) => {
    if (lock.current) { setNote({ text: "Another git action is still running.", error: true }); return; }
    lock.current = true;
    setBusy(label); setNote(null);
    try {
      const out = await action();
      const line = typeof out === "string" ? out.split("\n").find((l) => l.trim()) : "";
      setNote({ text: done ?? line ?? "Done." });
    } catch (e) { setNote({ text: String(e).slice(0, 400), error: true }); }
    lock.current = false;
    setBusy("");
    git.refresh();
    window.dispatchEvent(new Event("wmux:git-changed"));
  };
  return { busy, note, run, setNote };
}

/** Small menu anchored to a button. */
export function Menu({ label, trigger, items, align = "end", className }: {
  className?: string;
  label: string; trigger: ReactNode; align?: "start" | "end";
  items: ({ label: string; hint?: string; danger?: boolean; disabled?: boolean; run: () => void } | "-")[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = () => { setOpen(false); triggerRef.current?.focus(); };
  const prefix = useRef({ text: "", time: 0 });
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node)) dismiss(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Tab") dismiss(); if (e.key === "Escape") { e.preventDefault(); dismiss(); } };
    const frame = requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus());
    window.addEventListener("mousedown", close); window.addEventListener("keydown", key);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button ref={triggerRef} aria-haspopup="menu" aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className={cn("interactive flex h-8 items-center rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground", className)}>{trigger}</button>
      <Floating open={open} anchor={triggerRef} panel={panel} align={align}><AnimatePresence>
        {open && (
          <motion.ul role="menu" onKeyDown={(e) => {
            const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
            if (!buttons.length) return;
            const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
            let next = -1;
            if (e.key === "ArrowDown") next = (at + 1) % buttons.length;
            else if (e.key === "ArrowUp") next = (at - 1 + buttons.length) % buttons.length;
            else if (e.key === "Home") next = 0;
            else if (e.key === "End") next = buttons.length - 1;
            else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
              prefix.current.text = Date.now() - prefix.current.time < 700 ? prefix.current.text + e.key : e.key;
              prefix.current.time = Date.now();
              next = buttons.findIndex((b) => b.textContent?.toLowerCase().startsWith(prefix.current.text.toLowerCase()));
            }
            if (next >= 0) { e.preventDefault(); buttons[next].focus(); }
          }} initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={small}
            className={"surface-raised min-h-0 w-60 overflow-auto rounded-lg p-1"}>
            {items.map((item, i) => item === "-" ? <li key={i} className="my-1 border-t line" /> : (
              <li key={i}>
                <button role="menuitem" title={item.hint} disabled={item.disabled} tabIndex={-1} onClick={() => { dismiss(); item.run(); }}
                  className={cn("interactive flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-small hover:bg-accent disabled:opacity-50", item.danger && "text-destructive")}>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.hint && <span className="max-w-1/2 truncate text-tiny text-muted-foreground">{item.hint}</span>}
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence></Floating>
    </div>
  );
}

/** Branch switcher: search, local and remote branches, create a new branch. Used in the side panel and on the start page. */
export function BranchPicker({ folder, branch, onChanged, compact }: { folder: string; branch: string; onChanged: () => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setQuery(""); setError(""); setActive(0);
    gitBranches(folder).then(setBranches).catch((e) => setError(String(e)));
    requestAnimationFrame(() => input.current?.focus());
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open, folder]);
  useEffect(() => { panel.current?.querySelector(`#branch-option-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, query]);
  const q = query.trim();
  const list = branches.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => Number(a.remote) - Number(b.remote));
  const valid = /^[\w./-]+$/.test(q) && !q.endsWith("/") && !branches.some((b) => b.name === q);
  const go = async (name: string, create = false) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await gitSwitch(folder, name, create); setOpen(false); onChanged(); window.dispatchEvent(new Event("wmux:git-changed")); }
    catch (e) { setError(String(e).slice(0, 300)); }
    setBusy(false);
  };
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((v) => !v)} title="Switch branch" aria-expanded={open}
        className={cn("interactive flex max-w-60 items-center gap-2 rounded-md px-2 py-1 text-small hover:bg-accent hover:text-foreground", compact ? "text-muted-foreground" : "")}>
        <GitBranch className="size-4 shrink-0" /><span className="truncate">{branch || "No branch"}</span><ChevronDown className="size-3 shrink-0" />
      </button>
      <Floating open={open} anchor={ref} panel={panel}><AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={small}
            className="surface-raised flex min-h-0 w-80 flex-col rounded-lg p-1">
            <label className="flex items-center gap-2 border-b line px-2 pb-1">
              <Search className="size-4 text-muted-foreground" />
              <input aria-label="Filter branches" role="combobox" aria-expanded={open} aria-controls="branch-options" aria-activedescendant={`branch-option-${active}`} ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} placeholder="Branch name, or a new one to create"
                onKeyDown={(e) => {
                  if (e.key === "Escape") setOpen(false);
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const count = list.length + Number(valid); setActive((i) => count ? (i + (e.key === "ArrowDown" ? 1 : -1) + count) % count : 0); }
                  if (e.key === "Enter") { e.preventDefault(); if (list[active]) { if (!list[active].current) void go(list[active].name); } else if (valid && active === list.length) void go(q, true); }
                }}
                className="h-8 min-w-0 flex-1 bg-transparent text-small outline-none placeholder:text-muted-foreground" />
            </label>
            <ul id="branch-options" role="listbox" aria-label="Branches" className="max-h-80 min-h-0 overflow-auto py-1">
              {[false, true].map((remote) => {
                const group = list.filter((b) => b.remote === remote);
                if (!group.length) return null;
                return (
                  <li key={String(remote)}>
                    <p className="px-2 pt-2 pb-1 text-tiny text-muted-foreground">{remote ? "Remote branches" : "Branches"}</p>
                    {group.map((b) => (
                      <button role="option" id={`branch-option-${list.indexOf(b)}`} aria-selected={active === list.indexOf(b)} key={b.name} disabled={busy || b.current} onClick={() => go(b.name)}
                        className={cn("interactive flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-small hover:bg-accent disabled:opacity-100", active === list.indexOf(b) && "bg-accent")}>
                        {remote ? <Cloud className="size-4 shrink-0 text-muted-foreground" /> : <GitBranch className="size-4 shrink-0 text-muted-foreground" />}
                        <span className="min-w-0 flex-1 truncate">{b.name}</span>
                        {b.current && <Check className="size-4 text-primary" />}
                      </button>
                    ))}
                  </li>
                );
              })}
              {valid && (
                <li role="option" id={`branch-option-${list.length}`} aria-selected={active === list.length}><button disabled={busy} onClick={() => go(q, true)} className={cn("interactive flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-small hover:bg-accent", active === list.length && "bg-accent")}>
                  <Plus className="size-4 text-primary" />Create branch <span className="font-medium">{q}</span>
                </button></li>
              )}
              {!list.length && !valid && <li className="px-2 py-2 text-small text-muted-foreground">No branch matches.</li>}
            </ul>
            {error && <p className="border-t line px-2 py-1.5 text-tiny text-destructive">{error}</p>}
          </motion.div>
        )}
      </AnimatePresence></Floating>
    </div>
  );
}

export function SourceControl({ git, folder, onOpenDiff, onOpenFile, onGenerate }: {
  git: GitHandle; folder: string; onOpenDiff: (c: Change, staged: boolean) => void; onOpenFile: (path: string) => void; onGenerate: () => Promise<string>;
}) {
  const [message, setMessage] = useState("");
  const { busy, note, run, setNote } = useRunner(git);
  const status = git.status;
  const changes = status?.changes ?? [];
  const staged = useMemo(() => changes.filter(isStaged), [changes]);
  const conflicts = changes.filter(isConflict);
  const unstaged = useMemo(() => changes.filter(isUnstaged), [changes]);
  // Only errors take a row: a background read must not move the page.
  const feedback = git.error ? <div role="status" className="px-4 py-2 text-small"><p className="text-destructive">{git.error}</p>{status && <p className="text-muted-foreground">Showing last successful status.</p>}<IconButton label="Retry" icon={RotateCw} disabled={git.loading} onClick={git.refresh} /></div> : null;
  if (!status && git.error) return feedback;
  if (!status) return <p className="p-4 text-small text-muted-foreground">Reading changes…</p>;
  if (!status.repo) return <>{feedback}<p className="p-4 text-small text-muted-foreground">This folder is not a git repository.</p></>;

  const discard = async (list: Change[]) => {
    if (!list.length) return;
    const names = list.length === 1 ? split(list[0].path).name : `${list.length} files`;
    if (!await askFirst({ title: `Discard changes in ${names}?`, body: "This cannot be undone. New files are deleted.", action: "Discard", danger: true })) return;
    run("discard", () => gitDiscard(folder, list.filter((c) => c.code !== "??").map((c) => c.path), list.filter((c) => c.code === "??").map((c) => c.path)), "Changes discarded.");
  };
  const commit = (opts: { push?: boolean; amend?: boolean; all?: boolean } = {}) => run("commit", async () => {
    if (conflicts.length) throw new Error("Resolve and stage conflicts before committing.");
    if (!opts.amend && (!message.trim() || (!opts.all && !staged.length))) throw new Error("Enter a message and stage changes before committing.");
    if (opts.all) await gitStage(folder, ["."], true);
    const out = await gitCommit(folder, message, false, !!opts.amend);
    setMessage("");
    if (opts.push) await gitSync(folder, "push");
    return out;
  });
  const generate = () => run("generate", async () => { setMessage(await onGenerate()); return "Message written. Review it before committing."; });
  const ahead = status.ahead, behind = status.behind;

  return (
    <div className="flex flex-col">
      {feedback}
      {/* Toolbar: branch, sync, more. */}
      <div className="flex items-center gap-1 px-2 pt-2">
        <BranchPicker folder={folder} branch={status.branch} onChanged={git.refresh} compact />
        <span className="flex-1" />
        <button title={`Pull${behind ? ` ${behind}` : ""} and push${ahead ? ` ${ahead}` : ""}`} aria-label="Sync changes" disabled={!!busy}
          onClick={() => run("sync", async () => { await gitSync(folder, "pull"); return gitSync(folder, "push"); }, "Synced.")}
          className="interactive flex h-8 items-center gap-1 rounded-md px-1.5 text-tiny text-muted-foreground hover:bg-accent hover:text-foreground">
          <RefreshCw className={cn("size-4", busy === "sync" && "animate-spin")} />
          {behind > 0 && <span className="flex items-center"><ArrowDown className="size-3" />{behind}</span>}
          {ahead > 0 && <span className="flex items-center"><ArrowUp className="size-3" />{ahead}</span>}
        </button>
        <Menu label="More actions" trigger={<MoreHorizontal className="size-4" />} items={[
          { label: "Pull", run: () => run("pull", () => gitSync(folder, "pull")) },
          { label: "Push", run: () => run("push", () => gitSync(folder, "push"), "Pushed.") },
          { label: "Fetch", run: () => run("fetch", () => gitSync(folder, "fetch"), "Fetched.") },
          "-",
          { label: "Commit staged", disabled: !!busy || !message.trim() || !staged.length || !!conflicts.length, run: () => commit() },
          { label: "Commit all", disabled: !!busy || !message.trim() || !changes.length || !!conflicts.length, run: () => commit({ all: true }) },
          { label: "Commit and push", disabled: !!busy || !message.trim() || !staged.length || !!conflicts.length, run: () => commit({ push: true }) },
          { label: "Amend last commit", hint: "keeps message if empty", run: () => commit({ amend: true }) },
          { label: "Undo last commit", run: async () => { if (await askFirst({ title: "Undo the last commit?", body: "Its changes stay staged.", action: "Undo commit" })) run("undo", () => gitUndoCommit(folder), "Last commit undone. Its changes are staged."); } },
          "-",
          { label: "Stash all changes", disabled: !changes.length, run: () => run("stash", () => gitStash(folder, "push", message), "Changes stashed.") },
          { label: "Pop latest stash", run: () => run("pop", () => gitStash(folder, "pop"), "Stash applied.") },
          "-",
          { label: "Stage all changes", disabled: !unstaged.length, run: () => run("stage", () => gitStage(folder, ["."], true)) },
          { label: "Unstage all changes", disabled: !staged.length, run: () => run("unstage", () => gitStage(folder, staged.map((c) => c.path), false)) },
          { label: "Discard all changes", danger: true, disabled: !unstaged.length, run: () => discard(unstaged) },
        ]} />
      </div>

      {/* Message and commit. */}
      <div className="flex flex-col gap-2 p-2">
        <textarea value={message} rows={3}
          onChange={(e) => {
            setMessage(e.target.value);
            // Grows with the message up to about 12 lines; no resize grip.
            const el = e.currentTarget; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
          }}
          placeholder={`Message (Ctrl+Enter to commit on "${status.branch}")`} aria-label="Commit message"
          onKeyDown={(e) => { if (e.key === "Enter" && e.ctrlKey && message.trim() && !busy) commit({ all: !staged.length }); }}
          className="border line bg-card w-full resize-none overflow-auto rounded-md px-3 py-2 text-small outline-none focus:outline-2 focus:outline-ring" />
        <div className="flex flex-wrap gap-1">
          <Button variant="primary" className="flex-1" onClick={() => commit({ all: !staged.length })} disabled={!!busy || !message.trim() || !changes.length || !!conflicts.length}>
            <Check className="size-4" />{busy === "commit" ? "Committing…" : conflicts.length ? `Resolve ${conflicts.length} conflicts` : staged.length ? `Commit ${staged.length} staged` : `Commit all ${changes.length}`}
          </Button>
          <Button variant="ghost" onClick={generate} disabled={!!busy || !changes.length} title="Write a message from the changes">
            Generate message
          </Button>
        </div>
        <p role="status" className="text-tiny text-muted-foreground">{busy ? `${busy} in progress...` : note && !note.error ? note.text : ""}</p>
        {note?.error && <div role="alert" className="flex items-start gap-2 text-tiny text-destructive"><p className="flex-1">{note.text}</p><IconButton label="Dismiss Git error" icon={X} onClick={() => setNote(null)} /></div>}
      </div>

      {!!conflicts.length && <section className="bg-review-bg p-2 text-small text-review"><p>Conflicts ({conflicts.length})</p><p>Open each file, resolve conflict markers, then stage the resolution.</p><ul>{conflicts.map((c) => <li key={c.path} className="flex items-center gap-2"><button className="interactive min-w-0 flex-1 truncate p-1 text-left text-foreground" onClick={() => onOpenFile(c.path)}>{c.path} ? unresolved ({c.code})</button><GroupButton label={`Stage resolution for ${c.path}`} onClick={() => run("stage", () => gitStage(folder, [c.path], true))}><Plus className="size-3.5" /></GroupButton></li>)}</ul></section>}
      <Group title="Staged Changes" list={staged} staged folder={folder} run={run} onOpenDiff={onOpenDiff} onOpenFile={onOpenFile}
        groupActions={<GroupButton label="Unstage all" onClick={() => run("unstage", () => gitStage(folder, staged.map((c) => c.path), false))}><Minus className="size-3.5" /></GroupButton>} />
      <Group title="Changes" list={unstaged} staged={false} folder={folder} run={run} onOpenDiff={onOpenDiff} onOpenFile={onOpenFile} onDiscard={discard}
        groupActions={<>
          <GroupButton label="Discard all changes" onClick={() => discard(unstaged)}><Undo2 className="size-3.5" /></GroupButton>
          <GroupButton label="Stage all changes" onClick={() => run("stage", () => gitStage(folder, unstaged.map((c) => c.path), true))}><Plus className="size-3.5" /></GroupButton>
        </>} />
      {!changes.length && <p className="px-4 py-2 text-small text-muted-foreground">No changes.</p>}
    </div>
  );
}

function GroupButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className="interactive flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground">{children}</button>
  );
}

function Group({ title, list, staged, folder, run, onOpenDiff, onOpenFile, onDiscard, groupActions }: {
  title: string; list: Change[]; staged: boolean; folder: string;
  run: (label: string, action: () => Promise<unknown>, done?: string) => void;
  onOpenDiff: (c: Change, staged: boolean) => void; onOpenFile: (path: string) => void; onDiscard?: (list: Change[]) => void; groupActions: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const fileMenu = useFileMenu();
  if (!list.length) return null;
  return (
    <section>
      <div className="group flex items-center gap-1 px-2 py-1 text-tiny font-medium text-muted-foreground hover:bg-accent">
        <button aria-expanded={open} onClick={() => setOpen((v) => !v)} className="interactive flex min-w-0 flex-1 items-center gap-1 text-left">
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} /><span>{title}</span>
        </button>
        <span className="flex gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">{groupActions}</span>
        <span className="rounded-full bg-muted px-1.5 tabular-nums">{list.length}</span>
      </div>
      {open && (
        <ul>
          {list.map((c) => {
            const { name, dir } = split(c.path);
            const added = (staged ? c.stagedAdded : c.unstagedAdded) ?? c.added;
            const removed = (staged ? c.stagedRemoved : c.unstagedRemoved) ?? c.removed;
            const letter = staged ? changeLetter(c.code[0] + " ") : c.code === "??" ? "U" : changeLetter(" " + c.code[1]);
            return (
              <li key={c.path} className="group flex items-center pr-1 hover:bg-accent"
                onContextMenu={(e) => openMenu(e, [
                  { label: "Open Changes", run: () => onOpenDiff(c, staged) },
                  ...fileMenu(c.path, folder),
                  "-",
                  { label: staged ? "Unstage Changes" : "Stage Changes", run: () => run("stage", () => gitStage(folder, [c.path], !staged)) },
                  ...(!staged && onDiscard ? [{ label: "Discard Changes", danger: true, run: () => onDiscard([c]) }] : []),
                ])}>
                <button onClick={() => onOpenDiff(c, staged)} title={`${c.path} — open changes`}
                  className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-6 text-left">
                  <File className="size-3 shrink-0 text-muted-foreground" />
                  <span className={cn("truncate text-small", letter === "D" && "line-through")}>{name}</span>
                  <span className="min-w-0 flex-1 truncate text-tiny text-muted-foreground">{dir}</span>
                </button>
                <span className="flex gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                  <GroupButton label="Open file" onClick={() => onOpenFile(c.path)}><File className="size-3.5" /></GroupButton>
                  {!staged && onDiscard && <GroupButton label="Discard changes" onClick={() => onDiscard([c])}><Undo2 className="size-3.5" /></GroupButton>}
                  <GroupButton label={staged ? "Unstage" : "Stage"} onClick={() => run("stage", () => gitStage(folder, [c.path], !staged))}>
                    {staged ? <Minus className="size-3.5" /> : <Plus className="size-3.5" />}
                  </GroupButton>
                </span>
                <span className="ml-1 shrink-0 text-tiny tabular-nums group-hover:hidden"><span className="text-active">+{added}</span> <span className="text-destructive">-{removed}</span></span>
                <span className={cn("w-4 shrink-0 text-center text-tiny font-semibold", LETTER_COLOR[letter] ?? "text-muted-foreground")}>{letter}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Commit history for the open folder; a commit expands to the files it changed. */
export function History({ folder, refreshKey, onOpenCommitDiff }: { folder: string; refreshKey: unknown; onOpenCommitDiff: (path: string, revision: RevisionDiff) => void }) {
  const [commits, setCommits] = useState<CommitInfo[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [files, setFiles] = useState<Record<string, { text?: string; error?: string }>>({});
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const generation = useRef(0);
  const logGeneration = useRef(0);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingPage = useRef(false);
  useEffect(() => { generation.current++; setFiles({}); setOpen(null); }, [folder]);
  useEffect(() => {
    let live = true;
    logGeneration.current++; loadingPage.current = false; setLoadingMore(false);
    setError(""); setCommits(null);
    gitLog(folder, 151).then((data) => { if (live) { setCommits(data.slice(0, 150)); setMore(data.length > 150); } }).catch((e) => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [folder, JSON.stringify(refreshKey), attempt]);
  useEffect(() => {
    const refresh = () => retry((n) => n + 1);
    window.addEventListener("wmux:git-changed", refresh);
    return () => { window.removeEventListener("wmux:git-changed", refresh); generation.current++; logGeneration.current++; };
  }, []);
  const loadFiles = (hash: string) => {
    const version = generation.current;
    setFiles((f) => ({ ...f, [hash]: {} }));
    gitCommitFiles(folder, hash).then((text) => {
      if (version === generation.current) setFiles((f) => ({ ...f, [hash]: { text } }));
    }).catch((e) => {
      if (version === generation.current) setFiles((f) => ({ ...f, [hash]: { error: String(e) } }));
    });
  };
  const toggle = (hash: string) => {
    setOpen((v) => (v === hash ? null : hash));
    if (!files[hash]) loadFiles(hash);
  };
  const loadMore = async () => {
    if (!commits?.length || loadingPage.current) return;
    const version = logGeneration.current;
    loadingPage.current = true; setLoadingMore(true); setError("");
    try {
      const data = await gitLog(folder, 151, commits.length, commits[0].hash);
      if (logGeneration.current !== version) return;
      setCommits((old) => [...(old ?? []), ...data.slice(0, 150)]); setMore(data.length > 150);
    } catch (e) { if (logGeneration.current === version) setError(String(e)); }
    finally { if (logGeneration.current === version) { loadingPage.current = false; setLoadingMore(false); } }
  };
  if (error && !commits) return <div role="alert" className="p-4 text-small text-destructive"><p>{error}</p><IconButton label="Retry" icon={RotateCw} onClick={() => retry((n) => n + 1)} /></div>;
  if (!commits) return <p className="p-4 text-small text-muted-foreground">Reading history…</p>;
  if (!commits.length) return <p className="p-4 text-small text-muted-foreground">No commits touch this folder yet.</p>;
  return (
    <ul className="py-1">
      {commits.map((c, i) => (
        <li key={c.hash}>
          <button onClick={() => toggle(c.hash)} title={`${c.short}, ${c.author}`} className="interactive flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-accent">
            <span className="relative mt-1.5 flex w-3 shrink-0 justify-center">
              <span className={cn("size-2 rounded-full", i === 0 ? "bg-primary" : "bg-muted-foreground")} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-small">{c.subject}</span>
              <span className="flex gap-2 text-tiny text-muted-foreground">
                <span>{c.author}</span><span>{c.when}</span><span className="font-mono">{c.short}</span>
                {c.refs && <span className="truncate text-primary">{c.refs.replace("HEAD -> ", "")}</span>}
              </span>
            </span>
            <GitCommitHorizontal className="mt-1 size-3 shrink-0 text-muted-foreground" />
          </button>
          {open === c.hash && (
            <ul className="pb-1 pl-8">
              {commitFiles(files[c.hash]?.text ?? "").map(({ code, path, beforePath }) => {
                return (
                  <li key={path} className="flex gap-2 py-0.5 text-tiny">
                    <span className={cn("w-3 font-semibold", LETTER_COLOR[code[0]] ?? "text-muted-foreground")}>{code[0]}</span>
                    <button title={`Open ${path} at ${c.short}`} className="interactive truncate rounded-sm text-left text-primary focus-visible:outline-ring" onClick={() => {
                      const revision: RevisionDiff = { before: c.parents?.[0] ?? null, after: c.hash, beforePath };
                      onOpenCommitDiff(path, revision);
                    }}>{path}</button>
                  </li>
                );
              })}
              {files[c.hash]?.error ? <li role="alert" className="text-tiny text-destructive">{files[c.hash].error} <IconButton label="Retry" icon={RotateCw} onClick={() => loadFiles(c.hash)} /></li> : files[c.hash]?.text === undefined ? <li role="status" className="text-tiny text-muted-foreground">Loading...</li> : !files[c.hash].text?.trim() ? <li className="text-tiny text-muted-foreground">No changed files.</li> : null}
            </ul>
          )}
        </li>
      ))}
      {error && <li role="alert" className="p-3 text-small text-destructive">{error}</li>}
      {more && <li className="p-3"><button disabled={loadingMore} className="interactive rounded-md px-2 py-1 text-small text-primary" onClick={() => void loadMore()}>{loadingMore ? "Reading history..." : error ? "Retry older commits" : "Load older commits"}</button></li>}
    </ul>
  );
}
