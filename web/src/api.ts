// Typed wrappers for the shell's folder, git and terminal commands.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { inTauri } from "./engine";

export interface Entry { name: string; path: string; dir: boolean }
export interface Change { path: string; code: string; added: number; removed: number; stagedAdded?: number; stagedRemoved?: number; unstagedAdded?: number; unstagedRemoved?: number }
export interface GitStatus { repo: boolean; branch: string; ahead: number; behind: number; changes: Change[] }

const call = <T>(command: string, args: Record<string, unknown>, fallback: T) =>
  inTauri ? invoke<T>(command, args) : Promise.resolve(fallback);

export const listDir = (root: string, path: string) => call<Entry[]>("list_dir", { root, path }, []);
export const listFiles = (root: string) => call<string[]>("list_files", { root }, []);
export const gitShow = (root: string, path: string, rev: string) => call<string>("git_show", { root, path, rev }, "");
export const readImage = (root: string, path: string) => call<string>("read_image", { root, path }, "");
export const readText = (root: string, path: string) => call<string>("read_text", { root, path }, "");
export const writeText = (root: string, path: string, text: string) => call<void>("write_text", { root, path, text }, undefined);
export const createFolder = (path: string) => call<string>("create_folder", { path }, path);
export interface Update { version: string; notes: string }
export const checkUpdate = () => call<Update | null>("update_check", {}, null);
export const installUpdate = () => call<void>("update_install", {}, undefined);
export const openExternal = (path: string) => call<void>("open_external", { path }, undefined);
export const reveal = (path: string) => call<void>("reveal", { path }, undefined);
export const gitStatus = (root: string) =>
  call<GitStatus>("git_status", { root }, { repo: false, branch: "", ahead: 0, behind: 0, changes: [] });
export const gitDiff = (root: string, path: string, staged = false) => call<string>("git_diff", { root, path, staged }, "");
export const gitStage = (root: string, paths: string[], stage: boolean) => call<void>("git_stage", { root, paths, stage }, undefined);
export const gitStageHunk = (root: string, path: string, patch: string, index: number, before: string, after: string) =>
  call<void>("git_stage", { root, paths: [path], stage: true, hunk: { patch, index, before, after } }, undefined);
export const gitChangesDiff = (root: string) => call<string>("git_staged_diff", { root }, "");
export const gitCommit = (root: string, message: string, all = false, amend = false) => call<string>("git_commit", { root, message, all, amend }, "");
export interface Branch { name: string; remote: boolean; current: boolean; upstream: string }
export interface CommitInfo { hash: string; short: string; author: string; when: string; subject: string; refs: string; parents?: string[] }
export interface RevisionDiff { before: string | null; after: string; beforePath?: string }
export const gitBranches = (root: string) => call<Branch[]>("git_branches", { root }, []);
export const gitSwitch = (root: string, name: string, create = false) => call<string>("git_switch", { root, name, create }, "");
export const gitSync = (root: string, action: "fetch" | "pull" | "push") => call<string>("git_sync", { root, action }, "");
export const gitDiscard = (root: string, paths: string[], untracked: string[]) => call<void>("git_discard", { root, paths, untracked }, undefined);
export const gitStash = (root: string, action: "push" | "pop" | "list", message = "") => call<string>("git_stash", { root, action, message }, "");
export const gitLog = (root: string, limit = 100, skip = 0, revision?: string) => call<CommitInfo[]>("git_log", { root, limit, skip, revision }, []);
export const gitCommitFiles = (root: string, hash: string) => call<string>("git_commit_files", { root, hash }, "");
export const gitUndoCommit = (root: string) => call<string>("git_undo_commit", { root }, "");

/** Folders opened in VS Code, Cursor, Zed and similar editors, most recent first. */
export interface EditorProject { path: string; editor: string; opened: number }
export const editorProjects = () => call<EditorProject[]>("editor_projects", {}, []);

export interface ShellProfile { name: string; path: string }
export const shellProfiles = () => call<ShellProfile[]>("shell_profiles", {}, []);
/** Creates a file in the folder; an existing one is left alone. */
export const createFile = (root: string, path: string, text: string) => call<void>("create_file", { root, path, text }, undefined);
export const termOpen = (id: number, cwd: string, cols: number, rows: number, shellPath?: string) => call<void>("term_open", { id, cwd, cols, rows, shellPath: shellPath || null }, undefined);
export const settingsRead = (folder?: string) => call<string>("settings_read", { folder: folder || null }, "{}");
export const settingsWrite = (folder: string | undefined, text: string) => call<string>("settings_write", { folder: folder || null, text }, "");
export const settingsPath = (folder?: string) => call<string>("settings_path", { folder: folder || null }, "");
export const termWrite = (id: number, data: string) => call<void>("term_write", { id, data }, undefined);
export const termResize = (id: number, cols: number, rows: number) => call<void>("term_resize", { id, cols, rows }, undefined);
export const termClose = (id: number) => call<void>("term_close", { id }, undefined);
export function onTerm(id: number, data: (text: string) => void, exit: (code: number) => void) {
  if (!inTauri) return () => {};
  const a = listen<string>(`term-${id}`, (e) => data(e.payload));
  const b = listen<number>(`term-exit-${id}`, (e) => exit(e.payload));
  return () => { a.then((u) => u()); b.then((u) => u()); };
}

/** Status letter shown beside a change, like editors do. */
export function changeLetter(code: string) {
  if (code === "??") return "U";
  const c = code.trim()[0] ?? "M";
  return c === "R" ? "R" : c;
}

/** Browser tabs: native web views laid over the page. Sizes are physical pixels. */
export interface Bounds { x: number; y: number; width: number; height: number; visible: boolean }
export interface BrowserEvent { url?: string; loading?: boolean; title?: string; open?: string }
export const browserOpen = (id: string, url: string, bounds: Bounds, agent = false) => call<void>("browser_open", { id, url, bounds, agent }, undefined);
export const browserBounds = (id: string, bounds: Bounds) => call<void>("browser_bounds", { id, bounds }, undefined);
export const browserGo = (id: string, action: "back" | "forward" | "reload" | "url", url = "") => call<void>("browser_go", { id, action, url }, undefined);
/** One DevTools command in a browser tab. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const browserCdp = async (id: string, method: string, params: object = {}): Promise<any> => JSON.parse(await call<string>("browser_cdp", { id, method, params: JSON.stringify(params) }, "{}"));
/** Shortcuts Vmux takes before a page in a browser tab sees them. */
export const browserKeys = (keys: string[]) => call<void>("browser_keys", { keys }, undefined);
export const onShortcut = (run: (pressed: { id: string; key: string }) => void) => inTauri ? listen<{ id: string; key: string }>("vmux-shortcut", (e) => run(e.payload)) : Promise.resolve(() => {});
export const browserClose = (id: string) => call<void>("browser_close", { id }, undefined);
export function onBrowser(id: string, fn: (e: BrowserEvent) => void) {
  if (!inTauri) return () => {};
  const a = listen<BrowserEvent>(`browser-${id}`, (e) => fn(e.payload));
  return () => { a.then((u) => u()); };
}
