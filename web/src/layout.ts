// Workspaces hold folders and a tree of panes.
// A pane holds tabs ("surfaces"): a task chat, a terminal, a file, a diff, or the start page.

import type { RevisionDiff } from "./api";

export type Surface = { pinned?: boolean; folder?: string } & (
  | { id: string; kind: "start" }
  | { id: string; kind: "task"; taskId: string }
  | { id: string; kind: "terminal"; startup?: string; title?: string; session?: string; shell?: string }
  | { id: string; kind: "settings"; page?: string }
  | { id: string; kind: "file"; path: string; viewer?: "text" | "edit" | "image"; tree?: boolean;
      /** Opened by double-click in the tree: the next file gets its own tab instead of replacing this one. */
      keep?: boolean }
  | { id: string; kind: "diff"; path: string; staged: boolean;
      /** Set for a file of a commit, opened from the history. */
      revision?: RevisionDiff }
  | { id: string; kind: "worker"; workerId: string }
  // Work area views. A file with tree set shows the file tree beside it.
  | { id: string; kind: "side"; tab: SideTab }
  | { id: string; kind: "browser"; url?: string; title?: string;
      /** Task whose agent opened the tab; it has a profile without the user's logins. */
      agent?: string });
export type SideTab = "changes" | "files" | "history" | "search";

export interface Pane { type: "pane"; id: string; surfaces: Surface[]; active: string }
export interface Split { type: "split"; id: string; dir: "row" | "col"; children: Node[]; sizes: number[] }
export type Node = Pane | Split;

/** name: given by the user, otherwise the folder name. saved: kept in the sidebar after closing. */
export interface WorkspaceState { id: string; folders: string[]; name?: string; lastFolder?: string; saved?: boolean; root: Node; focused: string; zoomed?: string;
  closed?: { surface: Surface; pane: string; index: number; area: boolean }[];
  /** The work area: a pane in the tree that can be closed (hidden, its tabs stay alive) and opened again. */
  area?: { pane: string; open: boolean } | null;
  /** Width share the work area last had, for when it is closed for good and opened again. */
  areaShare?: number;
  /** The same for the list views (Files, Changes, Search, History), which need less room than a page or a task. */
  listShare?: number;
  /** Which of the two widths the work area has now. */
  areaKind?: "list" | "wide" }
export interface Layouts { workspaces: WorkspaceState[]; active: string | null }

const pathKey = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
export const hasFolder = (w: WorkspaceState, folder: string) => w.folders.some((f) => pathKey(f) === pathKey(folder));
export const workspaceFolder = (w: WorkspaceState) => w.lastFolder && hasFolder(w, w.lastFolder) ? w.lastFolder : w.folders[0] ?? "";
/** Absolute paths use their containing root, including when roots are nested. Legacy relative paths belong to the first root. */
export const fileFolder = (w: Pick<WorkspaceState, "folders">, path: string) => [...w.folders]
  .filter((f) => pathKey(path) === pathKey(f) || pathKey(path).startsWith(pathKey(f) + "/"))
  .sort((a, b) => b.length - a.length)[0] ?? w.folders[0] ?? "";
export const surfaceFolder = (w: WorkspaceState, s: Surface) => s.folder ?? (s.kind === "file" || s.kind === "diff" ? fileFolder(w, s.path) : w.folders[0] ?? "");

export const addFolder = (w: WorkspaceState, folder: string): WorkspaceState => hasFolder(w, folder) ? w : { ...w, folders: [...w.folders, folder] };
/** Removing a root never closes work or touches files. Existing tabs keep their original root. */
export function removeFolder(w: WorkspaceState, folder: string): WorkspaceState {
  if (w.folders.length < 2 || !hasFolder(w, folder)) return w;
  const root = panes(w.root).reduce((tree, pane) => updatePane(tree, pane.id, (p) => ({ ...p, surfaces: p.surfaces.map((s) =>
    s.folder || (s.kind !== "file" && s.kind !== "diff" && s.kind !== "terminal" && s.kind !== "browser") ? s : { ...s, folder: surfaceFolder(w, s) }) })), w.root);
  const folders = w.folders.filter((f) => pathKey(f) !== pathKey(folder));
  return { ...w, root, folders, lastFolder: pathKey(w.lastFolder ?? "") === pathKey(folder) ? folders[0] : w.lastFolder };
}

let counter = 0;
export const lid = (prefix: string) => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

export const newSurface = {
  start: (): Surface => ({ id: lid("s"), kind: "start" }),
  task: (taskId: string): Surface => ({ id: lid("s"), kind: "task", taskId }),
  terminal: (startup?: string, title?: string, session?: string, shell?: string, folder?: string): Surface => ({ id: lid("s"), kind: "terminal", ...(folder ? { folder } : {}), ...(startup ? { startup } : {}), ...(title ? { title } : {}), ...(session ? { session } : {}), ...(shell ? { shell } : {}) }),
  settings: (page?: string): Surface => ({ id: lid("s"), kind: "settings", ...(page ? { page } : {}) }),
  file: (path: string): Surface => ({ id: lid("s"), kind: "file", path }),
  worker: (workerId: string): Surface => ({ id: lid("s"), kind: "worker", workerId }),
  side: (tab: SideTab): Surface => ({ id: lid("s"), kind: "side", tab }),
  browser: (): Surface => ({ id: lid("s"), kind: "browser" }),
  diff: (path: string, staged: boolean): Surface => ({ id: lid("s"), kind: "diff", path, staged }),
};

export function newPane(surface: Surface): Pane {
  return { type: "pane", id: lid("p"), surfaces: [surface], active: surface.id };
}

export function newWorkspace(folder: string, left = false): WorkspaceState {
  const pane = newPane(newSurface.start());
  return openArea({ id: lid("w"), folders: [folder], name: folder.split(/[\\/]/).filter(Boolean).pop() ?? folder, root: pane, focused: pane.id }, newSurface.side("files"), left, false);
}

const SAVED = "wmux.savedWorkspaces";
/** Keep the original bytes before upgrading either store. If backup fails, never overwrite the originals. */
function backupStorage() {
  for (const key of ["wmux.layouts", SAVED]) {
    const raw = localStorage.getItem(key);
    if (raw !== null && localStorage.getItem(`${key}.bak-v1`) === null) localStorage.setItem(`${key}.bak-v1`, raw);
  }
}
export function loadSaved(): WorkspaceState[] {
  backupStorage();
  let list: WorkspaceState[];
  try {
    list = ((JSON.parse(localStorage.getItem(SAVED) ?? "[]") as WorkspaceState[]) ?? []).map(upgrade);
  } catch { return []; }
  try { storeSaved(list); } catch { /* Keep the loaded workspaces if storage is full. */ }
  return list;
}
export const storeSaved = (list: WorkspaceState[]) => localStorage.setItem(SAVED, JSON.stringify(list));

/** Puts a pane at the far left or right of everything. */
function addAtSide(root: Node, pane: Pane, left: boolean, share = 0.45): Node {
  if (root.type === "split" && root.dir === "row") {
    const sizes = root.sizes.map((x) => x * (1 - share));
    return { ...root, children: left ? [pane, ...root.children] : [...root.children, pane], sizes: left ? [share, ...sizes] : [...sizes, share] };
  }
  return { type: "split", id: lid("x"), dir: "row", children: left ? [pane, root] : [root, pane], sizes: left ? [share, 1 - share] : [1 - share, share] };
}

/** Width share of the work area, when it sits in the outermost row. */
function shareOf(root: Node, paneId: string): number | undefined {
  if (root.type !== "split" || root.dir !== "row") return undefined;
  const i = root.children.findIndex((c) => c.type === "pane" && c.id === paneId);
  return i < 0 ? undefined : root.sizes[i] / root.sizes.reduce((a, b) => a + b, 0);
}

/** A sidebar's width until it is dragged to another. */
const listWidth = () => Math.min(0.45, 320 / (typeof window === "undefined" ? 1440 : window.innerWidth || 1440));
const kindOf = (pane: Pane): "list" | "wide" => (pane.surfaces.find((s) => s.id === pane.active)?.kind === "side" ? "list" : "wide");
/** Gives a pane of the outermost row a width share; the other panes keep their proportions. */
function setShare(root: Node, paneId: string, share: number): Node {
  const now = shareOf(root, paneId);
  if (now === undefined || root.type !== "split" || now >= 1) return root;
  const total = root.sizes.reduce((a, b) => a + b, 0);
  return { ...root, sizes: root.sizes.map((x, i) => (root.children[i].id === paneId ? share : (x / total) * (1 - share) / (1 - now))) };
}

/** Shows a view in the work area, making the area when it has none. */
export function openArea(ws: WorkspaceState, surface: Surface, left: boolean, focus = true): WorkspaceState {
  const known = ws.area && findPane(ws.root, ws.area.pane);
  if (known) return { ...ws, area: { pane: known.id, open: true }, focused: known.id, root: addSurface(ws.root, known.id, surface) };
  const pane = newPane(surface);
  return { ...ws, root: addAtSide(ws.root, pane, left, kindOf(pane) === "list" ? ws.listShare ?? listWidth() : ws.areaShare), areaKind: kindOf(pane), area: { pane: pane.id, open: true }, focused: focus ? pane.id : ws.focused };
}

/** Moves the work area to the left or right edge. */
export function placeArea(ws: WorkspaceState, left: boolean): WorkspaceState {
  const pane = ws.area && findPane(ws.root, ws.area.pane);
  const rest = pane && removePane(ws.root, pane.id, true);
  return pane && rest ? { ...ws, root: addAtSide(rest, pane, left, shareOf(ws.root, pane.id) ?? ws.areaShare) } : ws;
}

/** Keeps the work area valid: gone when its last tab closed, and never the only pane. */
export function fixArea(ws: WorkspaceState): WorkspaceState {
  if (!ws.area) return ws;
  const list = panes(ws.root), id = ws.area.pane;
  if (!list.some((p) => p.id === id)) return { ...ws, area: null };
  const share = shareOf(ws.root, id), kind = kindOf(list.find((p) => p.id === id)!);
  let next = ws;
  if (kind !== ws.areaKind) {
    // Another kind of view: the area takes the width that kind had. A layout from before there were two keeps a width that was dragged.
    const old = ws.areaKind ? undefined : ws.areaShare ?? share;
    const dragged = old && Math.abs(old - 0.45) > 0.01 ? old : undefined;
    const width = kind === "list" ? ws.listShare ?? dragged ?? listWidth() : ws.areaShare ?? dragged ?? 0.45;
    next = { ...ws, areaKind: kind, [kind === "list" ? "listShare" : "areaShare"]: width, root: setShare(ws.root, id, width) };
  } else if (share !== undefined && share !== (kind === "list" ? ws.listShare : ws.areaShare)) next = { ...ws, [kind === "list" ? "listShare" : "areaShare"]: share };
  if (list.length === 1) next = { ...next, root: addAtSide(ws.root, newPane(newSurface.start()), true, 1 - ((kind === "list" ? next.listShare : next.areaShare) ?? 0.45)), zoomed: undefined };
  if (!next.area!.open && next.focused === id) next = { ...next, focused: panes(next.root).find((p) => p.id !== id)!.id };
  return !next.area!.open && next.zoomed === id ? { ...next, zoomed: undefined } : next;
}

/** Layouts saved before the work area existed: they get one, and old side panel tabs become its views. */
function upgrade(ws: WorkspaceState & { folder?: string }): WorkspaceState {
  const { folder, ...rest } = ws;
  const folders = ws.folders?.length ? ws.folders : folder ? [folder] : [];
  const root = mapNode(ws.root, (n) => n.type !== "pane" ? n : { ...n, surfaces: n.surfaces.map((s) => (s.kind === "side" && !s.tab ? { ...s, tab: "files" as const } : s)) });
  const next = { ...rest, folders, name: ws.name || folders[0]?.split(/[\\/]/).filter(Boolean).pop(), root };
  return fixArea("area" in ws ? next : openArea(next, newSurface.side("files"), false, false));
}

export function panes(node: Node): Pane[] {
  return node.type === "pane" ? [node] : node.children.flatMap(panes);
}

export function findPane(node: Node, id: string): Pane | undefined {
  return panes(node).find((p) => p.id === id);
}

/** Pane showing a matching surface, for focusing instead of opening a duplicate tab. */
export function findSurface(node: Node, match: (s: Surface) => boolean): { pane: Pane; surface: Surface } | undefined {
  for (const pane of panes(node)) {
    const surface = pane.surfaces.find(match);
    if (surface) return { pane, surface };
  }
  return undefined;
}

function mapNode(node: Node, fn: (n: Node) => Node): Node {
  const mapped = fn(node);
  if (mapped.type === "split") return { ...mapped, children: mapped.children.map((c) => mapNode(c, fn)) };
  return mapped;
}

export function updatePane(root: Node, paneId: string, change: (p: Pane) => Pane): Node {
  return mapNode(root, (n) => (n.type === "pane" && n.id === paneId ? change(n) : n));
}

/** Puts `added` beside the pane, splitting in `dir`. Same-direction parents grow instead of nesting. */
export function splitPane(root: Node, paneId: string, dir: "row" | "col", added: Pane, before = false): Node {
  const place = (node: Node): Node => {
    if (node.type === "pane") {
      if (node.id !== paneId) return node;
      return { type: "split", id: lid("x"), dir, children: before ? [added, node] : [node, added], sizes: [0.5, 0.5] };
    }
    const index = node.children.findIndex((c) => c.type === "pane" && c.id === paneId);
    if (index >= 0 && node.dir === dir) {
      const at = before ? index : index + 1;
      const children = [...node.children.slice(0, at), added, ...node.children.slice(at)];
      const share = node.sizes[index] / 2;
      const sizes = [...node.sizes.slice(0, index), share, share, ...node.sizes.slice(index + 1)];
      return { ...node, children, sizes };
    }
    return { ...node, children: node.children.map(place) };
  };
  return place(root);
}

/** Removes a pane; a split left with one child collapses into it. Its neighbor takes the space, so the other panes
 *  stay where they are. The work area took its space from every pane and gives it back the same way (shared). */
export function removePane(root: Node, paneId: string, shared = false): Node | null {
  if (root.type === "pane") return root.id === paneId ? null : root;
  const kept: Node[] = [];
  const sizes: number[] = [];
  let free = 0, at = 0;
  root.children.forEach((child, i) => {
    const next = removePane(child, paneId, shared);
    if (next) { kept.push(next); sizes.push(root.sizes[i]); }
    else { free = root.sizes[i]; at = Math.max(0, i - 1); }
  });
  if (!kept.length) return null;
  if (kept.length === 1) return kept[0];
  if (!shared) sizes[at] += free;
  const total = sizes.reduce((a, b) => a + b, 0);
  return { ...root, children: kept, sizes: sizes.map((s) => s / total) };
}

export function setSizes(root: Node, splitId: string, sizes: number[]): Node {
  return mapNode(root, (n) => (n.type === "split" && n.id === splitId ? { ...n, sizes } : n));
}

/** Adds a surface as the active tab of a pane. */
export function addSurface(root: Node, paneId: string, surface: Surface): Node {
  return updatePane(root, paneId, (p) => ({ ...p, surfaces: [...p.surfaces, surface], active: surface.id }));
}

/** Replaces one surface in place (start page becomes the task it started). */
export function replaceSurface(root: Node, surfaceId: string, surface: Surface): Node {
  return mapNode(root, (n) => {
    if (n.type !== "pane" || !n.surfaces.some((s) => s.id === surfaceId)) return n;
    return { ...n, surfaces: n.surfaces.map((s) => (s.id === surfaceId ? surface : s)), active: n.active === surfaceId ? surface.id : n.active };
  });
}

/** Closes a tab; an empty pane closes too, unless it is the last pane (then it shows the start page). */
export function closeSurface(ws: WorkspaceState, paneId: string, surfaceId: string): WorkspaceState {
  const pane = findPane(ws.root, paneId);
  const index = pane?.surfaces.findIndex((s) => s.id === surfaceId) ?? -1;
  if (!pane || index < 0) return ws;
  const surface = pane.surfaces[index];
  const scoped = surface.kind === "file" || surface.kind === "diff" || surface.kind === "terminal" || surface.kind === "browser";
  ws = { ...ws, closed: [...(ws.closed ?? []).slice(-29), { surface: scoped ? { ...surface, folder: surfaceFolder(ws, surface) } : surface, pane: paneId, index, area: ws.area?.pane === paneId }] };
  const rest = pane.surfaces.filter((s) => s.id !== surfaceId);
  if (rest.length) {
    const index = pane.surfaces.findIndex((s) => s.id === surfaceId);
    const active = pane.active === surfaceId ? rest[Math.max(0, index - 1)].id : pane.active;
    return { ...ws, root: updatePane(ws.root, paneId, () => ({ ...pane, surfaces: rest, active })) };
  }
  const root = removePane(ws.root, paneId, ws.area?.pane === paneId);
  if (!root) {
    const fresh = newPane(newSurface.start());
    return { ...ws, root: fresh, focused: fresh.id, zoomed: undefined };
  }
  const focused = ws.focused === paneId ? panes(root)[0].id : ws.focused;
  return { ...ws, root, focused, zoomed: ws.zoomed === paneId ? undefined : ws.zoomed };
}

/** Reopened terminals start a new process; an old session must never be reattached. */
export function reopenSurface(ws: WorkspaceState): WorkspaceState {
  const entry = ws.closed?.at(-1);
  if (!entry) return ws;
  const surface = { ...entry.surface };
  if (surface.kind === "terminal") { surface.id = lid("s"); delete surface.session; delete surface.startup; }
  const existing = findSurface(ws.root, (s) => s.id === surface.id);
  const next = { ...ws, closed: ws.closed!.slice(0, -1), zoomed: undefined };
  if (existing) return { ...next, focused: existing.pane.id, root: updatePane(ws.root, existing.pane.id, (p) => ({ ...p, active: surface.id })) };
  const target = findPane(ws.root, entry.pane);
  if (!target && entry.area) return openArea(next, surface, false);
  const pane = target ?? findPane(ws.root, ws.focused) ?? panes(ws.root)[0];
  return { ...next, focused: pane.id, ...(ws.area?.pane === pane.id ? { area: { ...ws.area, open: true } } : {}), root: updatePane(ws.root, pane.id, (p) => {
    const surfaces = [...p.surfaces];
    surfaces.splice(Math.min(entry.index, surfaces.length), 0, surface);
    return { ...p, surfaces, active: surface.id };
  }) };
}

/** Pins or unpins a tab. Pinned tabs sit first in their pane. */
export function togglePin(root: Node, paneId: string, surfaceId: string): Node {
  return updatePane(root, paneId, (p) => {
    const list = p.surfaces.map((s) => (s.id === surfaceId ? { ...s, pinned: !s.pinned } : s));
    return { ...p, surfaces: [...list.filter((s) => s.pinned), ...list.filter((s) => !s.pinned)] };
  });
}

/** Next or previous pane in reading order, for keyboard focus. */
export function neighborPane(root: Node, paneId: string, step: 1 | -1): string {
  const list = panes(root);
  const index = list.findIndex((p) => p.id === paneId);
  return list[(index + step + list.length) % list.length]?.id ?? paneId;
}

const KEY = "wmux.layouts";
export function loadLayouts(): Layouts {
  backupStorage();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Layouts | null;
    if (saved?.workspaces) {
      const next = { ...saved, workspaces: saved.workspaces.map(upgrade) };
      try { saveLayouts(next); } catch { /* Keep the loaded workspaces if storage is full. */ }
      return next;
    }
  } catch { /* start fresh */ }
  return { workspaces: [], active: null };
}
export function saveLayouts(layouts: Layouts) {
  localStorage.setItem(KEY, JSON.stringify(layouts));
}

export type DropZone = "center" | "left" | "right" | "top" | "bottom";

/** Moves a tab by drag and drop: into a pane (center, optionally at an index) or to a pane edge as a new split. */
export function moveSurface(ws: WorkspaceState, fromPane: string, surfaceId: string, toPane: string, zone: DropZone, index?: number): WorkspaceState {
  const source = findPane(ws.root, fromPane);
  const surface = source?.surfaces.find((s) => s.id === surfaceId);
  if (!source || !surface) return ws;
  if (fromPane === toPane && (zone === "center" ? index === undefined : source.surfaces.length === 1)) return ws;
  let root = updatePane(ws.root, fromPane, (p) => {
    const rest = p.surfaces.filter((s) => s.id !== surfaceId);
    return { ...p, surfaces: rest, active: p.active === surfaceId ? rest[rest.length - 1]?.id ?? "" : p.active };
  });
  let focused = toPane;
  if (zone === "center") {
    root = updatePane(root, toPane, (p) => {
      const list = [...p.surfaces];
      list.splice(index ?? list.length, 0, surface);
      return { ...p, surfaces: list, active: surface.id };
    });
  } else {
    const pane = newPane(surface);
    root = splitPane(root, toPane, zone === "left" || zone === "right" ? "row" : "col", pane, zone === "left" || zone === "top");
    focused = pane.id;
  }
  if (!findPane(root, fromPane)?.surfaces.length) root = removePane(root, fromPane) ?? root;
  return { ...ws, root, focused, zoomed: undefined };
}

/** Puts dropped tabs in a pane or at its edge: the first one decides the place, the rest join it. */
export function dropSurfaces(ws: WorkspaceState, surfaces: Surface[], fromPane: string | undefined, toPane: string, zone: DropZone, index?: number): WorkspaceState {
  const source = fromPane ? findPane(ws.root, fromPane) : undefined;
  if (fromPane === toPane && surfaces.length > 1 && surfaces.length === source?.surfaces.length) return ws;
  return surfaces.reduce((x, s, i) => {
    const first = i ? findSurface(x.root, (y) => y.id === surfaces[0].id)?.pane.id : undefined;
    const target = first ?? toPane, place: DropZone = i ? "center" : zone, at = i || index === undefined ? undefined : index;
    if (fromPane) return moveSurface(x, fromPane, s.id, target, place, at);
    if (place !== "center") {
      const pane = newPane(s);
      return { ...x, root: splitPane(x.root, target, place === "left" || place === "right" ? "row" : "col", pane, place === "left" || place === "top"), focused: pane.id, zoomed: undefined };
    }
    const root = updatePane(x.root, target, (p) => {
      const list = [...p.surfaces];
      list.splice(at ?? list.length, 0, s);
      return { ...p, surfaces: list, active: s.id };
    });
    return { ...x, root, focused: target };
  }, ws);
}
