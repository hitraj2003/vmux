// Right side panel like an editor's: Changes, Files and Commit tabs for the open folder.
import { useVmuxSettings } from "../settings/store";
import { File, FileDiff, Globe, Search, GitCommitHorizontal, SquareTerminal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { gitStatus, type GitStatus } from "../api";
import { cn } from "../lib/utils";
import type { SideTab } from "../layout";
import { onDiskChange } from "./file-watch";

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
  const again = useRef(new Set<string>());
  const known = useRef(new Map<string, string>());
  const readAt = useRef(new Map<string, number>());
  // A poll that finds nothing new must not change state: this hook sits at the top of the app, so every change redraws all of it.
  const refresh = useCallback(async (folder: string) => {
    if (!folder) return;
    // Files changed while git was reading: read once more after it.
    if (pending.current.has(folder)) { again.current.add(folder); return; }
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
    finally { pending.current.delete(folder); if (again.current.delete(folder)) void refresh(folder); if (first) setLoading((all) => ({ ...all, [folder]: false })); }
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
  // Saved files and commits show at once; the timer covers what the watcher misses.
  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const stop = onDiskChange(({ root }) => {
      if (timers.has(root) || !(JSON.parse(roots) as string[]).includes(root)) return;
      timers.set(root, setTimeout(() => { timers.delete(root); void refresh(root); }, 400));
    });
    return () => { stop(); timers.forEach(clearTimeout); };
  }, [roots, refresh]);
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
