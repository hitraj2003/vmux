// Views of the work area: files with their tree, and text search.
import { CaseSensitive, ChevronDown, ChevronRight, FolderPlus, X, PanelRightClose, PanelRightOpen, Regex, WholeWord } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { GitStatus } from "../api";
import { send } from "../engine";
import { cn } from "../lib/utils";
import { fullPath, isDirty, useDirtyFiles } from "./file-state";
import { FileIcon, FileTree, type RevealTarget } from "./side-panel";
import { FileViewer, type ViewerKind } from "./viewers";
import { folderName } from "./home";

const tool = "interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground";

/** A file tab of the workspace, for the Open editors list. */
export interface OpenEditor { id: string; path: string; folder: string; preview: boolean; active: boolean; select: () => void; close: () => void }

function OpenEditors({ folder, editors }: { folder: string; editors: OpenEditor[] }) {
  const [open, setOpen] = useState(() => localStorage.getItem("wmux.openEditors") !== "0");
  useEffect(() => localStorage.setItem("wmux.openEditors", open ? "1" : "0"), [open]);
  useDirtyFiles();
  return (
    <section aria-label="Open editors" className="shrink-0 border-b line">
      <button aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1 px-2 py-1 text-left text-small font-medium hover:bg-accent">
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}<span className="flex-1">Open editors</span>
        <span className="text-tiny text-muted-foreground">{editors.length}</span>
      </button>
      {open && <ul className="max-h-48 overflow-auto pb-1">
        {!editors.length && <li className="px-6 py-1 text-tiny text-muted-foreground">No open files.</li>}
        {editors.map((f) => {
          const name = f.path.split(/[\\/]/).pop()!;
          return (
            <li key={f.id} className={cn("group flex items-center gap-1 pr-2 pl-5 hover:bg-accent", f.active && "bg-accent")}>
              <button title={f.path} onClick={f.select} className="flex min-w-0 flex-1 items-center gap-1 py-1 text-left text-small">
                <FileIcon name={name} /><span className={cn("truncate", f.preview && "italic")}>{name}</span>
                {isDirty(fullPath(f.path, f.folder || folder)) && <span title="Unsaved changes" className="size-2 shrink-0 rounded-full bg-review" />}
              </button>
              <button aria-label={`Close ${name}`} onClick={f.close} className="rounded-sm p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground"><X className="size-3" /></button>
            </li>
          );
        })}
      </ul>}
    </section>
  );
}

/** An open file, or none yet, with the file tree on its right. */
export function FilesView({ editors, folder, folders, name, path, viewer, reveal, statuses, onAddFolder, onRemoveFolder, onOpen, onClose }: {
  editors: OpenEditor[]; folder: string; folders: string[]; name: string; path?: string; viewer?: ViewerKind; reveal?: RevealTarget; statuses: Record<string, GitStatus | null>;
  onAddFolder: () => void; onRemoveFolder: (folder: string) => void; onOpen: (path: string, keep?: boolean) => void; onClose: () => void;
}) {
  const [tree, setTree] = useState(() => localStorage.getItem("wmux.tree") !== "0");
  const [width, setWidth] = useState(() => Number(localStorage.getItem("wmux.treeWidth")) || 220);
  useEffect(() => localStorage.setItem("wmux.tree", tree ? "1" : "0"), [tree]);
  useEffect(() => localStorage.setItem("wmux.treeWidth", String(width)), [width]);
  useEffect(() => { if (reveal) setTree(true); }, [reveal]);
  const container = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ min: 0, max: 0 });
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => {
      const css = getComputedStyle(el);
      const token = (name: string) => parseFloat(css.getPropertyValue(name));
      const min = token("--space-64") * 2 + token("--space-12");
      const max = Math.max(min, Math.min(el.clientWidth * 0.7, el.clientWidth - token("--space-40") * 3));
      setBounds({ min, max });
      setWidth((w) => Math.min(max, Math.max(min, w)));
    };
    const observer = new ResizeObserver(measure); observer.observe(el); measure();
    return () => observer.disconnect();
  }, []);
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    const from = e.clientX, start = width;
    const move = (ev: PointerEvent) => setWidth(Math.min(bounds.max, Math.max(bounds.min, start + from - ev.clientX)));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); document.body.classList.remove("resizing"); };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  return (
    <div ref={container} className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {path ? <FileViewer key={`${path}|${viewer ?? ""}`} folder={folder} path={path} viewer={viewer} onClose={onClose} />
          : <p className="m-auto p-4 text-center text-small text-muted-foreground">Pick a file in the tree, or press Ctrl+E.</p>}
      </div>
      {tree && <div role="separator" aria-orientation="vertical" aria-label="Resize file tree" tabIndex={0} aria-valuemin={Math.round(bounds.min)} aria-valuemax={Math.round(bounds.max)} aria-valuenow={Math.round(width)} onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const step = parseFloat(getComputedStyle(e.currentTarget).getPropertyValue("--space-16"));
        setWidth((w) => e.key === "Home" ? bounds.min : e.key === "End" ? bounds.max : Math.min(bounds.max, Math.max(bounds.min, w + (e.key === "ArrowLeft" ? step : -step))));
      }} onPointerDown={drag} className="pane-divider shrink-0 border-l line" />}
      {/* Hidden, not removed: open folders stay open. */}
      <div className={cn("min-h-0 shrink-0 flex-col", tree ? "flex" : "hidden")} style={{ width, maxWidth: "70%" }}>
        <OpenEditors folder={folder} editors={editors} />
        <div className="flex items-center gap-1 border-b line py-1 pr-1 pl-3">
          <span className="min-w-0 flex-1 truncate text-small font-medium">{name}</span>
          <button aria-label="Add folder to workspace" title="Add folder to workspace" onClick={onAddFolder} className={tool}><FolderPlus className="size-4" /></button>
          <button aria-label="Hide file tree" title="Hide file tree" onClick={() => setTree(false)} className={tool}><PanelRightClose className="size-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {folders.map((root) => <FileTree key={root} folder={root} current={path ? fullPath(path, folder) : undefined} reveal={reveal} status={statuses[root] ?? null}
            onRemove={folders.length > 1 ? () => onRemoveFolder(root) : undefined}
            onOpenFile={(file, keep) => onOpen(fullPath(file, root), keep)} />)}
        </div>
      </div>
      {!tree && <div className="shrink-0 border-l line p-1"><button aria-label="Show file tree" title="Show file tree" onClick={() => setTree(true)} className={tool}><PanelRightOpen className="size-4" /></button></div>}
    </div>
  );
}

interface Found { id: string; hits?: { path: string; line: number; text: string; folder?: string }[]; total?: number; error?: string; text?: string; kind?: string }

/** Text search across workspace folders, through git grep in the engine. */
export function SearchView({ folders, visible, onOpen }: { folders: string[]; visible: boolean; onOpen: (path: string, line: number) => void }) {
  const [query, setQuery] = useState("");
  const [flags, setFlags] = useState({ case: false, word: false, regex: false });
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const wanted = useRef(new Map<string, string>());
  const responses = useRef(new Map<string, Found>());
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (visible) input.current?.focus(); }, [visible]);
  useEffect(() => {
    const on = (e: Event) => {
      const result = (e as CustomEvent<Found>).detail;
      const folder = wanted.current.get(result.id);
      if (!folder) return;
      wanted.current.delete(result.id);
      responses.current.set(folder, result);
      const all = [...responses.current];
      setFound({ id: result.id, hits: all.flatMap(([root, r]) => (r.hits ?? []).map((h) => ({ ...h, folder: root }))),
        total: all.reduce((n, [, r]) => n + (r.total ?? r.hits?.length ?? 0), 0),
        error: all.flatMap(([root, r]) => r.error || r.kind === "error" ? [`${folderName(root)}: ${r.error || r.text || "Search failed"}`] : []).join("; ") });
      setBusy(wanted.current.size > 0);
    };
    window.addEventListener("wmux:found", on);
    return () => window.removeEventListener("wmux:found", on);
  }, []);
  useEffect(() => {
    wanted.current.clear(); responses.current.clear(); setFound(null);
    if (query.trim().length < 2) { setFound(null); setBusy(false); return; }
    setBusy(folders.length > 0);
    const timer = setTimeout(() => {
      for (const folder of folders) {
        const id = `search-${Date.now()}-${Math.random()}`;
        wanted.current.set(id, folder);
        send({ op: "references", id, folder, name: query, flags });
      }
    }, 300);
    return () => { clearTimeout(timer); wanted.current.clear(); };
  }, [query, flags, JSON.stringify(folders)]);
  const groups = new Map<string, NonNullable<Found["hits"]>>();
  for (const hit of found?.hits ?? []) {
    const key = `${hit.folder}|${hit.path}`;
    groups.set(key, [...(groups.get(key) ?? []), hit]);
  }
  const toggle = (key: keyof typeof flags, label: string, icon: React.ReactNode) => (
    <button aria-label={label} title={label} aria-pressed={flags[key]} onClick={() => setFlags((f) => ({ ...f, [key]: !f[key] }))}
      className={cn(tool, flags[key] && "bg-accent text-primary")}>{icon}</button>
  );
  const mark = (text: string) => {
    const at = flags.regex ? -1 : flags.case ? text.indexOf(query) : text.toLowerCase().indexOf(query.toLowerCase());
    return at < 0 ? text : <>{text.slice(Math.max(0, at - 40), at)}<mark className="rounded-sm bg-primary/30 text-foreground">{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b line p-2">
        <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search in files" aria-label="Search in files" spellCheck={false}
          className="min-w-0 flex-1 rounded-md border line bg-background px-2 py-1 text-small outline-none focus:border-primary" />
        {toggle("case", "Match case", <CaseSensitive className="size-4" />)}
        {toggle("word", "Match whole word", <WholeWord className="size-4" />)}
        {toggle("regex", "Use regular expression", <Regex className="size-4" />)}
      </div>
      <p role="status" className="px-3 py-1 text-tiny text-muted-foreground">
        {busy ? "Searching…" : found?.error ? found.error : found ? `${found.total ?? 0} lines${(found.total ?? 0) > (found.hits?.length ?? 0) ? `, first ${found.hits?.length} shown` : ""}` : "Type at least 2 characters."}
      </p>
      <ul className="min-h-0 flex-1 overflow-auto pb-2">
        {[...groups].map(([key, hits]) => (
          <li key={key}>
            <p title={fullPath(hits[0].path, hits[0].folder ?? "")} className="flex items-center gap-2 px-3 py-1 text-small font-medium"><FileIcon name={hits[0].path} /><span className="truncate">{folderName(hits[0].folder ?? "")} / {hits[0].path}</span><span className="text-tiny text-muted-foreground">{hits.length}</span></p>
            <ul>{hits.map((h) => (
              <li key={h.line}><button onClick={() => onOpen(fullPath(h.path, h.folder ?? ""), h.line)} className="flex w-full gap-2 py-0.5 pr-2 pl-8 text-left font-mono text-tiny text-muted-foreground hover:bg-accent hover:text-foreground">
                <span className="w-8 shrink-0 text-right tabular-nums">{h.line}</span><span className="truncate">{mark(h.text)}</span></button></li>
            ))}</ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
