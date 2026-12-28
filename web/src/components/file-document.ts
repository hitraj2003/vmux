import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { backupRead, backupWrite, createFile, readText, writeText } from "../api";
import { inTauri } from "../engine";
import { setDirty } from "./file-state";
import { changeTouches, isInside, isWatched, onDiskChange } from "./file-watch";

export interface DocumentState {
  text: string; saved: string | null; raw: string | null; error: string; status: string; conflict: boolean;
  /** The file is gone from disk while its text is still here. Saving makes it again. */
  missing?: boolean;
  /** Line ends written on save, and the ones on disk. */
  eol?: Eol; savedEol?: Eol;
}
export type Eol = "\n" | "\r\n";
const BACKUP_DELAY = 1000;
const eolOf = (raw: string): Eol => (raw.includes("\r\n") ? "\r\n" : "\n");
const lines = (raw: string) => raw.replace(/\r\n/g, "\n");
export class FileDocument {
  state: DocumentState = { text: "", saved: null, raw: null, error: "", status: "", conflict: false };
  listeners = new Set<() => void>();
  queue = Promise.resolve();
  reading = false;
  /** Goes up when a save starts and when it ends, so a read that overlapped one is thrown away. */
  private saves = 0;
  backupTimer: ReturnType<typeof setTimeout> | undefined;
  backedUp = false;
  constructor(readonly folder: string, readonly path: string,
    private read = () => readText(folder, path),
    private write = (text: string, expected: string) => inTauri
      ? invoke<void>("write_text", { root: folder, path, text, expected }) : writeText(folder, path, text),
    private backup = (text: string | null) => backupWrite(path, text),
    private restore = () => backupRead(path)) {}
  get dirty() { return this.state.saved !== null && (this.state.text !== this.state.saved || this.state.eol !== this.state.savedEol); }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  update(patch: Partial<DocumentState>) {
    this.state = { ...this.state, ...patch };
    setDirty(this, this.dirty ? this.path : null);
    this.keepBackup();
    this.listeners.forEach((listener) => listener());
  }
  /** Unsaved text is written outside the project a moment after typing stops, so a crash or restart loses nothing. */
  private keepBackup() {
    clearTimeout(this.backupTimer);
    if (this.dirty) this.backupTimer = setTimeout(() => { if (this.dirty) { this.backedUp = true; void this.backup(this.state.text).catch(() => {}); } }, BACKUP_DELAY);
    else if (this.backedUp) { this.backedUp = false; void this.backup(null).catch(() => {}); }
  }
  /** The text of a closed app or a crash, when it differs from the file. */
  private async unsaved(saved: string) {
    const text = await this.restore().catch(() => null);
    if (text === null) return null;
    this.backedUp = true;
    return text === saved ? null : text;
  }
  change = (text: string) => { if (text !== this.state.text) this.update({ text, status: "" }); };
  async refresh(reload = false) {
    if (this.reading) return;
    this.reading = true;
    const saves = this.saves;
    try {
      const raw = await this.read();
      if (saves !== this.saves || saves % 2) return;
      if (!reload && raw === this.state.raw && !this.state.error && !this.state.conflict && !this.state.missing) return;
      if (reload || this.state.saved === null || !this.dirty) {
        const saved = lines(raw), kept = reload || this.state.saved !== null ? null : await this.unsaved(saved);
        this.update({ raw, text: kept ?? saved, saved, eol: eolOf(raw), savedEol: eolOf(raw), conflict: false, error: "", missing: false, status: kept === null ? "" : "Restored unsaved changes" });
      } else if (raw !== this.state.raw) this.update({ conflict: true, missing: false, error: "", status: "File changed on disk. Compare or reload before saving." });
      else this.update({ missing: false, error: "" });
    } catch (e) { if (this.state.error !== String(e)) this.update({ error: String(e), missing: this.state.saved !== null }); }
    finally { this.reading = false; }
  }
  /** Set by the open editor: formats and tidies the text before it is written. */
  prepare: (() => Promise<void>) | null = null;
  /** `auto`: saved by itself while the user types, so the text is written as it is. */
  save = (overwrite = false, auto = false): Promise<void> => (this.prepare && !auto && this.state.saved !== null ? this.prepare().catch(() => {}).then(() => this.store(overwrite)) : this.store(overwrite));
  private store(overwrite: boolean): Promise<void> {
    const text = this.state.text, eol = this.state.eol;
    const run = async () => {
      if (this.state.raw === null) throw new Error("File has not loaded.");
      if (text.includes("\uFFFD")) throw new Error("This file is not UTF-8; saving would damage it.");
      this.update({ status: "Saving…" });
      let disk: string;
      try { disk = await this.read(); }
      catch (e) {
        if (!this.state.missing) throw e;
        const base = this.folder.replace(/[\\/]+$/, "");
        if (!isInside(this.path, base)) throw e;
        await createFile(base, this.path.slice(base.length + 1), "");
        disk = await this.read();
        this.state = { ...this.state, raw: disk, missing: false };
      }
      if (!overwrite && disk !== this.state.raw) {
        this.update({ conflict: true });
        throw new Error("File changed on disk. Compare, reload, or explicitly overwrite.");
      }
      const raw = eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
      this.saves++;
      try { await this.write(raw, disk); } finally { this.saves++; }
      this.update({ raw, saved: text, savedEol: eol, conflict: false, error: "", status: this.state.text === text ? "Saved" : "Unsaved changes" });
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("wmux:file-saved", { detail: { path: this.path } }));
      channel?.postMessage({ path: this.path });
    };
    const pending = this.queue.then(run).catch((e) => { this.update({ status: `Could not save: ${e}`, ...(String(e).includes("File changed on disk") ? { conflict: true } : {}) }); throw e; });
    this.queue = pending.catch(() => {});
    return pending;
  }
}

export const documentsOf = (path: string) => [...documents.values()].filter((doc) => isInside(doc.path, path));
/** Open files follow a rename or move, with their unsaved text. Tabs follow the event. */
export function moveDocuments(from: string, to: string, root: string) {
  for (const doc of documentsOf(from)) {
    const path = to + doc.path.slice(from.length), next = new FileDocument(root, path);
    documents.delete(key(doc.path));
    documents.set(key(path), next);
    next.update({ ...doc.state, error: "", missing: false });
    doc.update({ text: doc.state.saved ?? "", eol: doc.state.savedEol, conflict: false });
  }
  window.dispatchEvent(new CustomEvent("wmux:file-moved", { detail: { from, to, root } }));
}
/** Gives up unsaved text and its backup. */
export function discardDocument(doc: FileDocument) {
  doc.update({ text: doc.state.saved ?? "", eol: doc.state.savedEol, conflict: false, status: "" });
  if (doc.state.missing) documents.delete(key(doc.path));
}

const documents = new Map<string, FileDocument>();
const key = (path: string) => path.replace(/\//g, "\\").toLowerCase();
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("wmux-file-revisions");
if (channel) channel.onmessage = (event) => { if (typeof event.data?.path === "string") void documents.get(key(event.data.path))?.refresh(); };
export const dirtyDocuments = () => [...documents.values()].filter((doc) => doc.dirty);
export const fileDocuments = () => [...documents.values()];
export function fileDocument(folder: string, path: string) {
  const id = key(path);
  let doc = documents.get(id);
  if (!doc) { doc = new FileDocument(folder, path); documents.set(id, doc); }
  return doc;
}
export function useFileDocument(folder: string, path: string) {
  const doc = fileDocument(folder, path);
  const state = useSyncExternalStore(doc.subscribe, doc.snapshot);
  useEffect(() => {
    void doc.refresh();
    const refresh = () => { void doc.refresh(); };
    const stop = onDiskChange((change) => { if (changeTouches(change, path)) refresh(); });
    // The watcher covers open folders. The timer is for files outside them and for drives that report nothing.
    let ticks = 0;
    const timer = setInterval(() => { if (!isWatched(path) || ++ticks % 5 === 0) refresh(); }, 2000);
    window.addEventListener("focus", refresh);
    return () => { stop(); clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [doc]);
  return { doc, ...state, dirty: doc.dirty };
}
