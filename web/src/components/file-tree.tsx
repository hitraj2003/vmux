// The file tree of one folder: open, create, rename, move, copy and delete, with the mouse or the keyboard.
// Changes on disk, by an agent or another program, show up on their own.
import { ChevronRight, ChevronsDownUp, File, FilePlus, Folder, FolderOpen, FolderPlus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { changeLetter, copyEntry, createEntry, listDir, moveEntry, trashEntries, type Entry, type GitStatus } from "../api";
import { newSurface, type Surface } from "../layout";
import { cn } from "../lib/utils";
import { useVmuxSettings } from "../settings/store";
import { Button, Dialog } from "../ui";
import { openMenu, useFileMenu, type MenuItem } from "./context-menu";
import { startDrag } from "./drag";
import { discardDocument, documentsOf, moveDocuments } from "./file-document";
import { isDirty } from "./file-state";
import { onDiskChange } from "./file-watch";
import { useToast } from "./toast";

/** File the Files tree should open to; n changes on every request. */
export interface RevealTarget { path: string; n: number }

export const LETTER_COLOR: Record<string, string> = { M: "text-review", A: "text-active", U: "text-active", D: "text-destructive", R: "text-primary" };
const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const trim = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "");
const nameOf = (p: string) => p.slice(p.lastIndexOf("\\") + 1);
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("\\"));

const TYPES: [RegExp, string, string][] = [
  [/\.(js|mjs|cjs|jsx)$/i, "JS", "text-review"], [/\.(ts|tsx|mts|cts)$/i, "TS", "text-primary"], [/\.(json|jsonc)$/i, "{}", "text-review"],
  [/\.(css|scss|sass|less)$/i, "#", "text-primary"], [/\.(html?|vue|svelte|xml)$/i, "<>", "text-destructive"], [/\.(md|markdown|mdx)$/i, "M", "text-primary"],
  [/\.pyi?$/i, "PY", "text-active"], [/\.rs$/i, "RS", "text-destructive"], [/\.go$/i, "GO", "text-primary"], [/\.(java|kt|kts)$/i, "JV", "text-destructive"],
  [/\.cs$/i, "C#", "text-active"], [/\.(cpp|cc|cxx|hpp|hh)$/i, "C+", "text-primary"], [/\.[ch]$/i, "C", "text-primary"], [/\.php$/i, "PH", "text-primary"],
  [/\.rb$/i, "RB", "text-destructive"], [/\.(ya?ml|toml|ini)$/i, "=", "text-muted-foreground"], [/\.(sh|bash|zsh|ps1|psm1|bat|cmd)$/i, ">_", "text-active"], [/\.sql$/i, "SQ", "text-review"],
];
/** Short colored type mark, or the plain file icon. */
export function FileIcon({ name }: { name: string }) {
  const type = TYPES.find(([match]) => match.test(name));
  if (!type) return <File className="size-4 shrink-0 text-muted-foreground" />;
  return <span aria-hidden className={cn("w-4 shrink-0 text-center text-tiny leading-none font-semibold", type[2])}>{type[1]}</span>;
}

// Folders opened in a tree, so the tree of the next tab starts the same.
const openDirs = new Set<string>();
// Cut or copied in any tree, for pasting in any other.
let clipboard: { root: string; paths: string[]; cut: boolean } | null = null;
let moving: { root: string; paths: string[] } | null = null;

interface Row { entry: Entry; key: string; depth: number }
type Editing = { kind: "file" | "folder"; parent: string } | { kind: "rename"; path: string };
const tool = "interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground";

export function FileTree({ current, reveal, folder, status, onOpenFile, onRemove, actions }: {
  /** Full path of the open file. */
  current?: string; reveal?: RevealTarget; folder: string; status: GitStatus | null; onOpenFile: (p: string, keep?: boolean) => void; onRemove?: () => void;
  /** More buttons for the header. */
  actions?: React.ReactNode;
}) {
  const toast = useToast();
  const prefs = useVmuxSettings();
  const fileMenu = useFileMenu();
  const root = trim(folder), rootKey = norm(folder);
  const [open, setOpen] = useState(true);
  const [dirs, setDirs] = useState<Map<string, Entry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([...openDirs].filter((d) => d.startsWith(`${rootKey}\\`))));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState("");
  const [anchor, setAnchor] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [problem, setProblem] = useState("");
  const [removing, setRemoving] = useState<string[] | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [, redraw] = useState(0);
  const tree = useRef<HTMLUListElement>(null);
  const loaded = useRef(dirs);
  loaded.current = dirs;
  const openNow = useRef(expanded);
  openNow.current = expanded;
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typed = useRef({ text: "", at: 0 });

  const load = useCallback(async (path: string) => {
    try {
      // Folders are often asked for by their lower-case key; the paths of their files need the real spelling.
      const key = norm(path), named = loaded.current.get(norm(parentOf(path)))?.find((entry) => norm(entry.path) === key)?.path;
      const entries = await listDir(folder, key === norm(folder) ? folder : named ?? path);
      setDirs((all) => {
        const old = all.get(norm(path));
        if (old && old.length === entries.length && old.every((e, i) => e.path === entries[i].path && e.dir === entries[i].dir)) return all;
        return new Map(all).set(norm(path), entries);
      });
      if (norm(path) === norm(folder)) setError("");
      return entries;
    } catch (e) {
      if (norm(path) === norm(folder)) setError(String(e));
      setDirs((all) => new Map(all).set(norm(path), []));
      return [];
    }
  }, [folder]);
  const expand = useCallback((keys: string[], on = true) => {
    for (const k of keys) { if (on) openDirs.add(k); else openDirs.delete(k); }
    setExpanded((all) => { const next = new Set(all); for (const k of keys) { if (on) next.add(k); else next.delete(k); } return next; });
  }, []);

  // Rows on screen, top to bottom.
  const rows = useMemo(() => {
    const list: Row[] = [];
    const add = (dir: string, depth: number) => {
      for (const entry of dirs.get(dir) ?? []) {
        const key = norm(entry.path);
        list.push({ entry, key, depth });
        if (entry.dir && expanded.has(key)) add(key, depth + 1);
      }
    };
    add(rootKey, 0);
    return list;
  }, [dirs, expanded, rootKey]);

  // Folders that are open but not read yet, from the last visit or a reveal.
  useEffect(() => { if (!dirs.has(rootKey)) void load(folder); }, [rootKey]);
  useEffect(() => { for (const row of rows) if (row.entry.dir && expanded.has(row.key) && !dirs.has(row.key)) void load(row.entry.path); }, [rows, expanded]);
  const reload = useCallback(() => { for (const dir of loaded.current.keys()) if (dir === norm(folder) || openNow.current.has(dir)) void load(dir); }, [folder, load]);
  useEffect(() => onDiskChange((change) => {
    if (norm(change.root) !== rootKey) return;
    if (change.many) { reload(); return; }
    const touched = new Set(change.paths.flatMap((path) => [norm(parentOf(trim(path))), norm(path)]));
    for (const dir of touched) if (loaded.current.has(dir)) void load(dir);
  }), [rootKey, load, reload]);

  /** Opens the folders above a path and shows it. */
  const showPath = useCallback(async (path: string, block: ScrollLogicalPosition) => {
    const target = norm(path);
    if (!target.startsWith(`${norm(folder)}\\`)) return;
    const above: string[] = [];
    for (let dir = parentOf(path.replace(/\//g, "\\")); dir.length > norm(folder).length; dir = parentOf(dir)) above.unshift(dir);
    setOpen(true);
    for (const dir of above) if (!loaded.current.has(norm(dir))) await load(dir);
    if (above.length) expand(above.map(norm));
    requestAnimationFrame(() => tree.current?.querySelector(`[data-key="${CSS.escape(target)}"]`)?.scrollIntoView({ block }));
  }, [folder, load, expand]);
  useEffect(() => {
    if (!reveal) return;
    setPicked(new Set([norm(reveal.path)])); setFocus(norm(reveal.path));
    void showPath(reveal.path, "center");
  }, [reveal, folder]);
  const follow = prefs.values["files.autoReveal"] !== false;
  useEffect(() => { if (current && follow) void showPath(current, "nearest"); }, [current, follow, folder]);

  const marks = useMemo(() => {
    const files = new Map<string, string>(), changed = new Set<string>();
    for (const c of status?.changes ?? []) {
      let path = norm(`${rootKey}\\${c.path}`);
      files.set(path, changeLetter(c.code));
      while ((path = path.slice(0, path.lastIndexOf("\\"))).length > rootKey.length) changed.add(path);
    }
    return { files, changed };
  }, [status, rootKey]);

  const at = rows.findIndex((row) => row.key === focus);
  const row = rows[at] as Row | undefined;
  const byKey = (key: string) => rows.find((r) => r.key === key);
  /** What a command works on: the picked rows when the row is one of them, without files inside a picked folder. */
  const chosen = (key = focus) => {
    const keys = picked.has(key) ? [...picked] : key ? [key] : [];
    return keys.filter((k) => !keys.some((other) => k !== other && k.startsWith(`${other}\\`))).flatMap((k) => { const r = byKey(k); return r ? [r.entry.path] : []; });
  };
  const folderAt = (r?: Row) => !r ? root : r.entry.dir ? r.entry.path : parentOf(r.entry.path);
  const fail = (title: string, e: unknown) => toast({ title, body: String(e), tone: "error" });
  const pick = (key: string) => { setPicked(new Set([key])); setFocus(key); setAnchor(key); };
  const toggle = (r: Row) => {
    if (expanded.has(r.key)) expand([r.key], false);
    else { void load(r.entry.path); expand([r.key]); }
  };
  const goTo = (index: number, extend: boolean) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!next) return;
    if (extend) {
      const from = rows.findIndex((r) => r.key === (anchor || focus)), to = rows.indexOf(next);
      setPicked(new Set(rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((r) => r.key))); setFocus(next.key);
      if (!anchor) setAnchor(focus);
    } else pick(next.key);
    requestAnimationFrame(() => tree.current?.querySelector(`[data-key="${CSS.escape(next.key)}"]`)?.scrollIntoView({ block: "nearest" }));
  };

  const start = (kind: "file" | "folder", parent: string) => {
    setProblem(""); setOpen(true);
    if (norm(parent) !== rootKey) { if (!loaded.current.has(norm(parent))) void load(parent); expand([norm(parent)]); }
    setEditing({ kind, parent });
  };
  const rename = (path: string) => { setProblem(""); setEditing({ kind: "rename", path }); };
  const stopEditing = () => { setEditing(null); setProblem(""); tree.current?.focus(); };
  const finish = async (name: string) => {
    if (!editing) return;
    try {
      if (editing.kind === "rename") {
        if (name === nameOf(editing.path)) { stopEditing(); return; }
        const to = await moveEntry(folder, editing.path, `${parentOf(editing.path)}\\${name}`);
        relocated(editing.path, to, folder);
        await load(parentOf(editing.path));
        pick(norm(to));
      } else {
        const made = await createEntry(folder, editing.parent, name, editing.kind === "folder");
        await load(editing.parent);
        pick(norm(made));
        void showPath(made, "nearest");
        if (editing.kind === "file") onOpenFile(made, true);
      }
      stopEditing();
    } catch (e) { setProblem(String(e)); }
  };
  /** Everything that knew the old path learns the new one: tabs, unsaved text and open folders. */
  const relocated = (from: string, to: string, toRoot: string) => {
    moveDocuments(from, to, toRoot);
    const old = norm(from), moved = [...openDirs].filter((d) => d === old || d.startsWith(`${old}\\`));
    expand(moved, false);
    if (norm(toRoot) === rootKey) expand(moved.map((d) => norm(to) + d.slice(old.length)));
    else moved.forEach((d) => openDirs.add(norm(to) + d.slice(old.length)));
  };
  const place = async (from: { root: string; paths: string[] }, into: string, copy: boolean) => {
    const done: { from: string; to: string }[] = [];
    try {
      for (const path of from.paths) {
        if (copy) await copyEntry(from.root, path, into, folder);
        else if (norm(parentOf(path)) !== norm(into)) {
          const to = await moveEntry(from.root, path, `${into}\\${nameOf(path)}`, folder);
          relocated(path, to, folder);
          done.push({ from: path, to });
        }
      }
    } catch (e) { fail(copy ? "Could not copy" : "Could not move", e); }
    await load(into);
    if (norm(into) !== rootKey) expand([norm(into)]);
    if (norm(from.root) === rootKey) for (const dir of new Set(from.paths.map(parentOf))) void load(dir);
    if (done.length) toast({ title: done.length === 1 ? `Moved ${nameOf(done[0].to)} to ${nameOf(into)}` : `Moved ${done.length} items to ${nameOf(into)}`, action: { label: "Undo", run: async () => {
      try {
        for (const move of done.reverse()) { const back = await moveEntry(folder, move.to, move.from, from.root); relocated(move.to, back, from.root); }
      } catch (e) { fail("Could not move back", e); }
      reload();
    } } });
  };
  const copyPicked = (cut: boolean, key?: string) => {
    const paths = chosen(key);
    if (!paths.length) return;
    clipboard = { root: folder, paths, cut };
    redraw((n) => n + 1);
  };
  const paste = async (into: string) => {
    if (!clipboard) return;
    const from = clipboard;
    if (from.cut) clipboard = null;
    await place(from, into, !from.cut);
  };
  const duplicate = async (paths: string[]) => {
    try {
      let last = "";
      for (const path of paths) last = await copyEntry(folder, path);
      for (const dir of new Set(paths.map(parentOf))) await load(dir);
      if (last) pick(norm(last));
    } catch (e) { fail("Could not duplicate", e); }
  };
  const remove = async (paths: string[]) => {
    setRemoving(null);
    try {
      await trashEntries(folder, paths);
      for (const path of paths) documentsOf(path).forEach(discardDocument);
      for (const path of paths) window.dispatchEvent(new CustomEvent("wmux:file-deleted", { detail: { path } }));
    } catch (e) { fail("Could not delete", e); }
    for (const dir of new Set(paths.map(parentOf))) void load(dir);
    setPicked(new Set());
    tree.current?.focus();
  };

  const menuFor = (r?: Row): MenuItem[] => {
    const into = folderAt(r), many = r ? chosen(r.key) : [];
    const make: MenuItem[] = [
      { label: "New File…", run: () => start("file", into) },
      { label: "New Folder…", run: () => start("folder", into) },
    ];
    const pasteItem: MenuItem = { label: "Paste", hint: "Ctrl+V", disabled: !clipboard, run: () => { void paste(into); } };
    if (!r) return [...make, "-", pasteItem, "-", ...fileMenu(root, folder, true), ...(onRemove ? ["-" as const, { label: "Remove Folder from Workspace", run: onRemove }] : [])];
    return [
      ...(r.entry.dir ? [...make, "-" as const] : []),
      ...fileMenu(r.entry.path, folder, r.entry.dir),
      "-",
      { label: "Cut", hint: "Ctrl+X", run: () => copyPicked(true, r.key) },
      { label: "Copy", hint: "Ctrl+C", run: () => copyPicked(false, r.key) },
      pasteItem,
      { label: "Duplicate", run: () => { void duplicate(many); } },
      "-",
      { label: "Rename…", hint: "F2", disabled: many.length > 1, run: () => rename(r.entry.path) },
      { label: many.length > 1 ? `Delete ${many.length} Items` : "Delete", hint: "Del", danger: true, run: () => setRemoving(many) },
    ];
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input") || e.altKey) return;
    const ctrl = e.ctrlKey || e.metaKey, key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const act = (run: () => void) => { e.preventDefault(); e.stopPropagation(); run(); };
    if (ctrl && !e.shiftKey && ["c", "x", "v", "a"].includes(key)) {
      act(() => { if (key === "v") void paste(folderAt(row)); else if (key === "a") setPicked(new Set(rows.map((r) => r.key))); else copyPicked(key === "x"); });
      return;
    }
    if (ctrl) return;
    if (key === "ArrowDown") act(() => goTo(at + 1, e.shiftKey));
    else if (key === "ArrowUp") act(() => goTo(at < 0 ? rows.length - 1 : at - 1, e.shiftKey));
    else if (key === "Home") act(() => goTo(0, e.shiftKey));
    else if (key === "End") act(() => goTo(rows.length - 1, e.shiftKey));
    else if (key === "PageDown" || key === "PageUp") act(() => goTo(at + (key === "PageDown" ? 15 : -15), e.shiftKey));
    else if (key === "ArrowRight" && row?.entry.dir) act(() => { if (expanded.has(row.key)) goTo(at + 1, false); else toggle(row); });
    else if (key === "ArrowLeft" && row) act(() => { if (row.entry.dir && expanded.has(row.key)) toggle(row); else goTo(rows.findIndex((r) => r.key === parentOf(row.key)), false); });
    else if ((key === "Enter" || key === " ") && row) act(() => { if (row.entry.dir) toggle(row); else onOpenFile(row.entry.path, key === "Enter"); });
    else if (key === "F2" && row) act(() => rename(row.entry.path));
    else if (key === "Delete" && row) act(() => setRemoving(chosen()));
    else if (key === "Escape" && (clipboard?.cut || picked.size > 1)) act(() => { if (clipboard?.cut) clipboard = null; setPicked(new Set(focus ? [focus] : [])); });
    else if (key.length === 1 && key !== " ") act(() => {
      const now = Date.now();
      typed.current = { text: now - typed.current.at < 800 ? typed.current.text + key : key, at: now };
      const from = typed.current.text.length > 1 ? at : at + 1;
      const hit = [...rows.slice(Math.max(0, from)), ...rows.slice(0, Math.max(0, from))].find((r) => r.entry.name.toLowerCase().startsWith(typed.current.text));
      if (hit) goTo(rows.indexOf(hit), false);
    });
  };
  const click = (e: MouseEvent, r: Row) => {
    tree.current?.focus({ preventScroll: true });
    if (e.ctrlKey || e.metaKey) {
      setPicked((all) => { const next = new Set(all); if (!next.delete(r.key)) next.add(r.key); return next; });
      setFocus(r.key); setAnchor(r.key);
      return;
    }
    if (e.shiftKey) { goTo(rows.indexOf(r), true); return; }
    pick(r.key);
    if (r.entry.dir) toggle(r); else onOpenFile(r.entry.path);
  };

  // Rows drag into folders of any tree, and files into panes.
  const dragStart = (e: DragEvent, r: Row) => {
    if (!picked.has(r.key)) pick(r.key);
    const paths = chosen(r.key), files = paths.filter((p) => !byKey(norm(p))?.entry.dir);
    moving = { root: folder, paths };
    e.dataTransfer.setData("application/x-vmux-paths", JSON.stringify({ root: folder, paths }));
    e.dataTransfer.setData("text/plain", paths.join("\n"));
    if (files.length === paths.length) startDrag(e, { surfaces: files.map((path): Surface => ({ ...newSurface.file(path), folder })) });
    e.dataTransfer.effectAllowed = "copyMove";
    const end = () => { window.removeEventListener("dragend", end, true); moving = null; clearTimeout(hover.current); setOver(null); };
    window.addEventListener("dragend", end, true);
  };
  const dragOver = (e: DragEvent, into: string) => {
    if (!moving || e.defaultPrevented) return;
    e.preventDefault();
    if (moving.paths.some((p) => norm(into) === norm(p) || norm(into).startsWith(`${norm(p)}\\`))) { e.dataTransfer.dropEffect = "none"; setOver(null); return; }
    e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move";
    if (over === norm(into)) return;
    setOver(norm(into));
    clearTimeout(hover.current);
    if (norm(into) !== rootKey && !expanded.has(norm(into))) hover.current = setTimeout(() => { void load(into); expand([norm(into)]); }, 700);
  };
  const drop = (e: DragEvent, into: string) => {
    clearTimeout(hover.current); setOver(null);
    if (!moving) return;
    e.preventDefault();
    const from = moving;
    moving = null;
    void place(from, into, e.ctrlKey);
  };

  const input = (depth: number, value: string, dir: boolean) => <NameInput depth={depth} value={value} dir={dir} problem={problem} onDone={finish} onCancel={stopEditing} onEdit={() => setProblem("")} />;
  const cut = clipboard?.cut && norm(clipboard.root) === rootKey ? new Set(clipboard.paths.map(norm)) : null;
  const makingIn = editing && editing.kind !== "rename" ? norm(editing.parent) : null;
  const dirtyRemoved = removing?.some((path) => documentsOf(path).some((doc) => doc.dirty));
  return <section aria-label={`Files in ${folder}`} className={cn("flex flex-col", over === rootKey && "bg-accent")} onDragOver={(e) => dragOver(e, root)} onDrop={(e) => drop(e, root)}
    onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { clearTimeout(hover.current); setOver(null); } }}>
    <div className="tree-header group sticky top-0 z-10 flex items-center bg-card pr-1 hover:bg-accent">
      <button aria-expanded={open} onClick={() => setOpen((v) => !v)} title={folder} onContextMenu={(e) => openMenu(e, menuFor())}
        className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1 text-left text-small font-medium">
        <ChevronRight className={cn("size-3 shrink-0", open && "rotate-90")} />
        <span className="truncate">{nameOf(root) || root}</span>
      </button>
      {/* Shown while the pointer or the keyboard is in the tree, so at rest there are only files. */}
      <span className="flex shrink-0 items-center opacity-0 group-hover/files:opacity-100 group-focus-within/files:opacity-100">
      <button aria-label="New file" title="New file" className={tool} onClick={() => start("file", folderAt(row))}><FilePlus className="size-4" /></button>
      <button aria-label="New folder" title="New folder" className={tool} onClick={() => start("folder", folderAt(row))}><FolderPlus className="size-4" /></button>
      <button aria-label="Refresh files" title="Refresh" className={tool} onClick={reload}><RefreshCw className="size-4" /></button>
      <button aria-label="Collapse all folders" title="Collapse all" className={tool} onClick={() => expand([...expanded], false)}><ChevronsDownUp className="size-4" /></button>
      {actions}
      </span>
    </div>
    {open && (!dirs.has(rootKey) ? <p className="p-4 text-small text-muted-foreground">Reading folder…</p> : <>
      {error && <p role="alert" className="px-4 py-2 text-small text-destructive">{error}</p>}
      <ul ref={tree} role="tree" tabIndex={0} aria-label={`Files in ${nameOf(root)}`} aria-multiselectable aria-activedescendant={row ? `tree-${row.key}` : undefined}
        onKeyDown={onKeyDown} onFocus={(e) => { if (e.target === e.currentTarget && !focus) { const first = (current && byKey(norm(current))) || rows[0]; if (first) { setFocus(first.key); setAnchor(first.key); } } }}
        onContextMenu={(e) => { if (e.target === e.currentTarget) openMenu(e, menuFor()); }}
        className="peer/tree group/tree min-h-16 py-1 pb-6 outline-none">
        {makingIn === rootKey && input(0, "", (editing as { kind: string }).kind === "folder")}
        {rows.map((r) => {
          const { entry, key, depth } = r, isOpen = entry.dir && expanded.has(key);
          const letter = entry.dir ? "" : marks.files.get(key) ?? "", changed = entry.dir && marks.changed.has(key);
          if (editing?.kind === "rename" && norm(editing.path) === key) return <div key={key}>{input(depth, entry.name, entry.dir)}</div>;
          return [
            <li key={key} id={`tree-${key}`} data-key={key} role="treeitem" aria-level={depth + 1} aria-expanded={entry.dir ? isOpen : undefined} aria-selected={picked.has(key)} aria-current={current && norm(current) === key ? "true" : undefined}
              title={entry.path} draggable onDragStart={(e) => dragStart(e, r)} onDragOver={(e) => dragOver(e, folderAt(r))} onDrop={(e) => drop(e, folderAt(r))}
              onClick={(e) => click(e, r)} onDoubleClick={() => { if (!entry.dir) onOpenFile(entry.path, true); }}
              onAuxClick={(e) => { if (e.button === 1 && !entry.dir) { e.preventDefault(); onOpenFile(entry.path, true); } }}
              onContextMenu={(e) => { if (!picked.has(key)) pick(key); openMenu(e, menuFor(r)); }}
              style={{ paddingLeft: `calc(var(--space-8) + ${depth} * var(--space-12))` }}
              className={cn("flex w-full cursor-pointer items-center gap-1 py-1 pr-2 text-small select-none hover:bg-accent", (picked.has(key) || (current && norm(current) === key)) && "bg-accent",
                focus === key && "group-focus/tree:outline group-focus/tree:-outline-offset-1 group-focus/tree:outline-ring", over === key && "bg-accent outline outline-primary -outline-offset-1",
                letter && LETTER_COLOR[letter], changed && "text-active", cut?.has(key) && "opacity-50")}>
              {entry.dir ? <ChevronRight className={cn("size-3 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} /> : <span className="w-3 shrink-0" />}
              {entry.dir ? (isOpen ? <FolderOpen className="size-4 shrink-0 text-primary" /> : <Folder className="size-4 shrink-0 text-primary" />) : <FileIcon name={entry.name} />}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {!entry.dir && isDirty(entry.path) && <span title="Unsaved changes" className="size-2 shrink-0 rounded-full bg-review" />}
              {letter && <span className="shrink-0 text-tiny">{letter}</span>}
              {changed && <span className="size-1.5 shrink-0 rounded-full bg-active" title="Contains changes" />}
            </li>,
            makingIn === key && <div key={`${key}+`}>{input(depth + 1, "", (editing as { kind: string }).kind === "folder")}</div>,
          ];
        })}
        {!rows.length && !editing && <li role="none" className="px-4 py-2 text-small text-muted-foreground">This folder is empty.</li>}
      </ul>
    </>)}
    <Dialog open={!!removing} title={removing?.length === 1 ? `Delete ${nameOf(removing[0])}?` : `Delete ${removing?.length ?? 0} items?`} onClose={() => setRemoving(null)}
      footer={<><Button onClick={() => setRemoving(null)}>Cancel</Button><Button variant="danger" autoFocus onClick={() => { if (removing) void remove(removing); }}>Move to Recycle Bin</Button></>}>
      <p className="text-small text-muted-foreground">{dirtyRemoved ? "Unsaved changes will be lost. " : ""}You can restore {removing && removing.length > 1 ? "them" : "it"} from the Recycle Bin.</p>
      {removing && removing.length > 1 && <ul className="mt-2 max-h-48 overflow-auto text-small">{removing.map((path) => <li key={path} className="truncate">{path.slice(root.length + 1)}</li>)}</ul>}
    </Dialog>
  </section>;
}

/** Name of a new or renamed entry, typed in the tree. Enter or leaving the box accepts, Escape cancels. */
function NameInput({ depth, value, dir, problem, onDone, onCancel, onEdit }: { depth: number; value: string; dir: boolean; problem: string; onDone: (name: string) => void; onCancel: () => void; onEdit: () => void }) {
  const [name, setName] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  useEffect(() => {
    // After the menu gives the focus back.
    const timer = setTimeout(() => {
      const el = ref.current, dot = value.lastIndexOf(".");
      if (!el) return;
      el.focus(); el.setSelectionRange(0, !dir && dot > 0 ? dot : value.length); el.scrollIntoView({ block: "nearest" });
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => { if (problem) over.current = false; }, [problem]);
  const done = (cancel: boolean) => {
    if (over.current) return;
    over.current = true;
    if (cancel || !name.trim()) onCancel(); else onDone(name.trim());
  };
  return <div role="none" style={{ paddingLeft: `calc(var(--space-8) + ${depth} * var(--space-12))` }} className="py-0.5 pr-2">
    <div className="flex items-center gap-1">
      <span className="w-3 shrink-0" />{dir ? <Folder className="size-4 shrink-0 text-primary" /> : <FileIcon name={name} />}
      <input ref={ref} value={name} spellCheck={false} aria-label={value ? `New name for ${value}` : dir ? "Folder name" : "File name"} aria-invalid={!!problem}
        onChange={(e) => { setName(e.target.value); onEdit(); }} onBlur={() => { if (ref.current?.isConnected && document.hasFocus()) done(!!problem); }}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") done(false); else if (e.key === "Escape") { over.current = false; done(true); } }}
        className={cn("min-w-0 flex-1 rounded-sm border bg-background px-1 text-small outline-none", problem ? "border-destructive" : "border-primary")} />
    </div>
    {problem && <p role="alert" className="pt-1 pl-8 text-tiny text-destructive">{problem}</p>}
  </div>;
}
