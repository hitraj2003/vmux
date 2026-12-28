// Diff viewer like VS Code's: the old file on the left, the new file on the right, rows aligned,
// changed words highlighted, unchanged stretches folded. The minimap on the right shows
// the changes and is the scrollbar; click or drag it. Inline view is one toggle away.
import { diffLines, diffWordsWithSpace } from "diff";
import { ArrowDown, ArrowUp, Columns2, File, FilePen, Plus, RotateCw, Rows2, X } from "lucide-react";
import { IconButton } from "./icon-button";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { gitDiff, gitShow, gitStageHunk, readText, type RevisionDiff } from "../api";
import { patchHunks } from "./file-git";
import { fullPath, jumpTo } from "./file-state";
import { useNarrowPane } from "./file-responsive";
import { Minimap, type MiniLine } from "./minimap";
import { cn } from "../lib/utils";
import { useVmuxSettings } from "../settings/store";

type Kind = "same" | "del" | "add" | "mod";
interface Row { kind: Kind; left?: string; right?: string; ln?: number; rn?: number; leftParts?: Part[]; rightParts?: Part[] }
interface Part { text: string; hit: boolean }
type Item = Row | { kind: "fold"; id: number; rows: Row[] };

const CONTEXT = 3;

function buildRows(before: string, after: string): Row[] {
  const rows: Row[] = [];
  let ln = 1, rn = 1;
  const parts = diffLines(before, after);
  const lines = (v: string) => { const l = v.split("\n"); if (l[l.length - 1] === "") l.pop(); return l; };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p.added && !p.removed) {
      for (const t of lines(p.value)) rows.push({ kind: "same", left: t, right: t, ln: ln++, rn: rn++ });
      continue;
    }
    // A removal followed by an addition is a modification: pair the lines side by side.
    const del = p.removed ? lines(p.value) : [];
    const next = p.removed && parts[i + 1]?.added ? parts[++i] : null;
    const add = p.added ? lines(p.value) : next ? lines(next.value) : [];
    for (let k = 0; k < Math.max(del.length, add.length); k++) {
      const l = del[k], r = add[k];
      if (l !== undefined && r !== undefined) {
        const words = diffWordsWithSpace(l, r);
        rows.push({
          kind: "mod", left: l, right: r, ln: ln++, rn: rn++,
          leftParts: words.filter((w) => !w.added).map((w) => ({ text: w.value, hit: !!w.removed })),
          rightParts: words.filter((w) => !w.removed).map((w) => ({ text: w.value, hit: !!w.added })),
        });
      } else if (l !== undefined) rows.push({ kind: "del", left: l, ln: ln++ });
      else rows.push({ kind: "add", right: r, rn: rn++ });
    }
  }
  return rows;
}

/** Folds long unchanged stretches, keeping a few lines of context around each change. */
function fold(rows: Row[], open: Set<number>): Item[] {
  const items: Item[] = [];
  let i = 0, id = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "same") { items.push(rows[i++]); continue; }
    let j = i;
    while (j < rows.length && rows[j].kind === "same") j++;
    const run = rows.slice(i, j);
    const head = i === 0 ? 0 : CONTEXT, tail = j === rows.length ? 0 : CONTEXT;
    const foldId = id++;
    if (run.length > head + tail + 2 && !open.has(foldId)) {
      items.push(...run.slice(0, head), { kind: "fold", id: foldId, rows: run.slice(head, run.length - tail) }, ...run.slice(run.length - tail));
    } else items.push(...run);
    i = j;
  }
  return items;
}

const BG: Record<Kind, string> = { same: "", del: "bg-destructive-bg", add: "bg-active-bg", mod: "" };

function Cell({ text, parts, side, kind }: { text?: string; parts?: Part[]; side: "l" | "r"; kind: Kind }) {
  const changed = kind === "mod" || (side === "l" ? kind === "del" : kind === "add");
  const tone = side === "l" ? "bg-destructive-bg" : "bg-active-bg";
  if (text === undefined) return <div className="diff-filler" />;
  return (
    <div className={cn("min-w-0 px-2 whitespace-pre-wrap break-all", changed && tone)}>
      {parts ? parts.map((p, i) => <span key={i} className={cn(p.hit && (side === "l" ? "diff-word-del" : "diff-word-add"))}>{p.text}</span>) : text || " "}
    </div>
  );
}

/** One row of the inline view. A modified line shows as its old line, then its new line. */
function InlineRow({ row: it }: { row: Row }) {
  const lines: [string, Kind, number | undefined, number | undefined, Part[] | undefined, "l" | "r"][] =
    it.kind === "mod" ? [[it.left!, "del", it.ln, undefined, it.leftParts, "l"], [it.right!, "add", undefined, it.rn, it.rightParts, "r"]]
    : [[(it.kind === "del" ? it.left : it.right) ?? "", it.kind, it.ln, it.rn, undefined, it.kind === "del" ? "l" : "r"]];
  return <>{lines.map(([text, kind, ln, rn, parts, side], k) => (
    <div key={k} className={cn("message grid grid-cols-[3rem_3rem_1rem_minmax(0,1fr)]", BG[kind])} style={{ containIntrinsicSize: "auto 20px" }}>
      <span className="select-none pr-2 text-right text-tiny leading-5 text-muted-foreground tabular-nums">{ln ?? ""}</span>
      <span className="select-none pr-2 text-right text-tiny leading-5 text-muted-foreground tabular-nums">{rn ?? ""}</span>
      <span className="select-none text-muted-foreground">{kind === "del" ? "-" : kind === "add" ? "+" : " "}</span>
      <Cell text={text} parts={parts} side={side} kind={kind} />
    </div>
  ))}</>;
}

/** What changed between two texts, inline, without staging or a file behind it. */
export function TextDiff({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => buildRows(before, after), [before, after]);
  const [open, setOpen] = useState(new Set<number>());
  if (rows.every((row) => row.kind === "same")) return <p className="text-small text-muted-foreground">No text changes.</p>;
  return <div className="font-mono text-small">{fold(rows, open).map((it, i) => (it.kind === "fold"
    ? <button key={`f${it.id}`} onClick={() => setOpen((s) => new Set(s).add(it.id))} className="interactive block w-full bg-muted py-0.5 text-center font-sans text-tiny text-muted-foreground hover:text-foreground">Show {it.rows.length} unchanged lines</button>
    : <InlineRow key={i} row={it} />))}</div>;
}

export function DiffViewer({ folder, path, staged, revision, onClose }: { folder: string; path: string; staged: boolean; revision?: RevisionDiff; onClose: () => void }) {
  const prefs = useVmuxSettings();
  const [mode, setMode] = useState<"split" | "inline">(() => (prefs.get<string>("git.diffView") === "inline" ? "inline" : "split"));
  const [texts, setTexts] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [openFolds, setOpenFolds] = useState(new Set<number>());
  const scroller = useRef<HTMLDivElement>(null);
  const { ref: pane, narrow } = useNarrowPane();
  const layout = narrow ? "inline" : mode;
  const [activeHunk, setActiveHunk] = useState(-1);
  const programmatic = useRef(false);
  const [updating, setUpdating] = useState(false);
  const [patch, setPatch] = useState("");
  const [staging, setStaging] = useState(false);
  const stagingLock = useRef(false);
  const relative = path.replaceAll("\\", "/").replace(new RegExp(`^${folder.replaceAll("\\", "/").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`, "i"), "");

  // Another file or revision starts empty. Reading the same one again keeps the page, its scroll and open folds.
  useEffect(() => { setTexts(null); setError(""); setOpenFolds(new Set()); setActiveHunk(-1); }, [folder, path, staged, revision?.before, revision?.after, revision?.beforePath]);
  useEffect(() => {
    let live = true, request = 0;
    let pending = false, first = true;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      const id = ++request;
      // The quiet check every few seconds does not block staging or touch the page.
      if (first) setUpdating(true);
      first = false;
      const absolute = /^[a-zA-Z]:|^[\\/]/.test(path) ? path : `${folder}\\${path}`;
      try {
        const [before, after, nextPatch] = await Promise.all([
          revision ? revision.before === null ? Promise.resolve("") : gitShow(folder, revision.beforePath ?? relative, revision.before) : gitShow(folder, relative, staged ? "HEAD" : ""),
          revision ? gitShow(folder, relative, revision.after) : staged ? gitShow(folder, relative, "") : readText(folder, absolute).catch((e) => { if (String(e).startsWith("FILE_NOT_FOUND:")) return ""; throw e; }),
          !revision && !staged ? gitDiff(folder, relative) : Promise.resolve(""),
        ]);
        if (live && id === request) { setTexts((old) => old?.before === before && old.after === after ? old : { before, after }); setPatch(nextPatch); setError(""); }
      } catch (e) { if (live && id === request) setError(String(e)); }
      finally { pending = false; if (live && id === request) setUpdating(false); }
    };
    void refresh();
    const saved = (event: Event) => {
      const savedPath = (event as CustomEvent<{ path: string }>).detail.path.replaceAll("\\", "/").toLowerCase();
      const absolute = (/^[a-zA-Z]:|^[\\/]/.test(path) ? path : `${folder}/${path}`).replaceAll("\\", "/").toLowerCase();
      if (savedPath === absolute) void refresh();
    };
    window.addEventListener("wmux:file-saved", saved);
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    window.addEventListener("focus", refresh);
    window.addEventListener("wmux:git-changed", refresh);
    return () => { live = false; request++; clearInterval(timer); window.removeEventListener("wmux:file-saved", saved); window.removeEventListener("focus", refresh); window.removeEventListener("wmux:git-changed", refresh); };
  }, [folder, path, staged, revision?.before, revision?.after, revision?.beforePath, attempt]);

  const rows = useMemo(() => (texts ? buildRows(texts.before, texts.after) : []), [texts]);
  const items = useMemo(() => fold(rows, openFolds), [rows, openFolds]);
  const stats = useMemo(() => ({
    add: rows.filter((r) => r.kind === "add" || r.kind === "mod").length,
    del: rows.filter((r) => r.kind === "del" || r.kind === "mod").length,
  }), [rows]);
  // Start of each change block, for next/previous change.
  const selectedHunks = useMemo(() => patchHunks(patch), [patch]);
  const hunks = useMemo(() => !revision && !staged ? selectedHunks.map((h) => {
    const i = items.findIndex((it) => it.kind !== "fold" && it.kind !== "same" && (h.newCount ? it.rn === h.newStart : it.ln === h.oldStart));
    return Math.max(0, i);
  }) : items.map((it, i) => (it.kind !== "same" && it.kind !== "fold" && (i === 0 || items[i - 1].kind === "same" || items[i - 1].kind === "fold") ? i : -1)).filter((i) => i >= 0), [items, selectedHunks, staged, revision]);

  useEffect(() => { setActiveHunk((i) => Math.min(i, hunks.length - 1)); }, [hunks]);
  const step = (dir: 1 | -1) => {
    if (!hunks.length) return;
    const next = activeHunk < 0 ? (dir === 1 ? 0 : hunks.length - 1) : (activeHunk + dir + hunks.length) % hunks.length;
    setActiveHunk(next);
    programmatic.current = true;
    scroller.current?.querySelector(`[data-item="${hunks[next]}"]`)?.scrollIntoView({ block: "center", behavior: "instant" });
  };

  const name = path.split(/[\\/]/).pop() ?? path;
  const empty = texts && !rows.some((r) => r.kind !== "same");
  const openWorking = async () => {
    const item = items[hunks[Math.max(0, activeHunk)]];
    const line = item && item.kind !== "fold" ? item.rn ?? item.ln ?? 1 : 1;
    const absolute = fullPath(path, folder);
    if (new URLSearchParams(location.search).has("window")) {
      await (await import("../file-window")).openFileWindow({ folder, path: absolute, kind: "file", line });
    } else {
      jumpTo(absolute, { line });
      window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: absolute }));
    }
  };
  const stageHunk = async () => {
    if (stagingLock.current || activeHunk < 0 || !patch) return;
    stagingLock.current = true; setStaging(true);
    try {
      await gitStageHunk(folder, relative, patch, activeHunk, texts!.before, texts!.after);
      setActiveHunk(-1); retry((n) => n + 1);
      window.dispatchEvent(new CustomEvent("wmux:git-changed"));
    } catch (e) { setError(String(e)); }
    finally { stagingLock.current = false; setStaging(false); }
  };
  return (
    <div ref={pane} onWheelCapture={() => { programmatic.current = false; }} onPointerDownCapture={() => { programmatic.current = false; }} onKeyDownCapture={() => { programmatic.current = false; }} className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b line px-4 py-2">
        <File className="size-4 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium">{name} <span className="text-tiny font-normal text-muted-foreground">{revision ? `(${revision.after.slice(0, 8)})` : staged ? "(staged)" : "(working tree)"}</span></p>
          <p className="truncate text-tiny text-muted-foreground">{path} <span className="text-active">+{stats.add}</span> <span className="text-destructive">-{stats.del}</span></p>
        </div>
        {!revision && <IconButton label="Open working file" icon={FilePen} onClick={() => { void openWorking().catch((e) => setError(String(e))); }} />}
        {!revision && !staged && <IconButton label="Stage selected hunk" icon={Plus} aria-busy={staging} disabled={staging || updating || activeHunk < 0 || !patch || !!error} onClick={() => void stageHunk()} />}
        <button title="Previous change" aria-label="Previous change" onClick={() => step(-1)} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><ArrowUp className="size-4" /></button>
        <button title="Next change" aria-label="Next change" onClick={() => step(1)} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><ArrowDown className="size-4" /></button>
        <div className="segmented" role="group" aria-label="Layout">
          {([["split", <Columns2 key="s" className="size-3.5" />, "Side by side"], ["inline", <Rows2 key="i" className="size-3.5" />, "Inline"]] as [typeof mode, ReactNode, string][]).map(([m, icon, label]) => (
            <button key={m} title={label} aria-label={label} aria-pressed={mode === m}
              onClick={() => { setMode(m); prefs.set("git.diffView", m, "user"); }}
              className={cn("interactive rounded-sm px-2 py-0.5", mode === m ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground")}>{icon}</button>
          ))}
        </div>
        <button aria-label="Close" onClick={onClose} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-4" /></button>
      </header>

      <p role="status" className="min-h-4 px-4 text-tiny text-muted-foreground">{activeHunk >= 0 ? `Change ${activeHunk + 1} of ${hunks.length}` : ""}{narrow && mode === "split" ? " Inline shown in narrow pane." : ""}</p>
      {error ? <div role="alert" className="bg-destructive-bg p-4 text-small text-destructive"><p>{error}</p><IconButton label="Retry" icon={RotateCw} onClick={() => retry((n) => n + 1)} /></div> : !texts ? <p className="p-4 text-small text-muted-foreground">Reading changes…</p> : empty ? <p className="p-4 text-small text-muted-foreground">No text changes.</p> : (
        <div className="relative flex min-h-0 flex-1">
          {layout === "split" && (
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 grid grid-cols-2 border-b line bg-card text-tiny text-muted-foreground" style={{ marginRight: "calc(var(--space-64) + var(--space-24))" }}>
              <span className="px-12 py-1">{revision ? revision.before?.slice(0, 8) ?? "Empty tree" : staged ? "Last commit" : "Staged / last commit"}</span>
              <span className="border-l line px-12 py-1">{revision ? revision.after.slice(0, 8) : staged ? "Staged" : "Working tree"}</span>
            </div>
          )}
          <div ref={scroller} onWheel={() => { programmatic.current = false; }} onScroll={() => {
            if (programmatic.current) return;
            const el = scroller.current;
            if (!el) return;
            const bounds = el.getBoundingClientRect();
            let closest = -1, distance = Infinity;
            hunks.forEach((item, i) => { const row = el.querySelector(`[data-item="${item}"]`); if (!row) return; const d = Math.abs(row.getBoundingClientRect().top - bounds.top); if (d < distance) { distance = d; closest = i; } });
            setActiveHunk(closest);
          }} className={cn("diff-scroll content-zoom min-h-0 flex-1 overflow-auto font-mono text-small", layout === "split" && "pt-[calc(var(--space-24)/var(--content-zoom,1))]")}>
            {items.map((it, i) => {
              if (it.kind === "fold") {
                return (
                  <button key={`f${it.id}`} data-item={i} onClick={() => { setActiveHunk((h) => h < 0 && hunks.length ? 0 : h); setOpenFolds((s) => new Set(s).add(it.id)); }}
                    className="interactive block w-full bg-muted py-0.5 text-center font-sans text-tiny text-muted-foreground hover:text-foreground">
                    Show {it.rows.length} unchanged lines
                  </button>
                );
              }
              if (layout === "split") {
                return (
                  <div key={i} data-item={i} aria-current={hunks[activeHunk] === i ? "location" : undefined} className={cn(hunks[activeHunk] === i && "outline outline-2 outline-ring bg-accent", "message grid grid-cols-[3rem_minmax(0,1fr)_3rem_minmax(0,1fr)]")} style={{ containIntrinsicSize: "auto 20px" }}>
                    <span className={cn("select-none pr-2 text-right text-tiny leading-5 text-muted-foreground tabular-nums", it.kind === "del" || it.kind === "mod" ? "bg-destructive-bg" : "")}>{it.ln ?? ""}</span>
                    <Cell text={it.left} parts={it.leftParts} side="l" kind={it.kind} />
                    <span className={cn("select-none border-l line pr-2 text-right text-tiny leading-5 text-muted-foreground tabular-nums", it.kind === "add" || it.kind === "mod" ? "bg-active-bg" : "")}>{it.rn ?? ""}</span>
                    <Cell text={it.right} parts={it.rightParts} side="r" kind={it.kind} />
                  </div>
                );
              }
              return (
                <div key={i} data-item={i} aria-current={hunks[activeHunk] === i ? "location" : undefined} className={cn(hunks[activeHunk] === i && "outline outline-2 outline-ring bg-accent")}>
                  <InlineRow row={it} />
                </div>
              );
            })}
          </div>
          {!narrow && <Minimap scroller={scroller} lines={items.flatMap((it): MiniLine[] => it.kind === "fold" ? [{ text: "" }]
            : it.kind === "mod" && layout === "inline" ? [{ text: it.left ?? "", bg: "del" }, { text: it.right ?? "", bg: "add" }]
            : [{ text: (it.kind === "del" ? it.left : it.right) ?? "", bg: it.kind === "same" ? undefined : it.kind }])} />}
        </div>
      )}
    </div>
  );
}
