import { listFiles, readText } from "../api";
import { fileDocument, fileDocuments } from "./file-document";
import { fullPath, jumpTo } from "./file-state";
import type { LanguageEdit, LanguageRequest } from "./file-language-project";
const languagePath = (path: string) => path.replaceAll("\\", "/").replace(/\/$/, "");

export function openLanguageLocation(path: string, line: number, folder?: string) {
  const absolute = fullPath(path, "");
  jumpTo(absolute, { line });
  if (new URLSearchParams(location.search).has("window")) {
    return import("../file-window").then(({ openFileWindow }) => openFileWindow({ folder: folder ?? path.replace(/[\\/][^\\/]*$/, ""), path: absolute, kind: "file", line }));
  }
  window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: absolute }));
  return Promise.resolve();
}

/** Validate every source snapshot before changing any buffer. Save remains explicit. */
export async function applyLanguageEdits(root: string, edits: LanguageEdit[]) {
  const prepared = await Promise.all(edits.map(async (edit) => {
    const name = languagePath(edit.path), base = languagePath(root);
    if (!name.toLowerCase().startsWith(base.toLowerCase() + "/")) throw new Error("Edit is outside the workspace.");
    const doc = fileDocument(root, fullPath(edit.path, root));
    if (doc.state.saved === null) await doc.refresh();
    if (doc.state.error || doc.state.conflict || doc.state.text !== edit.text) throw new Error(`${edit.path} changed. Request the edit again.`);
    let text = edit.text;
    let end = text.length;
    for (const change of [...edit.changes].sort((a, b) => b.start - a.start)) {
      if (change.start < 0 || change.length < 0 || change.start + change.length > end) throw new Error("Overlapping or invalid language edit.");
      text = text.slice(0, change.start) + change.newText + text.slice(change.start + change.length);
      end = change.start;
    }
    return { doc, text, original: edit.text };
  }));
  // Loading another file can yield to user input, so validate all buffers again before applying.
  if (prepared.some(({ doc, original }) => doc.state.text !== original || doc.state.conflict)) throw new Error("A file changed. Request the edit again.");
  for (const { doc, text } of prepared) doc.change(text);
  return prepared.map(({ doc }) => doc);
}

class LanguageService {
  worker = new Worker(new URL("./file-language-worker.ts", import.meta.url), { type: "module" });
  next = 0;
  pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>();
  ready: Promise<unknown>;
  references = 0;
  failed: Error | null = null;
  constructor(readonly root: string) {
    this.worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const call = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.error) call?.reject(new Error(data.error)); else call?.resolve(data.result);
    };
    this.worker.onerror = (event) => { this.failed = new Error(event.message || "Language worker failed."); for (const call of this.pending.values()) call.reject(this.failed); this.pending.clear(); };
    this.ready = this.refresh();
    void this.ready.catch(() => {});
  }
  post(data: object) {
    if (this.failed) return Promise.reject(this.failed);
    const id = ++this.next;
    return new Promise<unknown>((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ id, ...data }); });
  }
  async refresh() {
    const names = (await listFiles(this.root)).filter((path) => /\.[cm]?[jt]sx?$|(?:^|[\\/])(?:tsconfig|jsconfig)\.json$/i.test(path));
    if (names.length > 2000) throw new Error("More than 2,000 source files. Use the external editor for this workspace.");
    const files: Record<string, string> = {};
    let next = 0, size = 0;
    await Promise.all(Array.from({ length: Math.min(8, names.length) }, async () => {
      while (next < names.length) {
        const path = fullPath(names[next++], this.root);
        const text = (await readText(this.root, path)).replace(/\r\n/g, "\n");
        size += text.length;
        if (size > 16 * 1024 * 1024) throw new Error("Sources exceed 16 MB. Use the external editor for this workspace.");
        files[languagePath(path)] = text;
      }
    }));
    await this.post({ root: languagePath(this.root), files });
  }
  async request<T>(request: Omit<LanguageRequest, "documents"> & { text?: string }): Promise<T> {
    await this.ready;
    const documents = Object.fromEntries(fileDocuments().filter((doc) => doc.state.saved !== null && languagePath(doc.path).toLowerCase().startsWith(languagePath(this.root).toLowerCase() + "/")).map((doc) => [languagePath(doc.path), doc.state.text]));
    if (request.text !== undefined) documents[languagePath(request.path)] = request.text;
    return this.post({ request: { ...request, documents } }) as Promise<T>;
  }
  dispose() {
    this.failed = new Error("Language service closed.");
    this.worker.terminate();
    for (const call of this.pending.values()) call.reject(new Error("Language service closed."));
    this.pending.clear();
  }
}

const services = new Map<string, LanguageService>();
export function acquireLanguageService(root: string) {
  const key = languagePath(root);
  let service = services.get(key);
  if (!service) { service = new LanguageService(root); services.set(key, service); }
  service.references++;
  const current = service;
  return { service, release: () => { if (--current.references === 0) { services.delete(key); current.dispose(); } } };
}
