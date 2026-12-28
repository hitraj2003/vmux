// Home page (no folder open) and the start view of an open folder, like an editor's welcome page.
import { ArrowRight, Clock, FolderOpen, FolderPlus, History, Layers, MessageSquare, Pin, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { keep } from "../storage";
import { cn } from "../lib/utils";
import { Button, Dialog, StatusDot } from "../ui";
import { statusLabel, type Task } from "../store";
import { useToast } from "./toast";
import { hasFolder, type WorkspaceState } from "../layout";
import { ProviderIcon } from "./provider-icon";

/** editor: the folder comes from that editor's own recent list, not from Vmux. */
export interface Recent { path: string; opened: number; editor?: string }
export interface Session { provider: string; id: string; title: string; updated: number;
  /** Where the chat was made: Vmux, Terminal, VS Code or Claude app. */
  source?: string }

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function ago(ms: number) {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d ago` : new Date(ms).toLocaleDateString();
}

const FEW = 8;
/** The newest few chats of a folder. "Show all" lists the rest, with a search box. */
function Section({ title, icon, items, empty }: { title: string; icon: ReactNode; items: { text: string; row: ReactNode }[]; empty: string }) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const found = all ? items.filter((item) => item.text.toLowerCase().includes(query.trim().toLowerCase())) : items.slice(0, FEW);
  return (
    <section className="min-w-0" aria-label={title}>
      <h2 className="mb-2 flex items-center gap-2 px-2 text-small font-medium text-muted-foreground">{icon}{title}</h2>
      {all && <input autoFocus aria-label={`Search ${title}`} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)}
        className="field mb-2 w-full rounded-md border line bg-background px-3 py-2 text-body" />}
      {found.length ? <ul className="flex flex-col gap-1">{found.map((item) => item.row)}</ul>
        : <p className="px-2 text-small text-muted-foreground">{items.length ? "No matches." : empty}</p>}
      {items.length > FEW && <button aria-expanded={all} onClick={() => { setAll(!all); setQuery(""); }}
        className="interactive mt-1 ml-auto flex w-fit items-center gap-1 rounded-md px-2 py-1 text-small text-primary hover:bg-accent">{all ? "Show fewer" : `Show all ${items.length}`}</button>}
    </section>
  );
}

function Row({ onClick, icon, title, detail, meta, onRemove, pinned, onPin }: {
  index?: number; onClick: () => void; icon: ReactNode; title: string; detail?: string; meta?: string; onRemove?: () => void;
  pinned?: boolean; onPin?: () => void;
}) {
  return (
    <li className="group flex min-w-0 items-center gap-1 rounded-md hover:bg-accent">
      <button onClick={onClick} title={[title, detail, meta].filter(Boolean).join("\n")} aria-label={[title, detail, meta].filter(Boolean).join(", ")} className="interactive flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium">{title}</span>
          {detail && <span className="block truncate text-tiny text-muted-foreground">{detail}</span>}
        </span>
        {meta && <span className="shrink-0 text-tiny text-muted-foreground">{meta}</span>}
      </button>
      {onPin && <button aria-label={`${pinned ? "Unpin" : "Pin"} ${title}`} aria-pressed={!!pinned} onClick={onPin}
        className={cn("interactive flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-muted", pinned ? "text-primary" : "text-muted-foreground")}>
        <Pin className="size-4" />
      </button>}
      {onRemove && (
        <button aria-label={`Remove ${title} from recent`} onClick={onRemove}
          className="interactive flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="size-3" />
        </button>
      )}
    </li>
  );
}

type HomeItem = { id: string; title: string; detail: string; meta?: string; icon: ReactNode; open: () => void; remove?: () => void };
const readList = (key: string): string[] => {
  try { const value = JSON.parse(localStorage.getItem(key) ?? "[]"); return Array.isArray(value) ? value.filter((v) => typeof v === "string") : []; }
  catch { return []; }
};

/** Compact recent lists share pinning and search; the composer stays below the scrollable lists. */
export function Home({ recent, workspaces, tasks, sessions, loading, onOpen, onWorkspace, onTask, onSession, onNewWorkspace, onAddFolder, onNewSession, children }: {
  recent: Recent[]; workspaces: WorkspaceState[]; tasks: Task[]; sessions: Record<string, Session[]>; loading: boolean;
  onOpen: (path: string) => void; onWorkspace: (workspace: WorkspaceState) => void; onTask: (id: string) => void;
  onSession: (path: string, session: Session) => void; onForget: (path: string) => void;
  onNewWorkspace: () => void; onAddFolder: () => void; onNewSession: () => void | Promise<void>; children: ReactNode;
}) {
  const toast = useToast();
  const [pinned, setPinned] = useState(() => readList("wmux.pinned"));
  const [hidden, setHidden] = useState(() => readList("wmux.hiddenRecent"));
  const [all, setAll] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const composer = useRef<HTMLDivElement>(null);
  const viewAllButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!all) return;
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    dialog?.querySelector("input")?.focus();
    // Focus stays in the dialog, even after a click on its heading; Escape closes it from anywhere.
    const trap = (event: KeyboardEvent) => {
      if (!dialog) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeAll(); return; }
      if (event.key !== "Tab") return;
      const controls = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input')];
      const at = document.activeElement;
      const outside = !at || !dialog.contains(at);
      const target = event.shiftKey ? controls[controls.length - 1] : controls[0];
      if (outside || at === (event.shiftKey ? controls[0] : controls[controls.length - 1])) {
        event.preventDefault(); target?.focus();
      }
    };
    document.addEventListener("keydown", trap, true);
    return () => document.removeEventListener("keydown", trap, true);
  }, [all]);
  const persist = (key: string, list: string[], set: (value: string[]) => void) => { keep(key, JSON.stringify(list)); set(list); };
  const toggle = (id: string) => persist("wmux.pinned", pinned.includes(id) ? pinned.filter((x) => x !== id) : [...pinned, id], setPinned);
  const forget = (item: HomeItem) => {
    // Keep the original list and pin order so restoring also works after reload.
    persist("wmux.hiddenRecent", [...hidden, item.id], setHidden);
    toast({ title: "Removed from recent", body: item.title, action: { label: "Undo", run: () => {
      persist("wmux.hiddenRecent", readList("wmux.hiddenRecent").filter((id) => id !== item.id), setHidden);
    } } });
  };
  const disk = new Map<string, HomeItem & { updated: number }>();
  for (const [path, list] of Object.entries(sessions)) for (const session of list) {
    if (tasks.some((t) => [t.session, t.native, t.resume].some((s) => s?.id === session.id && s.provider === session.provider))) continue;
    const id = `session:${session.provider}:${session.id}`;
    disk.set(id, { id, title: session.title, detail: [session.provider, session.source, path].filter(Boolean).join(", "), meta: ago(session.updated * 1000),
      icon: <ProviderIcon provider={session.provider} />, updated: session.updated * 1000, open: () => onSession(path, session) });
  }
  const chats = [...tasks.filter((t) => !t.parentId).map((t) => ({ id: t.session ? `session:${t.session.provider}:${t.session.id}` : `task:${t.id}`, title: t.title,
    detail: `${statusLabel(t)}, Vmux, ${t.folder}`, meta: ago(t.updated), icon: <StatusDot outcome={t.outcome} status={t.status} />, updated: t.updated, open: () => onTask(t.id) })),
    ...disk.values()].sort((a, b) => b.updated - a.updated);
  const sections = [
    { title: "Recent workspaces", icon: <Layers className="size-4" />, empty: "Workspaces you open appear here.", items: workspaces.map((w): HomeItem => ({
      id: `workspace:${w.id}`, title: w.name || folderName(w.folders[0] ?? "Workspace"),
      detail: `${w.folders.length} ${w.folders.length === 1 ? "folder" : "folders"}, ${tasks.filter((t) => hasFolder(w, t.folder) && t.status === "running").length} agents running, ${w.folders.join(", ")}`,
      icon: <Layers className="size-4" />, open: () => onWorkspace(w),
    })) },
    { title: "Recent chats", icon: <MessageSquare className="size-4" />, empty: loading ? "Looking for sessions…" : "Start a session below to begin a chat.", items: chats },
    { title: "Recent folders", icon: <Clock className="size-4" />, empty: "Folders you open here or in VS Code, Cursor or Zed appear here.", items: recent.map((r): HomeItem => ({
      id: `folder:${r.path.toLowerCase().replace(/\\/g, "/")}`, title: folderName(r.path), detail: r.editor ? `${r.editor}: ${r.path}` : r.path, meta: ago(r.opened),
      icon: <FolderOpen className="size-4" />, open: () => onOpen(r.path),
    })) },
  ].map((section) => ({ ...section, items: section.items.filter((item) => !hidden.includes(item.id))
    .sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id))) }));
  const rows = (items: HomeItem[]) => items.map((item) => <Row key={item.id} {...item} onClick={() => { setAll(null); item.open(); }}
    pinned={pinned.includes(item.id)} onPin={() => toggle(item.id)} onRemove={() => forget(item)} />);
  const selected = sections.find((section) => section.title === all);
  const filtered = selected?.items.filter((item) => `${item.title} ${item.detail}`.toLowerCase().includes(query.toLowerCase())) ?? [];
  const closeAll = () => { setAll(null); viewAllButton.current?.focus(); };
  return <div className="flex min-h-0 flex-1 flex-col" aria-label="Home">
    <header className="flex flex-wrap items-center gap-3 border-b line px-6 py-4">
      <h1 className="mr-auto text-heading font-semibold text-heading">Home</h1>
      {hidden.length > 0 && <Button onClick={() => persist("wmux.hiddenRecent", [], setHidden)}>Restore removed recents</Button>}
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-6">
      <div className="home-recents grid gap-8">
        {sections.map((section) => <section key={section.title} aria-label={section.title} className="min-w-0">
          <div className="mb-2 flex items-center gap-2 px-2">
            {section.icon}<h2 className="flex-1 text-small font-medium">{section.title}</h2>
            {(() => {
              const [label, Icon, run] = section.title === "Recent workspaces" ? ["New workspace", Plus, onNewWorkspace] as const
                : section.title === "Recent chats" ? ["New session", MessageSquare, async () => { await onNewSession(); requestAnimationFrame(() => composer.current?.querySelector("textarea")?.focus()); }] as const
                : ["Open folder", FolderPlus, onAddFolder] as const;
              return <button onClick={() => run()} className="interactive flex items-center gap-1 rounded-md px-2 py-1 text-small text-muted-foreground hover:bg-accent hover:text-foreground"><Icon className="size-3.5" />{label}</button>;
            })()}
          </div>
          {section.items.length ? <ul>{rows(section.items.slice(0, 5))}</ul> : <p className="px-2 text-small text-muted-foreground">{section.empty}</p>}
          {section.items.length > 5 && <button aria-label={`View all ${section.title.toLowerCase()}`} onClick={(e) => { viewAllButton.current = e.currentTarget; setQuery(""); setAll(section.title); }}
            className="interactive mt-1 ml-auto flex w-fit items-center gap-1 rounded-md px-2 py-1 text-small text-primary hover:bg-accent">View all<ArrowRight className="size-3.5" /></button>}
        </section>)}
      </div>
    </div>
    <div ref={composer}>{children}</div>
    <Dialog open={!!selected} onClose={closeAll} title={all ?? "Recent"} footer={<Button onClick={closeAll}>Close</Button>}>
      <label className="mb-4 block text-small">Search
        <input autoFocus aria-label={`Search ${all?.toLowerCase() ?? "recent"}`} value={query} onChange={(e) => setQuery(e.target.value)}
          className="field mt-1 w-full rounded-md border line bg-background px-3 py-2 text-body" />
      </label>
      {filtered.length ? <ul>{rows(filtered)}</ul> : <p className="text-small text-muted-foreground">{query ? "No matches." : selected?.empty}</p>}
    </Dialog>
  </div>;
}

/** Lists Vmux tasks and provider sessions for the open folder, above the new-task composer. */
export function FolderSessions({ tasks, sessions, loading, onTask, onSession }: {
  tasks: Task[]; sessions: Session[]; loading: boolean; onTask: (id: string) => void; onSession: (s: Session) => void;
}) {
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Section title="Vmux tasks" icon={<MessageSquare className="size-4" />} empty="No tasks in this folder yet."
        items={tasks.map((t) => ({ text: `${t.title} ${t.model}`, row: <Row key={t.id} onClick={() => onTask(t.id)} icon={<StatusDot outcome={t.outcome} status={t.status} />}
          title={t.title} detail={`${statusLabel(t)}, ${t.model}`} meta={ago(t.updated)} /> }))} />
      <Section title="Claude Code and Codex sessions" icon={<History className="size-4" />}
        empty={loading ? "Looking for sessions…" : "No Claude Code or Codex chats in this folder."}
        items={sessions.map((s) => { const detail = [s.provider, s.source].filter(Boolean).join(", "); return { text: `${s.title} ${detail}`,
          row: <Row key={`${s.provider}:${s.id}`} onClick={() => onSession(s)} icon={<ProviderIcon provider={s.provider} />}
            title={s.title} detail={detail} meta={ago(s.updated * 1000)} /> }; })} />
    </div>
  );
}
