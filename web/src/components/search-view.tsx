// Search and replace across the folders of a workspace.
import { CaseSensitive, ChevronDown, ChevronRight, ListFilter, Regex, Replace, ReplaceAll, WholeWord, X } from "lucide-react";
import { IconButton } from "./icon-button";
import { useCallback, useEffect, useRef, useState } from "react";
import { replaceFiles, searchFiles, writeTextIf, type Replaced, type SearchMatch, type SearchQuery } from "../api";
import { cn } from "../lib/utils";
import { fullPath, isDirty, useDirtyFiles } from "./file-state";
import { FileIcon } from "./file-tree";
import { onDiskChange } from "./file-watch";
import { folderName } from "./home";
import { useToast } from "./toast";

interface Group { root: string; path: string; matches: SearchMatch[] }
interface Found { groups: Group[]; total: number; truncated: boolean; error: string }

const tool = "interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground";
const field = "min-w-0 flex-1 rounded-md border line bg-background px-2 py-1 text-small outline-none focus:border-primary";
const blank = { text: "", case: false, word: false, regex: false, include: "", exclude: "", replace: "" };
/** What a search opened from elsewhere should look for, such as "Find in Folder" or the selected text. */
export interface SearchRequest { n: number; text?: string; include?: string }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function SearchView({ folders, visible, request, onOpen }: {
  folders: string[]; visible: boolean; request?: SearchRequest; onOpen: (path: string, line: number, column?: number) => void;
}) {
  const toast = useToast();
  const [query, setQuery] = useState(blank);
  const [replacing, setReplacing] = useState(false);
  const [filters, setFilters] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [writing, setWriting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const run = useRef(0);
  const roots = JSON.stringify(folders);
  useDirtyFiles();
  useEffect(() => { if (visible) { input.current?.focus(); input.current?.select(); } }, [visible]);
  useEffect(() => {
    if (!request) return;
    setQuery((q) => ({ ...q, ...(request.text ? { text: request.text, regex: false } : {}), ...(request.include !== undefined ? { include: request.include } : {}) }));
    if (request.include) setFilters(true);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
  }, [request?.n]);

  const asked = useCallback((): SearchQuery => ({ ...query, replace: replacing ? query.replace : null }), [query, replacing]);
  /** One folder after the other: a newer search stops the one before it. */
  const search = useCallback(async () => {
    const own = ++run.current;
    if (!query.text) { setFound(null); setBusy(false); return; }
    setBusy(true);
    const next: Found = { groups: [], total: 0, truncated: false, error: "" };
    for (const root of JSON.parse(roots) as string[]) {
      try {
        const result = await searchFiles(root, asked());
        if (own !== run.current) return;
        next.groups.push(...result.files.map((file) => ({ root, ...file })));
        next.total += result.total; next.truncated ||= result.truncated;
      } catch (e) {
        if (own !== run.current || String(e).includes("STALE")) { if (own === run.current) setBusy(false); return; }
        next.error = String(e);
        break;
      }
    }
    setFound(next); setBusy(false);
  }, [asked, query.text, roots]);
  useEffect(() => {
    if (!query.text) { run.current++; setFound(null); setBusy(false); return; }
    const timer = setTimeout(() => { void search(); }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  // Results follow the files while the view is open.
  useEffect(() => {
    if (!visible || !query.text) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onDiskChange((change) => { if (change.paths.length || change.many) { clearTimeout(timer); timer = setTimeout(() => { void search(); }, 800); } });
    return () => { stop(); clearTimeout(timer); };
  }, [visible, search]);

  const set = (patch: Partial<typeof blank>) => setQuery((q) => ({ ...q, ...patch }));
  const drop = (group: Group) => setFound((f) => f && { ...f, groups: f.groups.filter((g) => g !== group), total: f.total - group.matches.length });
  const replace = async (groups: Group[]) => {
    const unsaved = groups.filter((g) => isDirty(fullPath(g.path, g.root)));
    if (unsaved.length) { toast({ title: "Save these files first", body: unsaved.map((g) => g.path).join("\n"), tone: "attention" }); return; }
    setWriting(true);
    const done: { root: string; files: Replaced[] }[] = [];
    try {
      for (const root of new Set(groups.map((g) => g.root))) {
        done.push({ root, files: await replaceFiles(root, asked(), groups.filter((g) => g.root === root).map((g) => g.path)) });
      }
    } catch (e) { toast({ title: "Could not replace", body: String(e), tone: "error" }); }
    setWriting(false);
    const files = done.flatMap(({ root, files }) => files.map((file) => ({ root, ...file }))), count = files.reduce((n, f) => n + f.count, 0);
    if (count) toast({ title: `Replaced ${count === 1 ? "1 match" : `${count} matches`} in ${plural(files.length, "file")}`, tone: "success", action: { label: "Undo", run: async () => {
      const kept: string[] = [];
      for (const file of files) await writeTextIf(file.root, fullPath(file.path, file.root), file.before, file.after).catch(() => kept.push(file.path));
      if (kept.length) toast({ title: "Some files changed since and were left alone", body: kept.join("\n"), tone: "attention" });
      void search();
    } } });
    void search();
  };

  const toggle = (key: "case" | "word" | "regex", label: string, icon: React.ReactNode) => (
    <button aria-label={label} title={label} aria-pressed={query[key]} onClick={() => set({ [key]: !query[key] })}
      className={cn(tool, query[key] && "bg-accent text-primary")}>{icon}</button>
  );
  const groups = found?.groups ?? [];
  const status = busy && !found ? "Searching…" : found?.error ? found.error : !query.text ? "" : !found ? "" : !found.total ? "No results. Files in .gitignore are skipped."
    : `${found.total === 1 ? "1 match" : `${found.total} matches`} in ${plural(groups.length, "file")}${found.truncated ? ". There are more: narrow the search." : ""}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex gap-1 border-b line p-2">
        <button aria-label={replacing ? "Hide replace" : "Show replace"} title={replacing ? "Hide replace" : "Replace"} aria-expanded={replacing} onClick={() => setReplacing((v) => !v)} className={cn(tool, "self-start")}>
          {replacing ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</button>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-1">
            <input ref={input} value={query.text} onChange={(e) => set({ text: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") void search(); }}
              placeholder="Search" aria-label="Search in files" spellCheck={false} className={field} />
            {toggle("case", "Match case", <CaseSensitive className="size-4" />)}
            {toggle("word", "Match whole word", <WholeWord className="size-4" />)}
            {toggle("regex", "Use regular expression", <Regex className="size-4" />)}
          </div>
          {replacing && <div className="flex items-center gap-1">
            <input value={query.replace} onChange={(e) => set({ replace: e.target.value })} placeholder="Replace" aria-label="Replace with" spellCheck={false} className={field} />
            <button aria-label="Replace all" title="Replace all" disabled={!groups.length || busy || writing || found?.truncated} onClick={() => { void replace(groups); }} className={cn(tool, "disabled:pointer-events-none disabled:opacity-50")}><ReplaceAll className="size-4" /></button>
          </div>}
          {filters ? <>
            <input value={query.include} onChange={(e) => set({ include: e.target.value })} placeholder="Files to include, like src, *.ts" aria-label="Files to include" spellCheck={false} className={cn(field, "flex-none")} />
            <input value={query.exclude} onChange={(e) => set({ exclude: e.target.value })} placeholder="Files to exclude, like *.test.ts" aria-label="Files to exclude" spellCheck={false} className={cn(field, "flex-none")} />
          </> : null}
          <IconButton label={filters ? "Search all files" : "Filter files"} icon={ListFilter} aria-expanded={filters} className={cn("self-start", filters && "bg-accent text-primary")} onClick={() => { if (filters) set({ include: "", exclude: "" }); setFilters((v) => !v); }} />
        </div>
      </div>
      <p role="status" className={cn("px-3 py-1 text-tiny text-muted-foreground", found?.error && "text-destructive")}>{status}</p>
      <ul aria-label="Search results" className="min-h-0 flex-1 overflow-auto pb-2" onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const list = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-row]")], at = list.indexOf(document.activeElement as HTMLButtonElement);
        list[Math.max(0, Math.min(list.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
      }}>
        {groups.map((group) => {
          const key = `${group.root}|${group.path}`, hidden = closed.has(key), slash = Math.max(group.path.lastIndexOf("\\"), group.path.lastIndexOf("/"));
          return (
            <li key={key}>
              <div className="group flex items-center gap-1 pr-2 hover:bg-accent focus-within:bg-accent">
                <button data-row aria-expanded={!hidden} title={fullPath(group.path, group.root)} onClick={() => setClosed((all) => { const next = new Set(all); if (!next.delete(key)) next.add(key); return next; })}
                  className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1 text-left text-small">
                  <ChevronRight className={cn("size-3 shrink-0 text-muted-foreground", !hidden && "rotate-90")} /><FileIcon name={group.path} />
                  <span className="shrink-0 font-medium">{group.path.slice(slash + 1)}</span>
                  <span className="truncate text-tiny text-muted-foreground">{[folders.length > 1 ? folderName(group.root) : "", slash > 0 ? group.path.slice(0, slash) : ""].filter(Boolean).join("\\")}</span>
                </button>
                {replacing && <button aria-label={`Replace in ${group.path}`} title="Replace in this file" disabled={writing || busy} onClick={() => { void replace([group]); }} className="interactive rounded-sm p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"><Replace className="size-3.5" /></button>}
                <button aria-label={`Leave out ${group.path}`} title="Leave out of the results" onClick={() => drop(group)} className="interactive rounded-sm p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"><X className="size-3.5" /></button>
                <span className="text-tiny tabular-nums text-muted-foreground">{group.matches.length}</span>
              </div>
              {!hidden && <ul>{group.matches.map((m, i) => (
                <li key={i}><button data-row onClick={() => onOpen(fullPath(group.path, group.root), m.line, m.column)} className="flex w-full gap-2 py-0.5 pr-2 pl-8 text-left font-mono text-tiny text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent">
                  <span className="w-8 shrink-0 text-right tabular-nums">{m.line}</span>
                  <span className="truncate whitespace-pre">{m.before.trimStart()}{replacing
                    ? <><del className="rounded-sm bg-destructive/20">{m.text}</del>{m.replaced && <ins className="rounded-sm bg-active-bg text-foreground no-underline">{m.replaced}</ins>}</>
                    : <mark className="rounded-sm bg-primary/30 text-foreground">{m.text}</mark>}{m.after}</span></button></li>
              ))}</ul>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
