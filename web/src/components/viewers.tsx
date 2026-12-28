// Read-only file and diff viewers, plus Go to file (Ctrl+P) and the New folder dialog.
import { ChevronRight, File, FolderPlus, ListTree, Maximize, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react";
import { IconButton } from "./icon-button";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useNarrowPane } from "./file-responsive";
import { fullPath, onJump, type Jump } from "./file-state";
import { useFileDocument } from "./file-document";
import { installFileCloseGuard } from "./file-close-guard";
import { fileFolder } from "../layout";
import { folderName } from "./home";
import type { EditorHandle } from "./code-editor";
import { createFolder, listFiles, readImage, readText, reveal } from "../api";
import { pickFolder } from "../engine";
import { matchFiles } from "./file-match";
import { cn } from "../lib/utils";
import { useVmuxSettings } from "../settings/store";
import { Button, Dialog } from "../ui";

export type View = { kind: "file"; path: string } | { kind: "diff"; path: string; staged: boolean };

function Header({ folder, title, detail, onClose, actions, crumb }: { folder: string; title: string; detail: string; onClose: () => void; actions?: React.ReactNode; crumb?: (el: HTMLElement | null) => void }) {
  const base = folder.replace(/[\\/]+$/, "");
  const inside = detail.toLowerCase().startsWith(`${base.toLowerCase()}\\`);
  const crumbs = (inside ? [base.split(/[\\/]/).pop()!, ...detail.slice(base.length + 1).split(/[\\/]/)] : detail.split(/[\\/]/)).slice(0, -1);
  return (
    <header className="flex-wrap overflow-hidden flex items-center gap-3 border-b line px-4 py-2">
      <nav aria-label="File path" title={detail} className="flex min-w-32 flex-1 items-center gap-1 text-small text-muted-foreground">
        {crumbs.map((part, i) => <span key={i} className="flex min-w-0 items-center gap-1"><span className="truncate">{part}</span><ChevronRight className="size-3 shrink-0" /></span>)}
        <span className="min-w-8 truncate font-medium text-foreground">{title}</span>
        {crumb && <span ref={crumb} className="flex min-w-0" />}
      </nav>
      {actions}
      <button aria-label="Close" onClick={onClose} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-4" /></button>
    </header>
  );
}

const CodeEditor = lazy(() => import("./markdown/synced-editor"));
const TextDiff = lazy(() => import("./diff-view").then((m) => ({ default: m.TextDiff })));
const MarkdownPreview = lazy(() => import("./markdown/preview"));
const opening = <p className="p-4 text-small text-muted-foreground">Opening…</p>;

export type ViewerKind = "text" | "edit" | "image";
export const defaultViewer = (path: string): ViewerKind =>
  /\.(png|jpe?g|jfif|gif|webp|svg|bmp|ico|avif|tiff?)$/i.test(path) ? "image" : "edit";

export function FileViewer({ folder, path, viewer, onClose }: { folder: string; path: string; viewer?: ViewerKind; onClose: () => void }) {
  const kind = viewer ?? defaultViewer(path);
  if (kind === "edit") return <MarkdownEditor folder={folder} path={path} onClose={onClose} />;
  if (kind === "image") return <ImageViewer folder={folder} path={path} onClose={onClose} />;
  return <CodeViewer folder={folder} path={path} onClose={onClose} />;
}

type MdMode = "edit" | "split" | "preview";

/** Text editor; for Markdown files also with a preview: source, live preview, or both side by side. Ctrl+S saves; the tab shows unsaved changes. */
function MarkdownEditor({ folder, path, onClose }: { folder: string; path: string; onClose: () => void }) {
  const absolute = /^[a-zA-Z]:|^[\\/]/.test(path) ? path : `${folder}\\${path}`;
  const markdown = /\.(md|markdown|mdx)$/i.test(path);
  const { doc, saved, text, error, status: said, conflict, missing, dirty } = useFileDocument(folder, absolute);
  const changeText = doc.change;
  const prefs = useVmuxSettings();
  const [mode, setMode] = useState<MdMode>(() => (markdown ? prefs.get<MdMode>("editor.markdownView") || "edit" : "edit"));
  const { ref: pane, narrow } = useNarrowPane();
  const effectiveMode = mode === "split" && narrow ? "edit" : mode;
  const [outline, setOutline] = useState(false);
  const [comparison, setComparison] = useState<string | null>(null);
  const wrapLines = prefs.get<boolean>("editor.wordWrap") !== false;
  const autosave = prefs.get<boolean>("editor.autosave");
  const [editor, setEditor] = useState<EditorHandle | null>(null);
  const [status, setStatus] = useState<HTMLElement | null>(null);
  const [crumb, setCrumb] = useState<HTMLElement | null>(null);
  const [asking, setAsking] = useState<"reload" | "overwrite" | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  useEffect(installFileCloseGuard, []);
  const loaded = saved !== null;
  const [line, setLine] = useState(0);
  const [column, setColumn] = useState<number | undefined>(undefined);
  const [focusing, setFocusing] = useState(false);
  useEffect(() => {
    if (!loaded) return;
    return onJump(absolute, (jump) => {
      if (jump.preview) setMode("preview");
      if (jump.focus) setFocusing(true);
      if (!jump.line) return;
      setMode((m) => (m === "preview" ? "split" : m));
      setLine(jump.line);
      setColumn(jump.column);
    });
  }, [loaded, absolute]);
  // The editor loads on first use, so a jump waits for it.
  useEffect(() => { if (editor && line) { editor.reveal(line, column); setLine(0); } }, [editor, line, column]);
  useEffect(() => { if (editor && focusing) { editor.focus(); setFocusing(false); } }, [editor, focusing]);
  useEffect(() => {
    if (!autosave || !dirty) return;
    const timer = setTimeout(() => { void doc.save(false, true).catch(() => {}); }, 1000);
    return () => clearTimeout(timer);
  }, [text, autosave, dirty]);
  const save = () => { void doc.save().catch(() => {}); };
  // Keep the preview roughly in step with the source while scrolling.
  const syncScroll = (ratio: number) => {
    const p = preview.current;
    if (p) p.scrollTop = ratio * (p.scrollHeight - p.clientHeight);
  };
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <div ref={pane} className="flex min-h-0 flex-1 flex-col" onKeyDown={(event) => {
      if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); save(); }
    }}>
      <Header folder={folder} title={`${dirty ? "● " : ""}${absolute.split(/[\\/]/).pop() ?? path}`} detail={absolute} onClose={onClose} crumb={effectiveMode === "preview" ? undefined : setCrumb}
        actions={<>
          {markdown && <div className="segmented" role="group" aria-label="View">
            {(["edit", "split", "preview"] as MdMode[]).map((m) => (
              <button key={m} onClick={() => setMode(m)} aria-pressed={mode === m}
                className={cn("interactive rounded-sm px-2 py-0.5 text-tiny capitalize", mode === m ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground")}>{m}</button>
            ))}
          </div>}
          {markdown && mode !== "edit" && <button type="button" aria-label="Toggle outline" aria-pressed={outline}
            onClick={() => setOutline((shown) => !shown)} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><ListTree className="size-4" /></button>}
          <Button variant={dirty ? "primary" : "ghost"} disabled={!dirty} onClick={save}>Save</Button>
        </>} />
      <Dialog wide open={comparison !== null} onClose={() => setComparison(null)} title="Compare with disk"
        footer={<Button onClick={() => setComparison(null)}>Close</Button>}>
        <p className="pb-2 text-small text-muted-foreground">Red lines are only on disk. Green lines are only in your version.</p>
        <Suspense fallback={opening}><TextDiff before={(comparison ?? "").replace(/\r\n?/g, "\n")} after={text} /></Suspense>
      </Dialog>
      {mode === "split" && narrow && <p role="status" className="px-4 py-1 text-tiny text-muted-foreground">Source shown in narrow pane. Choose Preview to read Markdown.</p>}
      {conflict && <div role="alert" className="flex flex-wrap items-center gap-3 bg-review-bg p-3 text-small text-review">
        <span>File changed on disk. Your edits are preserved.</span>
        <Button onClick={async () => {
          try { setComparison(await readText(folder, absolute)); } catch (e) { doc.update({ status: String(e) }); }
        }}>Compare</Button>
        <Button onClick={() => setAsking("reload")}>Reload</Button>
        <Button onClick={() => setAsking("overwrite")}>Overwrite</Button>
      </div>}
      <Dialog open={asking !== null} onClose={() => setAsking(null)} title={asking === "reload" ? "Reload from disk?" : "Overwrite the file on disk?"} footer={<>
        <Button onClick={() => setAsking(null)}>Cancel</Button>
        <Button autoFocus variant="primary" onClick={() => { if (asking === "reload") void doc.refresh(true); else void doc.save(true).catch(() => {}); setAsking(null); }}>{asking === "reload" ? "Reload" : "Overwrite"}</Button></>}>
        <p className="text-small">{asking === "reload" ? "Your unsaved edits to this file are lost." : "The other change to this file is replaced with your version."}</p>
      </Dialog>
      {missing && saved !== null && <div role="alert" className="flex flex-wrap items-center gap-3 bg-review-bg p-3 text-small text-review">
        <span>This file was deleted or moved on disk. Its text is still here.</span>
        <Button onClick={save}>Save it again</Button>
        <Button onClick={onClose}>Close</Button>
      </div>}
      {error && !missing && saved !== null && <p role="alert" className="p-3 text-small text-destructive">{error}</p>}
      {error && saved === null ? <p role="alert" className="p-4 text-destructive">{error}</p> : saved === null ? <p className="p-4 text-muted-foreground">Opening…</p> : (
        <div className="flex min-h-0 flex-1">
          {effectiveMode !== "preview" && (
            <div className={cn("flex min-w-0 flex-1", effectiveMode === "split" && "border-r line")}>
              <Suspense fallback={opening}>
                <CodeEditor key={absolute} path={absolute} folder={folder} text={text} wrap={wrapLines} status={status} crumb={crumb} onSave={save} onScroll={syncScroll} onReady={setEditor}
                  onChange={changeText} />
              </Suspense>
            </div>
          )}
          {effectiveMode !== "edit" && (
            <Suspense fallback={opening}><MarkdownPreview text={text} folder={folder} path={absolute} outline={outline} scrollRef={preview}
              onChange={changeText} /></Suspense>
          )}
        </div>
      )}
      <footer className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-3 border-t line px-4 text-tiny text-muted-foreground">
        {markdown && <span>{words} words</span>}
        <span className={cn("min-w-0 truncate", said.startsWith("Could not save:") && "text-destructive")} role={said.startsWith("Could not save:") ? "alert" : "status"} aria-live={said.startsWith("Could not save:") ? "assertive" : "polite"}>{said || (dirty ? "Unsaved changes, Ctrl+S saves" : "")}</span>
        <span className="flex-1" />
        <span ref={setStatus} className="flex min-w-0 flex-wrap items-center gap-x-2" />
      </footer>
    </div>
  );
}

function CodeViewer({ folder, path, onClose }: { folder: string; path: string; onClose: () => void }) {
  const absolute = /^[a-zA-Z]:|^[\\/]/.test(path) ? path : `${folder}\\${path}`;
  const { text, saved, error } = useFileDocument(folder, absolute);
  const [editor, setEditor] = useState<EditorHandle | null>(null);
  const [status, setStatus] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!editor) return;
    return onJump(absolute, ({ line, column }: Jump) => { if (line) editor.reveal(line, column); });
  }, [editor, absolute]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header folder={folder} title={absolute.split(/[\\/]/).pop() ?? path} detail={absolute} onClose={onClose}
        actions={<Button variant="ghost" onClick={() => reveal(absolute)}>Show in Explorer</Button>} />
      <div className="flex min-h-0 flex-1">
        {error ? <p className="p-4 text-small text-muted-foreground">{error}</p> : saved === null ? opening : (
          <Suspense fallback={opening}><CodeEditor key={absolute} path={absolute} folder={folder} text={text} readOnly status={status} onReady={setEditor} /></Suspense>
        )}
      </div>
      <footer className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-3 border-t line px-4 text-tiny text-muted-foreground">
        <span className="flex-1">Read only</span>
        <span ref={setStatus} className="flex min-w-0 flex-wrap items-center gap-x-2" />
      </footer>
    </div>
  );
}

export { DiffViewer } from "./diff-view";

/** Ctrl+P: fuzzy search over every workspace folder. "name:120" opens the file at that line. */
export function GoToFile({ folders, open, onClose, onOpen }: { folders: string[]; open: boolean; onClose: () => void; onOpen: (path: string, at?: Jump) => void }) {
  const [files, setFiles] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [attempt, retry] = useState(0);
  const activeResult = useRef<HTMLLIElement>(null);
  // Cleared while drawing, not in an effect: the box can have the focus before an effect runs, and typing would add to the old text.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) { setWasOpen(open); if (open) { setQuery(""); setActive(0); } }
  useEffect(() => {
    if (!open) return;
    let live = true;
    setActive(0); setFiles([]); setLoading(true); setLoadError("");
    Promise.allSettled(folders.map((folder) => listFiles(folder).then((files) => files.map((file) => fullPath(file, folder)))))
      .then((all) => { if (!live) return; setFiles([...new Set(all.flatMap((r) => r.status === "fulfilled" ? r.value : []))]); setLoadError(all.flatMap((r) => r.status === "rejected" ? [String(r.reason)] : []).join("; ")); setLoading(false); });
    input.current?.focus();
    return () => { live = false; };
  }, [open, JSON.stringify(folders), attempt]);
  const position = /:(\d+)(?::(\d+))?$/.exec(query.trim());
  const results = useMemo(() => matchFiles(files, query.trim().replace(/:\d*(:\d*)?$/, "")), [files, query]);
  useEffect(() => { activeResult.current?.scrollIntoView({ block: "nearest" }); }, [active, results]);
  const choose = (i: number) => { const f = results[i]; if (f) { onClose(); onOpen(f, position ? { line: Number(position[1]), column: position[2] ? Number(position[2]) : undefined } : undefined); } };
  return (
    <Dialog open={open} onClose={onClose} title="Go to file">
            <input ref={input} value={query} placeholder="File name, or name:line" aria-label="Go to file" role="combobox" aria-expanded={open} aria-controls="goto-results" aria-autocomplete="list" aria-activedescendant={results[active] ? `goto-result-${active}` : undefined}
              onChange={(e) => { setQuery(e.target.value); setActive(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.max(0, Math.min(i + 1, results.length - 1))); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
                // Without this the key goes on to the editor that just got the focus.
                else if (e.key === "Enter") { e.preventDefault(); choose(active); }
                else if (e.key === "Escape") onClose();
              }}
              className="h-12 border-b line bg-transparent px-4 text-body outline-none placeholder:text-muted-foreground" />
            {loadError && <p role="alert" className="p-2 text-small text-destructive">{loadError} <IconButton label="Retry" icon={RotateCw} onClick={() => retry((n) => n + 1)} /></p>}
            <ul id="goto-results" role="listbox" aria-label="Files" className="max-h-80 min-h-0 overflow-auto p-1">
              {results.map((f, i) => {
                const name = f.split(/[\\/]/).pop();
                const root = fileFolder({ folders }, f);
                return (
                  <li key={f} id={`goto-result-${i}`} role="option" aria-selected={i === active} ref={i === active ? activeResult : undefined} onMouseEnter={() => setActive(i)} onClick={() => choose(i)}
                    className={cn("flex cursor-pointer items-center gap-2 rounded-md px-3 py-1", i === active && "bg-accent")}>
                    <File className="size-4 shrink-0 text-muted-foreground" />
                    <span className="text-small">{name}</span>
                    <span title={f} className="truncate text-tiny text-muted-foreground">{folderName(root)} / {f.slice(root.length).replace(/^[\\/]+/, "")}</span>
                  </li>
                );
              })}
              {!results.length && <li className="px-3 py-6 text-center text-small text-muted-foreground">{loading ? "Reading files..." : files.length ? "No matching files." : loadError ? "Unable to read files." : "This folder contains no files."}</li>}
            </ul>
    </Dialog>
  );
}

export interface References { id: string; name: string; folder?: string; hits?: { path: string; line: number; text: string }[]; total?: number; error?: string }

/** Find File References: every line in the folder that mentions the file's name. */
export function ReferencesDialog({ refs, onClose, onOpen }: { refs: References | null; onClose: () => void; onOpen: (path: string, line: number) => void }) {
  return (
    <Dialog open={!!refs} onClose={onClose} title={refs ? `References to ${refs.name}` : ""} footer={<Button autoFocus onClick={onClose}>Close</Button>}>
      {refs?.error ? <p className="text-small text-destructive">{refs.error}</p>
        : !refs?.hits ? <p className="text-small text-muted-foreground">Searching…</p>
        : !refs.hits.length ? <p className="text-small text-muted-foreground">No file mentions {refs.name}.</p> : (
          <>
            <p className="mb-2 text-tiny text-muted-foreground">{refs.total} lines{(refs.total ?? 0) > refs.hits.length ? `, first ${refs.hits.length} shown` : ""}</p>
            <ul className="max-h-[50vh] overflow-auto">
              {refs.hits.map((h) => (
                <li key={`${h.path}:${h.line}`}>
                  <button onClick={() => onOpen(h.path, h.line)} className="w-full rounded-md px-2 py-1 text-left hover:bg-accent">
                    <span className="block truncate text-small">{h.path}:{h.line}</span>
                    <span className="block truncate font-mono text-tiny text-muted-foreground">{h.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
    </Dialog>
  );
}

/** Creates a new folder and opens it, for starting a session in a fresh directory. */
export function NewFolderDialog({ open, onClose, onCreated, parent: initialParent }: {
  open: boolean; onClose: () => void; onCreated: (path: string) => void; parent: string;
}) {
  const [parent, setParent] = useState(initialParent);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { if (open) { setParent(initialParent); setName(""); setError(""); } }, [open, initialParent]);
  const create = async () => {
    if (!name.trim() || /[<>:"|?*]/.test(name)) { setError("Enter a valid folder name."); return; }
    try { onCreated(await createFolder(`${parent.replace(/[\\/]+$/, "")}\\${name.trim()}`)); onClose(); }
    catch (e) { setError(String(e)); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="New folder"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={create}><FolderPlus className="size-4" />Create and open</Button></>}>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-small">
          <span className="font-medium">Location</span>
          <span className="flex gap-2">
            <input value={parent} onChange={(e) => setParent(e.target.value)} className="surface-raised min-w-0 flex-1 rounded-md px-3 py-2 outline-none focus:outline-2 focus:outline-ring" />
            <Button onClick={async () => { try { const p = await pickFolder(); if (p) setParent(p); } catch (e) { setError(String(e)); } }}>Browse…</Button>
          </span>
        </label>
        <label className="flex flex-col gap-1 text-small">
          <span className="font-medium">Folder name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()}
            className="surface-raised rounded-md px-3 py-2 outline-none focus:outline-2 focus:outline-ring" />
        </label>
        {error && <p className="text-small text-destructive">{error}</p>}
      </div>
    </Dialog>
  );
}

/** Image preview: fit to the pane or actual size, zoom with the buttons or Ctrl+wheel, transparency shown on a checkerboard. */
function ImageViewer({ folder, path, onClose }: { folder: string; path: string; onClose: () => void }) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => { if (!el.clientWidth) return; const pad = parseFloat(getComputedStyle(el).getPropertyValue("--space-16")); setViewport({ w: Math.max(0, el.clientWidth - pad * 2), h: Math.max(0, el.clientHeight - pad * 2) }); };
    const observer = new ResizeObserver(measure); observer.observe(el); measure();
    return () => observer.disconnect();
  }, [src]);
  const [scale, setScale] = useState<number | "fit">("fit");
  useEffect(() => {
    setSrc(""); setError(""); setSize(null); setScale("fit");
    readImage(folder, path).then(setSrc).catch((e) => setError(String(e)));
  }, [folder, path]);
  const name = path.split(/[\\/]/).pop() ?? path;
  const fitScale = size && viewport.w && viewport.h ? Math.min(1, viewport.w / size.w, viewport.h / size.h) : 1;
  const zoom = (factor: number) => setScale((s) => Math.min(16, Math.max(0.05, (s === "fit" ? fitScale : s) * factor)));
  const tool = "interactive rounded-md px-2 py-1 text-tiny text-muted-foreground hover:bg-accent hover:text-foreground";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b line px-4 py-2">
        <File className="size-4 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium">{name}</p>
          <p className="truncate text-tiny text-muted-foreground">{path}{size ? `, ${size.w} × ${size.h}` : ""}</p>
        </div>
        <IconButton label="Zoom out" icon={ZoomOut} onClick={() => zoom(1 / 1.25)} />
        <span className="w-12 text-center text-tiny tabular-nums text-muted-foreground">{scale === "fit" ? "Fit" : `${Math.round(scale * 100)}%`}</span>
        <IconButton label="Zoom in" icon={ZoomIn} onClick={() => zoom(1.25)} />
        <IconButton label="Fit to window" icon={Maximize} onClick={() => setScale("fit")} />
        <button className={tool} onClick={() => setScale(1)}>100%</button>
        <button aria-label="Close" onClick={onClose} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-4" /></button>
      </header>
      {error ? <p className="p-4 text-small text-muted-foreground">{error}</p> : !src ? <p className="p-4 text-small text-muted-foreground">Loading image…</p> : (
        <div ref={stage} className="image-stage min-h-0 flex-1 overflow-auto"
          onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); e.stopPropagation(); zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1); } }}>
          <div className="flex min-h-full min-w-full w-max p-4">
            <img src={src} alt={name} draggable={false}
              onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              onError={() => setError("This image format can't be shown here.")}
              className="image-checker m-auto shrink-0"
              style={{ width: size ? size.w * (scale === "fit" ? fitScale : scale) : undefined, maxWidth: "none", imageRendering: scale !== "fit" && scale > 2 ? "pixelated" : undefined }} />
          </div>
        </div>
      )}
    </div>
  );
}
