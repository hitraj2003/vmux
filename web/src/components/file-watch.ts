// Changes on disk, from the native folder watcher. The app and each file window say which folders they
// have open; every tree, open file, git status and language service listens here.
import { onFilesChanged, watchFolders, type FilesChanged } from "../api";

const listeners = new Set<(change: FilesChanged) => void>();
let roots: string[] = [];
let listening = false;
const key = (path: string) => path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

export const isInside = (path: string, folder: string) => key(path) === key(folder) || key(path).startsWith(`${key(folder)}\\`);
export const isWatched = (path: string) => roots.some((root) => isInside(path, root));

/** Folders of this window, all of them. */
export function watchRoots(next: string[]) {
  const wanted = [...new Set(next)].sort();
  if (wanted.join("\n") === roots.join("\n")) return;
  const before = roots;
  roots = wanted;
  // Without a watcher everything still refreshes, on the slower timers.
  watchFolders(wanted).catch(() => { if (roots === wanted) roots = before.filter((root) => wanted.includes(root)); });
}

export function onDiskChange(fn: (change: FilesChanged) => void) {
  if (!listening) { listening = true; onFilesChanged((change) => listeners.forEach((listener) => listener(change))); }
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const changeTouches = (change: FilesChanged, path: string) =>
  change.many ? isInside(path, change.root) : change.paths.some((changed) => isInside(path, changed));
