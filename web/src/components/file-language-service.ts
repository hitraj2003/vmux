// Where the editor gets its language answers: a language server when one runs for the file, else the TypeScript service
// built into Vmux, which needs nothing installed.
import { keep } from "../storage";
import { listFiles, lspServers, readFiles, type LspServer } from "../api";
import { fileDocument, fileDocuments } from "./file-document";
import { fullPath, jumpTo } from "./file-state";
import { isInside, onDiskChange } from "./file-watch";
import { LanguageServer } from "./language-server";
import { languageFor } from "./languages";
import type { LanguageEdit, LanguageProblem, LanguageRequest, LanguageSource } from "./file-language-project";
const languagePath = (path: string) => path.replaceAll("\\", "/").replace(/\/$/, "");

export type LanguageAsk = Omit<LanguageRequest, "documents"> & { text?: string };
export interface LanguageBackend {
  readonly name: string;
  state: "starting" | "ready" | "error" | "stopped";
  /** What it is doing, or why it failed. */
  detail: string;
  request<T>(request: LanguageAsk): Promise<T>;
  /** Called when its state or its problems may have changed. */
  subscribe(fn: () => void): () => void;
  /** Problems in every file it knows. Stops early, with what it has, when `live` says no. */
  folderProblems(live: () => boolean, progress: (done: number, total: number) => void): Promise<LanguageProblem[]>;
  /** Servers push problems for files they were told about; the built-in service is asked. */
  watch?(path: string, text: string): () => void;
  sync?(path: string, text: string): void;
  saved?(path: string, text: string): void;
}

export function openLanguageLocation(path: string, line: number, folder?: string, column?: number) {
  const absolute = fullPath(path, "");
  jumpTo(absolute, { line, column });
  if (new URLSearchParams(location.search).has("window")) {
    return import("../file-window").then(({ openFileWindow }) => openFileWindow({ folder: folder ?? path.replace(/[\\/][^\\/]*$/, ""), path: absolute, kind: "file", line }));
  }
  window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: absolute }));
  return Promise.resolve();
}

/** The text after some edits, which must not overlap. */
export function editedText(text: string, changes: LanguageEdit["changes"]) {
  let end = text.length;
  // From the end up. At one place a replacement goes first, and insertions keep their order.
  for (const change of changes.map((c, i) => ({ ...c, i })).sort((a, b) => b.start - a.start || b.length - a.length || b.i - a.i)) {
    if (change.start < 0 || change.length < 0 || change.start + change.length > end) throw new Error("Overlapping or invalid language edit.");
    text = text.slice(0, change.start) + change.newText + text.slice(change.start + change.length);
    end = change.start;
  }
  return text;
}

/** Validate every source snapshot before changing any buffer. Save remains explicit. */
export async function applyLanguageEdits(root: string, edits: LanguageEdit[]) {
  const prepared = await Promise.all(edits.map(async (edit) => {
    const name = languagePath(edit.path), base = languagePath(root);
    if (!name.toLowerCase().startsWith(base.toLowerCase() + "/")) throw new Error("Edit is outside the workspace.");
    const doc = fileDocument(root, fullPath(edit.path, root));
    if (doc.state.saved === null) await doc.refresh();
    if (doc.state.error || doc.state.conflict || doc.state.text !== edit.text) throw new Error(`${edit.path} changed. Request the edit again.`);
    return { doc, text: editedText(edit.text, edit.changes), original: edit.text };
  }));
  // Loading another file can yield to user input, so validate all buffers again before applying.
  if (prepared.some(({ doc, original }) => doc.state.text !== original || doc.state.conflict)) throw new Error("A file changed. Request the edit again.");
  for (const { doc, text } of prepared) doc.change(text);
  return prepared.map(({ doc }) => doc);
}

/** Closest folder above a file that has one of these files; with `top`, the one closest to the workspace. */
async function projectFolder(workspace: string, path: string, names: string[], top = false) {
  const base = workspace.replace(/\//g, "\\").replace(/\\+$/, ""), above: string[] = [];
  for (let dir = path.replace(/\//g, "\\"); (dir = dir.slice(0, dir.lastIndexOf("\\"))).length >= base.length;) above.push(dir);
  const has = new Set((await readFiles(workspace, above.flatMap((dir) => names.map((name) => `${dir}\\${name}`)))).files.map((file) => file.path.slice(0, file.path.lastIndexOf("\\"))));
  return (top ? above.reverse() : above).find((dir) => has.has(dir));
}

const MAX_SOURCES = 4000, MAX_SIZE = 80 * 1024 * 1024;

/** TypeScript and JavaScript, in a worker over the files of one project. */
class LanguageService implements LanguageBackend {
  readonly name = "TypeScript";
  state: LanguageBackend["state"] = "starting";
  detail = "Reading the project";
  worker = new Worker(new URL("./file-language-worker.ts", import.meta.url), { type: "module" });
  next = 0;
  pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>();
  ready: Promise<unknown>;
  references = 0;
  failed: Error | null = null;
  private size = 0;
  private loading: Promise<boolean> | null = null;
  private watchers = new Set<() => void>();
  private stop: () => void;
  constructor(readonly root: string, readonly workspace: string) {
    this.worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const call = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.error) call?.reject(new Error(data.error)); else call?.resolve(data.result);
    };
    this.worker.onerror = (event) => { this.failed = new Error(event.message || "Language worker failed."); for (const call of this.pending.values()) call.reject(this.failed); this.pending.clear(); this.set("error", this.failed.message); };
    this.ready = this.refresh();
    let timer: ReturnType<typeof setTimeout> | undefined, touched = new Set<string>();
    const stop = onDiskChange((change) => {
      if (change.many) { if (isInside(change.root, root) || isInside(root, change.root) || change.root === root) void this.restart(); return; }
      for (const path of change.paths) if (isInside(path, root) && (/\.[cm]?[jt]sx?$|\.json$/i.test(path) || /[\\/]node_modules$/i.test(path))) touched.add(path);
      if (!touched.size) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const paths = [...touched]; touched = new Set();
        if (paths.some((path) => /[\\/]node_modules$/i.test(path))) { void this.restart(); return; }
        try {
          const { files } = await readFiles(workspace, paths), here = new Set(files.map((file) => file.path));
          // Files typed into the editor and saved are known already; the worker compares the text.
          await this.post({ changed: { files, gone: paths.filter((path) => !here.has(path)) } });
          await this.load(); this.changed();
        } catch { /* The next change or request reports it. */ }
      }, 500);
    });
    this.stop = () => { stop(); clearTimeout(timer); };
  }
  private set(state: LanguageBackend["state"], detail: string) { this.state = state; this.detail = detail; this.changed(); }
  private changed() { this.watchers.forEach((fn) => fn()); }
  subscribe(fn: () => void) { this.watchers.add(fn); return () => { this.watchers.delete(fn); }; }
  post(data: object) {
    if (this.failed) return Promise.reject(this.failed);
    const id = ++this.next;
    return new Promise<unknown>((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ id, ...data }); });
  }
  restart() { this.ready = this.refresh(); return this.ready; }
  async refresh() {
    this.set("starting", "Reading the project");
    try {
      const files: Record<string, string> = {};
      const names = (await listFiles(this.root)).filter((path) => /\.[cm]?[jt]sx?$|(?:^|[\\/])(?:[jt]sconfig[^\\/]*|package)\.json$/i.test(path));
      this.size = 0;
      // A very large project starts from the open files and follows their imports.
      if (names.length <= MAX_SOURCES) {
        const parts: string[][] = [];
        for (let i = 0; i < names.length; i += 200) parts.push(names.slice(i, i + 200).map((name) => fullPath(name, this.root)));
        await Promise.all(Array.from({ length: 4 }, async () => {
          for (let part; (part = parts.shift());) for (const file of (await readFiles(this.workspace, part)).files) {
            this.size += file.text.length;
            if (this.size < MAX_SIZE / 2) files[languagePath(file.path)] = file.text.replace(/\r\n/g, "\n");
          }
        }));
      }
      await this.post({ open: { root: languagePath(this.root), workspace: languagePath(this.workspace), files: { ...files, ...this.documents() } } });
      this.set("starting", "Loading types");
      await this.load();
      this.set("ready", "");
    } catch (e) { this.set("error", e instanceof Error ? e.message : String(e)); throw e; }
  }
  /** Reads the files the project looked for and did not have, until it has no more questions. */
  private load(): Promise<boolean> {
    return this.loading ??= (async () => {
      let more = false;
      try {
        for (let round = 0; round < 60 && this.size < MAX_SIZE; round++) {
          const { paths, dirs } = await this.post({ wanted: true }) as { paths: string[]; dirs: string[] };
          if (!paths.length && !dirs.length) break;
          const got = await readFiles(this.workspace, paths, dirs);
          this.size += got.files.reduce((sum, file) => sum + file.text.length, 0);
          if (!got.files.length && !got.dirs.length) continue;
          await this.post({ add: got as { files: LanguageSource[]; dirs: [string, string[]][] } });
          more = true;
        }
      } finally { this.loading = null; }
      return more;
    })();
  }
  private documents() {
    return Object.fromEntries(fileDocuments().filter((doc) => doc.state.saved !== null && /\.[cm]?[jt]sx?$/i.test(doc.path) && languagePath(doc.path).toLowerCase().startsWith(languagePath(this.root).toLowerCase() + "/")).map((doc) => [languagePath(doc.path), doc.state.text]));
  }
  async request<T>(request: LanguageAsk): Promise<T> {
    await this.ready;
    const { text, ...rest } = request, documents = this.documents();
    if (text !== undefined) documents[languagePath(request.path)] = text;
    const ask = () => this.post({ request: { ...rest, documents } }) as Promise<T>;
    const answer = await ask();
    // A new import can name a package that was not read yet.
    return request.method === "problems" && await this.load() ? ask() : answer;
  }
  async folderProblems(live: () => boolean, progress: (done: number, total: number) => void) {
    await this.ready;
    const files = await this.request<string[]>({ method: "files", path: "", position: 0 }), all: LanguageProblem[] = [];
    // One file per question, so typing and suggestions get their answers in between.
    for (let i = 0; i < files.length && live(); i++) {
      if (i % 10 === 0) progress(i, files.length);
      all.push(...await this.post({ request: { method: "problems", path: files[i], position: 0, documents: {} } })
        // A file deleted during the check is left out; the others still count.
        .catch((e) => { if (this.failed) throw e; return []; }) as LanguageProblem[]);
    }
    return all;
  }
  dispose() {
    this.failed = new Error("Language service closed.");
    this.state = "stopped";
    this.stop();
    this.worker.terminate();
    for (const call of this.pending.values()) call.reject(new Error("Language service closed."));
    this.pending.clear();
  }
}

/** Files that mark the folder a server should run in. Rust and Go find the parts of a workspace from its top. */
const MARKERS: Record<string, { names: string[]; top?: boolean }> = {
  rust: { names: ["Cargo.toml"], top: true }, go: { names: ["go.work", "go.mod"], top: true },
  python: { names: ["pyproject.toml", "setup.py", "requirements.txt", "pyrightconfig.json"] }, typescript: { names: ["tsconfig.json", "jsconfig.json", "package.json"] },
  cpp: { names: ["compile_commands.json", "CMakeLists.txt", ".clangd"], top: true }, java: { names: ["pom.xml", "build.gradle", "build.gradle.kts"], top: true },
  vue: { names: ["package.json"] }, svelte: { names: ["package.json"] }, dart: { names: ["pubspec.yaml"] }, php: { names: ["composer.json"] }, ruby: { names: ["Gemfile"] }, zig: { names: ["build.zig"] },
};

// Servers run the project's own build scripts and settings, so a folder starts one only after a yes.
const ALLOWED = "wmux.languageServers";
type Choice = "yes" | "no";
const choices = (): Record<string, Choice> => { try { return JSON.parse(localStorage.getItem(ALLOWED) ?? "{}") ?? {}; } catch { return {}; } };
const choiceKey = (workspace: string, server: string) => `${languagePath(workspace).toLowerCase()}|${server}`;
export function allowServer(workspace: string, server: string, choice: Choice) {
  keep(ALLOWED, JSON.stringify({ ...choices(), [choiceKey(workspace, server)]: choice }));
  window.dispatchEvent(new CustomEvent("wmux:servers-changed"));
}

let installed: Promise<LspServer[]> | null = null;
/** Servers Vmux knows, looked up again after `again`, for one installed meanwhile. */
export const knownServers = (again = false) => { if (again || !installed) { installed = lspServers(); installed.catch(() => { installed = null; }); } return installed!; };

export interface LanguageHelp {
  backend: (LanguageBackend & { root: string }) | null;
  /** A server for this language, when it could run and does not. */
  offer?: { server: LspServer; state: "ask" | "off" | "missing" };
  release: () => void;
}
const running = new Map<string, { backend: LanguageService | LanguageServer; language: string; users: number; end?: ReturnType<typeof setTimeout> }>();
function share(id: string, language: string, make: () => LanguageService | LanguageServer): LanguageHelp {
  let entry = running.get(id);
  if (!entry) running.set(id, entry = { backend: make(), language, users: 0 });
  const used = entry;
  clearTimeout(used.end); used.users++;
  let released = false;
  return { backend: used.backend, release: () => {
    if (released) return;
    released = true;
    // Kept a while: closing one file and opening another must not start the project over.
    if (--used.users === 0) used.end = setTimeout(() => { if (running.get(id) === used) running.delete(id); used.backend.dispose(); }, 120000);
  } };
}
/** Services and servers that run for projects in a folder, or for a project the folder is part of. */
export const runningIn = (folder: string) => [...running.values()].filter(({ backend }) => (backend.state === "ready" || backend.state === "starting") && (isInside(backend.root, folder) || isInside(folder, backend.root)))
  .map(({ backend, language }) => ({ backend, language }));
/** Stops a service or server; editors that use it ask for a new one. */
export function restartLanguage(backend: LanguageBackend) {
  for (const [id, entry] of running) if (entry.backend === backend) { running.delete(id); clearTimeout(entry.end); entry.backend.dispose(); }
  window.dispatchEvent(new CustomEvent("wmux:servers-changed"));
}

export async function languageHelp(workspace: string, path: string, text: string, start: "ask" | "always" | "never"): Promise<LanguageHelp> {
  const language = languageFor(path, text), none: LanguageHelp = { backend: null, release: () => {} };
  let offer: LanguageHelp["offer"];
  const root = () => projectFolder(workspace, path, MARKERS[language.server!]?.names ?? [".git"], MARKERS[language.server!]?.top).catch(() => undefined);
  if (language.server && start !== "never") {
    const server = (await knownServers().catch(() => [] as LspServer[])).find((s) => s.language === language.server);
    if (server) {
      const choice = choices()[choiceKey(workspace, server.language)];
      if (server.found && choice !== "no" && (choice === "yes" || start === "always")) {
        const at = await root() ?? workspace.replace(/\//g, "\\").replace(/\\+$/, "");
        return share(`${server.language}|${at.toLowerCase()}`, server.language, () => new LanguageServer(server.program, server.language, at, (edits) => applyLanguageEdits(workspace, edits)));
      }
      offer = { server, state: !server.found ? "missing" : choice === "no" ? "off" : "ask" };
    }
  }
  if (language.server !== "typescript") return { ...none, offer };
  // Without a tsconfig or package.json the whole folder is one project.
  const at = await root() ?? workspace.replace(/\//g, "\\").replace(/\\+$/, "");
  return { ...share(`built-in|${at.toLowerCase()}`, "typescript", () => { const service = new LanguageService(at, workspace); service.ready.catch(() => {}); return service; }), offer: offer?.state === "missing" ? undefined : offer };
}
