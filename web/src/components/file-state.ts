// Small shared state for open files: unsaved edits, and where a viewer should jump when a file opens.
import { useSyncExternalStore } from "react";

export const fullPath = (path: string, folder: string) =>
  (/^[a-zA-Z]:|^[\\/]/.test(path) ? path : `${folder}\\${path}`).replace(/\//g, "\\");
const key = (path: string) => path.replace(/\//g, "\\").toLowerCase();

const dirty = new Map<object, string>();
const watchers = new Set<() => void>();
let version = 0;
/** Re-renders the caller when a file gets or loses unsaved edits. */
export const useDirtyFiles = () => useSyncExternalStore((fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; }, () => version);
export function setDirty(editor: object, path: string | null) {
  if (path) dirty.set(editor, key(path)); else if (!dirty.delete(editor)) return;
  version++;
  watchers.forEach((fn) => fn());
}
export const isDirty = (path: string) => [...dirty.values()].includes(key(path));

export interface Jump { line?: number; column?: number; preview?: boolean; /** Puts the cursor in the file, where it was. */ focus?: boolean }
const waiting = new Map<string, Jump>();
const viewers = new Map<string, Set<(jump: Jump) => void>>();

/** Sends an open viewer to a line or to preview; a viewer that is still loading gets it when ready. */
export function jumpTo(path: string, jump: Jump) {
  const open = viewers.get(key(path));
  if (open?.size) open.forEach((fn) => fn(jump));
  else waiting.set(key(path), jump);
}
export function onJump(path: string, fn: (jump: Jump) => void) {
  const k = key(path);
  const set = viewers.get(k) ?? new Set();
  viewers.set(k, set.add(fn));
  const jump = waiting.get(k);
  if (jump) { waiting.delete(k); fn(jump); }
  return () => { set.delete(fn); };
}

// Places the cursor has been, for Go back and Go forward.
export interface Place { path: string; folder: string; line: number; column: number }
const places: Place[] = [];
let here = -1;
/** Remembers where the cursor is. Small moves update the last place, so going back skips to another spot. */
export function trackPlace(place: Place) {
  const now = places[here];
  if (now && key(now.path) === key(place.path) && Math.abs(now.line - place.line) < 10) { places[here] = place; return; }
  places.splice(here + 1, places.length, place);
  if (places.length > 100) places.shift();
  here = places.length - 1;
}
export const movePlace = (by: 1 | -1) => { const next = places[here + by]; if (next) here += by; return next; };
