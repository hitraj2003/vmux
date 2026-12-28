// Split panes with tabs, like cmux. Dividers drag to resize; the focused pane gets a ring,
// a pane whose agent needs you gets an attention ring.
import { Columns2, FileCode2, FileDiff, Globe, Maximize2, MessageSquare, Minimize2, MoreHorizontal, PanelRight, Pin, Plus, Rows2, Settings, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import type { DropZone, Node, Pane, Surface } from "../layout";
import { cn } from "../lib/utils";
import { dragged, resizeStep, useResizeDrag, startDrag, useDragging, type DragItem } from "./drag";
import { openMenu, type MenuItem } from "./context-menu";

export interface SurfaceInfo { title: string; icon?: ReactNode; dirty?: boolean; badge?: number; attention?: boolean; running?: boolean }

export interface PaneHandlers {
  /** Panes hidden now: a closed work area, or everything but the zoomed pane. They stay mounted. */
  hidden: (paneId: string) => boolean;
  /** Pane id of the work area, with its own buttons. */
  area?: string;
  /** Buttons for the tab that shows, before the pane's own. */
  tools: (pane: Pane) => ReactNode;
  areaMenu: () => MenuItem[];
  onAreaClose: () => void;
  onZoom: (paneId: string) => void;
  focused: string;
  zoomed?: string;
  info: (s: Surface) => SurfaceInfo;
  render: (s: Surface, pane: Pane, visible: boolean) => ReactNode;
  onFocus: (paneId: string) => void;
  onSelect: (paneId: string, surfaceId: string) => void;
  onClose: (paneId: string, surfaceId: string) => void;
  menu: (pane: Pane, s: Surface) => MenuItem[];
  terminalMenu: (pane: Pane) => MenuItem[];
  onPin: (paneId: string, surfaceId: string) => void;
  onSplit: (paneId: string, dir: "row" | "col") => void;
  onNewTab: (paneId: string, kind: "start" | "terminal") => void;
  onResize: (splitId: string, sizes: number[]) => void;
  onDropItem: (item: DragItem, toPane: string, zone: DropZone, index?: number) => void;
}

const isTab = (_: DragEvent) => !!dragged();
/** Views of plain elements, whose own drop places must stay reachable. */
const takesDrops = (kind?: Surface["kind"]) => kind === "side" || kind === "task" || kind === "start";

/** The side of a pane nearest the pointer. Dropping on the content always makes a pane of its own there; only the tab bar joins tabs. */
function zoneAt(e: DragEvent<HTMLElement>): DropZone {
  const r = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  const edges: [DropZone, number][] = [["left", x], ["right", 1 - x], ["top", y], ["bottom", 1 - y]];
  return edges.sort((a, b) => a[1] - b[1])[0][0];
}

export const SURFACE_ICON: Record<Surface["kind"], ReactNode> = {
  start: <MessageSquare className="size-3" />,
  task: <MessageSquare className="size-3" />,
  terminal: <SquareTerminal className="size-3" />,
  file: <FileCode2 className="size-3" />,
  diff: <FileDiff className="size-3" />,
  settings: <Settings className="size-3" />,
  worker: <SquareTerminal className="size-3" />,
  side: <PanelRight className="size-3" />,
  browser: <Globe className="size-3" />,
};

function Divider({ dir, value, max, onDrag }: { dir: "row" | "col"; value: number; max: number; onDrag: (delta: number, total: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [extent, setExtent] = useState(0);
  useEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent) return;
    const observer = new ResizeObserver(() => setExtent(dir === "row" ? parent.clientWidth : parent.clientHeight));
    observer.observe(parent);
    return () => observer.disconnect();
  }, [dir]);
  const lower = Math.min(Math.max(0.1, paneMin(dir) / Math.max(extent, 1)), max / 2);
  const upper = max - lower;
  const drag = useResizeDrag(dir === "row" ? "x" : "y", onDrag);
  return <div ref={ref} role="separator" tabIndex={0} aria-label="Resize adjacent panes"
    aria-orientation={dir === "row" ? "vertical" : "horizontal"}
    aria-valuemin={Math.round(lower * 100)} aria-valuemax={Math.round(upper * 100)} aria-valuenow={Math.round(value * 100)}
    className="pane-divider shrink-0" onPointerDown={drag}
    onKeyDown={(e) => {
      const total = dir === "row" ? ref.current?.parentElement?.clientWidth : ref.current?.parentElement?.clientHeight;
      if (!total) return;
      const negative = dir === "row" ? "ArrowLeft" : "ArrowUp", positive = dir === "row" ? "ArrowRight" : "ArrowDown";
      if (![negative, positive, "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const delta = e.key === "Home" ? (lower - value) * total : e.key === "End" ? (upper - value) * total : resizeStep(e.shiftKey) * (e.key === negative ? -1 : 1);
      onDrag(delta, total);
    }} />;
}

const TOOL = "interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground";

/** Smallest usable pane, in multiples of --space-64: wide enough for the tab bar and prompt, tall enough for a few lines. */
const MIN_PANE = { row: 4, col: 2 } as const;
const space64 = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-64")) || 64;
export const paneMin = (dir: "row" | "col") => MIN_PANE[dir] * space64();
/** False when splitting the pane would leave either half below paneMin. A pane not on screen can always split. */
export function canSplit(paneId: string, dir: "row" | "col") {
  const el = document.querySelector<HTMLElement>(`[data-pane="${CSS.escape(paneId)}"]`);
  if (!el || !el.offsetParent) return true;
  const size = dir === "row" ? el.clientWidth : el.clientHeight;
  return size / 2 >= paneMin(dir);
}

function PaneView({ pane, h }: { pane: Pane; h: PaneHandlers }) {
  const openedFiles = useRef(new Set<string>());
  const activeFile = pane.surfaces.find((s) => s.id === pane.active && (s.kind === "file" || s.kind === "diff"));
  if (activeFile) openedFiles.current.add(activeFile.id);
  const focused = h.focused === pane.id;
  const attention = pane.surfaces.some((s) => h.info(s).attention);
  const [zone, setZone] = useState<DropZone | null>(null);
  const dragging = useDragging();
  useEffect(() => { if (!dragging) { setZone(null); setTabDrop(null); } }, [dragging]);
  const [tabDrop, setTabDrop] = useState<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  // The work area is a sidebar: Files, Search, Changes and History show one at a time under a title, and the side
  // strip switches them. Anything else in it, such as a browser page, keeps its tab.
  const sidebar = pane.id === h.area;
  const view = sidebar ? pane.surfaces.find((s) => s.id === pane.active && s.kind === "side") : undefined;
  useEffect(() => {
    // Scrolls the strip only: scrollIntoView can also move the panes around it.
    const el = strip.current, tab = el?.querySelector('[aria-selected="true"]')?.closest<HTMLElement>("[data-tab]");
    if (!el || !tab) return;
    const view = el.getBoundingClientRect(), at = tab.getBoundingClientRect();
    if (at.left < view.left) el.scrollLeft -= view.left - at.left;
    else if (at.right > view.right) el.scrollLeft += at.right - view.right;
  }, [pane.active, pane.surfaces.length]);
  return (
    <section
      onMouseDownCapture={() => !focused && h.onFocus(pane.id)}
      className={cn("pane surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl", focused && "is-focused", attention && "needs-attention")}
      aria-label="Pane" data-pane={pane.id}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b line px-1" role="tablist"
        // The empty part of the bar drags the whole pane.
        draggable onDragStart={(e) => startDrag(e, { pane: pane.id, surfaces: pane.surfaces })}
        onDragOver={(e) => { if (!isTab(e)) return; e.preventDefault(); setZone(null); setTabDrop((v) => v ?? pane.surfaces.length); }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node)) setTabDrop(null); }}
        onDrop={(e) => {
          if (!isTab(e)) return;
          e.preventDefault();
          const item = dragged()!;
          let index = tabDrop ?? pane.surfaces.length;
          const old = pane.surfaces.findIndex((x) => x.id === item.surfaces[0].id);
          if (item.pane === pane.id && old >= 0 && old < index) index -= 1;
          setTabDrop(null);
          h.onDropItem(item, pane.id, "center", index);
        }}>
        {view && <h2 id={`tab-${view.id}`} onContextMenu={(e) => openMenu(e, h.menu(pane, view))} className="min-w-0 shrink-0 truncate px-2 text-small font-medium">{h.info(view).title}</h2>}
        <div ref={strip} className="tab-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          onWheel={(e) => { if (!e.ctrlKey && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY; }}>
          {pane.surfaces.filter((s) => !sidebar || s.kind !== "side").map((s) => {
            const info = h.info(s);
            const active = s.id === pane.active;
            return (
              <div key={s.id} data-tab={s.id} draggable title={info.title}
                onDragStart={(e) => startDrag(e, { pane: pane.id, surfaces: [s] })}
                onDragEnd={() => { setTabDrop(null); setZone(null); }}
                // Middle click closes the tab, like browsers and editors.
                onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                onContextMenu={(e) => openMenu(e, h.menu(pane, s))}
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); h.onClose(pane.id, s.id); } }}
                onDragOver={(e) => {
                  if (!isTab(e)) return;
                  e.preventDefault(); e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  setTabDrop(pane.surfaces.indexOf(s) + (e.clientX > r.left + r.width / 2 ? 1 : 0));
                }}
                className={cn("tab-fit group relative flex h-7 items-center gap-1 rounded-md pl-2 pr-1 text-tiny",
                  active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
                {tabDrop === pane.surfaces.indexOf(s) && <span className="tab-drop left" aria-hidden />}
                {tabDrop === pane.surfaces.length && pane.surfaces.indexOf(s) === pane.surfaces.length - 1 && <span className="tab-drop right" aria-hidden />}
                <button role="tab" id={`tab-${s.id}`} aria-selected={active} aria-controls={`panel-${s.id}`} tabIndex={active ? 0 : -1}
                  onKeyDown={(e) => {
                    const index = pane.surfaces.indexOf(s), count = pane.surfaces.length;
                    const next = e.key === "Home" ? 0 : e.key === "End" ? count - 1 : e.key === "ArrowRight" ? (index + 1) % count : e.key === "ArrowLeft" ? (index - 1 + count) % count : -1;
                    if (next < 0) return;
                    e.preventDefault();
                    h.onSelect(pane.id, pane.surfaces[next].id);
                    document.getElementById(`tab-${pane.surfaces[next].id}`)?.focus();
                  }} onClick={() => h.onSelect(pane.id, s.id)} className="interactive flex min-w-0 flex-1 items-center gap-1.5">
                  <span className={cn("flex shrink-0", info.attention && "text-review", info.running && "dot-pulse")}>{info.icon ?? SURFACE_ICON[s.kind]}</span>
                  <span className="truncate">{info.title}</span>
                </button>
                {!!info.badge && <span className="shrink-0 rounded-sm bg-primary px-1 text-tiny text-primary-foreground">{info.badge > 99 ? "99+" : info.badge}</span>}
                {info.dirty && <span role="img" aria-label="Unsaved changes" title="Unsaved changes" className="size-2 shrink-0 rounded-full bg-foreground" />}
                <button aria-label={`${s.pinned ? "Unpin" : "Close"} ${info.title}`} title={s.pinned ? "Unpin" : undefined}
                  onClick={() => (s.pinned ? h.onPin(pane.id, s.id) : h.onClose(pane.id, s.id))}
                  className="interactive shrink-0 rounded-sm p-0.5 hover:bg-muted">
                  {s.pinned ? <Pin className="size-3" /> : <X className="size-3" />}
                </button>
              </div>
            );
          })}
        </div>
        {h.tools(pane)}
        {pane.id === h.area ? <>
          <button title="Open a view" aria-label="Open a view" onClick={(e) => openMenu(e, h.areaMenu())} className={TOOL}><MoreHorizontal className="size-3.5" /></button>
          <button title={h.zoomed === pane.id ? "Restore size" : "Maximize"} aria-label={h.zoomed === pane.id ? "Restore work area size" : "Maximize work area"} onClick={() => h.onZoom(pane.id)} className={TOOL}>
            {h.zoomed === pane.id ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}</button>
          <button title="Close work area (Ctrl+Alt+B)" aria-label="Close work area" onClick={h.onAreaClose} className={TOOL}><X className="size-3.5" /></button>
        </> : <>
        <button title="New task tab" aria-label="New task tab" onClick={() => h.onNewTab(pane.id, "start")} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><Plus className="size-3.5" /></button>
        <button title="Terminal panel (Ctrl+`)" aria-label="Open terminal panel" onContextMenu={(e) => openMenu(e, h.terminalMenu(pane))} onClick={() => h.onNewTab(pane.id, "terminal")} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><SquareTerminal className="size-3.5" /></button>
        <button title="Split right (Ctrl+D)" aria-label="Split right" onClick={() => h.onSplit(pane.id, "row")} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><Columns2 className="size-3.5" /></button>
        <button title="Split down (Ctrl+Shift+D)" aria-label="Split down" onClick={() => h.onSplit(pane.id, "col")} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><Rows2 className="size-3.5" /></button>
        </>}
      </div>
      {/* Body: drop a tab on an edge to split, in the middle to join this pane. */}
      <div className="relative flex min-h-0 flex-1 flex-col"
        onDragOver={(e) => {
          // The file tree and the message box take files themselves.
          if (e.defaultPrevented) { setZone(null); return; }
          if (!isTab(e)) return;
          e.preventDefault(); setTabDrop(null); setZone(zoneAt(e));
        }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node)) setZone(null); }}
        onDrop={(e) => {
          if (e.defaultPrevented || !isTab(e)) return;
          e.preventDefault();
          const item = dragged()!;
          const z = zoneAt(e);
          setZone(null);
          h.onDropItem(item, pane.id, z);
        }}>
      {/* Covers editors and terminals during a drag, which would take the drop themselves. */}
      {dragging && !takesDrops(pane.surfaces.find((s) => s.id === pane.active)?.kind) && <div className="absolute inset-0 z-[4]" aria-hidden />}
      {zone && <div className={cn("drop-zone", zone)} aria-hidden />}
      {/* Every tab stays mounted, so terminals and streams keep their state; only the active one shows. */}
      {pane.surfaces.map((s) => (
        <div key={s.id} role="tabpanel" id={`panel-${s.id}`} aria-labelledby={`tab-${s.id}`} tabIndex={0} className={cn("min-h-0 flex-1 flex-col", s.id === pane.active ? "flex" : "hidden")}>
          {(s.kind !== "file" && s.kind !== "diff" || openedFiles.current.has(s.id)) && h.render(s, pane, s.id === pane.active)}
        </div>
      ))}
      </div>
    </section>
  );
}

const shows = (node: Node, h: PaneHandlers): boolean => (node.type === "pane" ? !h.hidden(node.id) : node.children.some((c) => shows(c, h)));

export function PaneTree({ node, h }: { node: Node; h: PaneHandlers }) {
  if (node.type === "pane") return <PaneView pane={node} h={h} />;
  const shown = node.children.map((c) => shows(c, h));
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 pane-split", node.dir === "row" ? "flex-row" : "flex-col")}>
      {node.children.flatMap((child, i) => {
        const cell = (
          <div key={child.id} className={cn("min-h-0 min-w-0", shown[i] ? "flex" : "hidden")} style={{ flex: `${node.sizes[i] / (node.sizes.reduce((sum, x, k) => sum + (shown[k] ? x : 0), 0) || 1)} 1 0` }}>
            <PaneTree node={child} h={h} />
          </div>
        );
        // The divider resizes the two visible neighbours.
        const j = shown.indexOf(true, i + 1);
        if (!shown[i] || j < 0) return [cell];
        return [cell, <Divider key={`d${child.id}`} dir={node.dir} value={node.sizes[i] / node.sizes.reduce((sum, x, k) => sum + (shown[k] ? x : 0), 0)} max={(node.sizes[i] + node.sizes[j]) / node.sizes.reduce((sum, x, k) => sum + (shown[k] ? x : 0), 0)} onDrag={(delta, total) => {
          const visible = node.sizes.reduce((sum, x, k) => sum + (shown[k] ? x : 0), 0);
          // Neither pane gets smaller than a usable size (paneMin), and never under a tenth of the split.
          const both = node.sizes[i] + node.sizes[j], min = Math.min(Math.max(0.1 * visible, (paneMin(node.dir) / Math.max(total, 1)) * visible), both / 2);
          const a = Math.min(both - min, Math.max(min, node.sizes[i] + (delta / Math.max(total, 1)) * visible));
          const sizes = [...node.sizes];
          sizes[i] = a;
          sizes[j] = both - a;
          h.onResize(node.id, sizes);
        }} />];
      })}
    </div>
  );
}
