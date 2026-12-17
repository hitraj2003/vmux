// Right side panel like an editor's: Changes, Files and Commit tabs for the open folder.
import { useVmuxSettings } from "../settings/store";
import { motion } from "motion/react";
import {
  ChevronRight, File, FileDiff, Folder, FolderOpen, GitBranch, Globe, Search, GitCommitHorizontal, Minus, Plus, RefreshCw, Sparkles, SquareTerminal,
} from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { changeLetter, gitCommit, gitStage, gitStatus, listDir, type Change, type Entry, type GitStatus } from "../api";
import { cn } from "../lib/utils";
import { Button, Collapse, small } from "../ui";
import { fullPath } from "./file-state";
import type { SideTab } from "../layout";
import { openMenu, useFileMenu } from "./context-menu";

export type ViewTab = SideTab | "browser";

/** Changed paths in a task, using the workspace's existing navigation callbacks. */
export function ChangedFiles({ files, onOpenFile, onOpenDiff }: { files: string[]; onOpenFile: (path: string) => void; onOpenDiff: (path: string) => void }) {
  return <ul className="text-small">{files.map((path) => <li key={path} className="flex min-w-0 items-center gap-2 p-2">
    <button type="button" title={path} className="interactive min-w-0 flex-1 truncate rounded-md text-left text-primary" onClick={() => onOpenFile(path)}>{path}</button>
    <button type="button" title={`Open diff: ${path}`} aria-label={`Open diff: ${path}`} className="interactive shrink-0 rounded-md p-2 text-primary" onClick={() => onOpenDiff(path)}><FileDiff className="size-4" /></button>
  </li>)}</ul>;
}
/** Views of the work area, in the order of the icon bar and the + menu. */
export const VIEWS: { id: ViewTab; label: string; keys?: string; icon: React.ReactNode }[] = [
  { id: "files", label: "Files", keys: "Ctrl+Shift+E", icon: <File className="size-4" /> },
  { id: "changes", label: "Changes", keys: "Ctrl+Shift+G", icon: <FileDiff className="size-4" /> },
  { id: "search", label: "Search", keys: "Ctrl+Shift+F", icon: <Search className="size-4" /> },
  { id: "browser", label: "Browser", keys: "Ctrl+Shift+B", icon: <Globe className="size-4" /> },
  { id: "history", label: "History", icon: <GitCommitHorizontal className="size-4" /> },
];

const LETTER_COLOR: Record<string, string> = { M: "text-review", A: "text-active", U: "text-active", D: "text-destructive", R: "text-primary" };

function split(path: string) {
  const parts = path.split(/[\\/]/);
  return { name: parts.pop() ?? path, dir: parts.join("/") };
}

export function useGit(folder: string) {
  const { statuses, errors, loading, refresh } = useGitFolders(folder ? [folder] : []);
  return { status: statuses[folder] ?? null, error: errors[folder], loading: loading[folder], refresh: () => refresh(folder) };
}

/** One status and refresh target per root; failures retain the last successful snapshot. */
/** Folders on screen are read every git.pollSeconds; the rest only keep their badges fresh. */
const BACKGROUND_POLL = 30_000;
/** `watched` are the folders on screen, read at once when they change; without it every folder counts. */
export function useGitFolders(folders: string[], watched = folders) {
  const prefs = useVmuxSettings();
  const seconds = Math.max(2, Number(prefs.values["git.pollSeconds"]) || 5);
  const [statuses, setStatuses] = useState<Record<string, GitStatus | null>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const pending = useRef(new Set<string>());
  const known = useRef(new Map<string, string>());
  const readAt = useRef(new Map<string, number>());
  // A poll that finds nothing new must not change state: this hook sits at the top of the app, so every change redraws all of it.
  const refresh = useCallback(async (folder: string) => {
    if (!folder || pending.current.has(folder)) return;
    pending.current.add(folder);
    readAt.current.set(folder, Date.now());
    const first = !known.current.has(folder);
    if (first) setLoading((all) => ({ ...all, [folder]: true }));
    try {
      const status = await gitStatus(folder);
      const text = JSON.stringify(status);
      if (known.current.get(folder) !== text) { known.current.set(folder, text); setStatuses((all) => ({ ...all, [folder]: status })); }
      setErrors((all) => (all[folder] ? { ...all, [folder]: "" } : all));
    } catch (e) { const error = String(e); setErrors((all) => (all[folder] === error ? all : { ...all, [folder]: error })); }
    finally { pending.current.delete(folder); if (first) setLoading((all) => ({ ...all, [folder]: false })); }
  }, []);
  const roots = JSON.stringify([...new Set(folders)]);
  const shown = JSON.stringify([...new Set(watched)]);
  useEffect(() => {
    const all = JSON.parse(roots) as string[], front = JSON.parse(shown) as string[];
    const poll = () => {
      front.forEach(refresh);
      all.filter((f) => !front.includes(f) && Date.now() - (readAt.current.get(f) ?? 0) >= BACKGROUND_POLL).forEach(refresh);
    };
    poll();
    const timer = setInterval(() => { if (document.visibilityState === "visible") poll(); }, seconds * 1000);
    return () => clearInterval(timer);
  }, [roots, shown, refresh, seconds]);
  return { statuses, errors, loading, refresh };
}

/** Thin vertical toolbar: opens and closes the work area's views. */
export function SideRail({ tab, terminal, changes, onTab, onTerminal, style }: {
  /** The view showing now, if any. */
  tab?: ViewTab; terminal: boolean; changes: number; onTab: (t: ViewTab) => void; onTerminal: () => void; style?: React.CSSProperties;
}) {
  const item = (active: boolean, label: string, onClick: () => void, icon: React.ReactNode, badge?: number) => (
    <button key={label} aria-label={label} title={label} aria-pressed={active} onClick={onClick}
      className={cn("interactive relative flex size-8 items-center justify-center rounded-md", active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
      {icon}
      {badge ? <span className="absolute -top-0.5 -right-0.5 rounded-xl bg-primary px-1 text-tiny leading-none text-primary-foreground">{badge > 99 ? "99+" : badge}</span> : null}
    </button>
  );
  return (
    <div style={style} className="surface flex w-11 shrink-0 flex-col items-center gap-1 rounded-xl py-2">
      {VIEWS.map((v) => item(tab === v.id, v.keys ? `${v.label} (${v.keys})` : v.label, () => onTab(v.id), v.icon, v.id === "changes" ? changes : 0))}
      <span className="my-1 h-px w-5 bg-border" />
      {item(terminal, "Terminal (Ctrl+`)", onTerminal, <SquareTerminal className="size-4" />)}
    </div>
  );
}

/** File the Files tree should open to; n changes on every request. */
export interface RevealTarget { path: string; n: number }

/** Git letters for the tree, by full lower-case path; dirs are the folders that contain changes. */
const Marks = createContext<{ files: Map<string, string>; dirs: Set<string> }>({ files: new Map(), dirs: new Set() });
const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase();

const TYPES: [RegExp, string, string][] = [
  [/\.(js|mjs|cjs|jsx)$/i, "JS", "text-review"], [/\.(ts|tsx|mts)$/i, "TS", "text-primary"], [/\.(json|jsonc)$/i, "{}", "text-review"],
  [/\.(css|scss|less)$/i, "#", "text-primary"], [/\.html?$/i, "<>", "text-destructive"], [/\.(md|markdown|mdx)$/i, "M", "text-primary"],
  [/\.py$/i, "PY", "text-active"], [/\.rs$/i, "RS", "text-destructive"],
];
/** Short colored type mark, or the plain file icon. */
export function FileIcon({ name }: { name: string }) {
  const type = TYPES.find(([match]) => match.test(name));
  if (!type) return <File className="size-4 shrink-0 text-muted-foreground" />;
  return <span aria-hidden className={cn("w-4 shrink-0 text-center text-tiny leading-none font-semibold", type[2])}>{type[1]}</span>;
}

// Folders opened in a tree, so the tree of the next tab starts the same.
const openDirs = new Set<string>();

function TreeNode({ current, reveal, folder, entry, depth, onOpenFile }: { current?: string; reveal?: RevealTarget; folder: string; entry: Entry; depth: number; onOpenFile: (p: string, keep?: boolean) => void }) {
  const [open, setOpen] = useState(() => entry.dir && openDirs.has(norm(fullPath(entry.path, folder))));
  const [children, setChildren] = useState<Entry[] | null>(null);
  const fileMenu = useFileMenu();
  const row = useRef<HTMLButtonElement>(null);
  const target = reveal ? norm(reveal.path) : "";
  const here = norm(fullPath(entry.path, folder));
  useEffect(() => { if (open) listDir(folder, entry.path).then(setChildren).catch(() => setChildren([])); }, []);
  useEffect(() => { if (entry.dir) { if (open) openDirs.add(here); else openDirs.delete(here); } }, [open]);
  const marks = useContext(Marks);
  const letter = entry.dir ? "" : marks.files.get(here) ?? "";
  const changed = entry.dir && marks.dirs.has(here);
  const selected = current ? current === here : target === here;
  useEffect(() => {
    if (!target) return;
    if (target === here) row.current?.scrollIntoView({ block: "center" });
    else if (entry.dir && target.startsWith(`${here}\\`)) {
      listDir(folder, entry.path).then((c) => { setChildren(c); setOpen(true); }).catch(() => {});
    }
  }, [reveal]);
  const toggle = () => {
    if (!entry.dir) { onOpenFile(entry.path); return; }
    if (!children) listDir(folder, entry.path).then(setChildren).catch(() => setChildren([]));
    setOpen((v) => !v);
  };
  return (
    <li>
      <button ref={row} onClick={toggle} onDoubleClick={() => { if (!entry.dir) onOpenFile(entry.path, true); }} onContextMenu={(e) => openMenu(e, fileMenu(entry.path, folder, entry.dir))} title={entry.path} style={{ paddingLeft: 8 + depth * 12 }}
        className={cn("interactive flex w-full items-center gap-1 py-1 pr-2 text-left text-small hover:bg-accent", selected && "bg-accent", letter && LETTER_COLOR[letter], changed && "text-active")}>
        {entry.dir
          ? <motion.span animate={{ rotate: open ? 90 : 0 }} transition={small} className="flex"><ChevronRight className="size-3 text-muted-foreground" /></motion.span>
          : <span className="w-3" />}
        {entry.dir ? (open ? <FolderOpen className="size-4 text-primary" /> : <Folder className="size-4 text-primary" />) : <FileIcon name={entry.name} />}
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        {letter && <span className="shrink-0 text-tiny">{letter}</span>}
        {changed && <span className="size-1.5 shrink-0 rounded-full bg-active" title="Contains changes" />}
      </button>
      {children && (
        <Collapse open={open}>
          <ul>{children.map((c) => <TreeNode key={c.path} current={current} reveal={reveal} folder={folder} entry={c} depth={depth + 1} onOpenFile={onOpenFile} />)}</ul>
        </Collapse>
      )}
    </li>
  );
}

export function FileTree({ current, reveal, folder, status, onOpenFile, onRemove }: {
  /** Full path of the open file. */
  current?: string; reveal?: RevealTarget; folder: string; status: GitStatus | null; onOpenFile: (p: string, keep?: boolean) => void; onRemove?: () => void;
}) {
  const [open, setOpen] = useState(true);
  useEffect(() => { if (reveal && norm(reveal.path).startsWith(norm(folder).replace(/\\+$/, "") + "\\")) setOpen(true); }, [reveal, folder]);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  useEffect(() => { listDir(folder, folder).then(setEntries).catch(() => setEntries([])); }, [folder]);
  const marks = useMemo(() => {
    const files = new Map<string, string>(), dirs = new Set<string>(), base = norm(folder).replace(/\\+$/, "");
    for (const c of status?.changes ?? []) {
      let path = norm(`${base}\\${c.path}`);
      files.set(path, changeLetter(c.code));
      while ((path = path.slice(0, path.lastIndexOf("\\"))).length > base.length) dirs.add(path);
    }
    return { files, dirs };
  }, [status, folder]);
  return <section aria-label={`Files in ${folder}`}>
    <button aria-expanded={open} onClick={() => setOpen((v) => !v)} title={folder}
      onContextMenu={onRemove ? (e) => openMenu(e, [{ label: "Remove folder from workspace", run: onRemove }]) : undefined}
      className="flex w-full items-center gap-1 px-2 py-1 text-left text-small font-medium hover:bg-accent">
      <ChevronRight className={cn("size-3 shrink-0", open && "rotate-90")} /><FolderOpen className="size-4 shrink-0 text-primary" />
      <span className="truncate">{folder.split(/[\\/]/).filter(Boolean).pop() ?? folder}</span>
    </button>
    {open && (!entries ? <p className="p-4 text-small text-muted-foreground">Reading folder…</p>
      : <Marks.Provider value={marks}><ul className="py-1">{entries.map((e) => <TreeNode key={e.path} current={current ? norm(current) : undefined} reveal={reveal} folder={folder} entry={e} depth={0} onOpenFile={onOpenFile} />)}</ul></Marks.Provider>)}
  </section>;
}
