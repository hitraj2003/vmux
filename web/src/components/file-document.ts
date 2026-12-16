import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "../api";
import { inTauri } from "../engine";
import { setDirty } from "./file-state";

export interface DocumentState {
  text: string; saved: string | null; raw: string | null; error: string; status: string; conflict: boolean;
}
export class FileDocument {
  state: DocumentState = { text: "", saved: null, raw: null, error: "", status: "", conflict: false };
  listeners = new Set<() => void>();
  queue = Promise.resolve();
  reading = false;
  constructor(readonly folder: string, readonly path: string,
    private read = () => readText(folder, path),
    private write = (text: string, expected: string) => inTauri
      ? invoke<void>("write_text", { root: folder, path, text, expected }) : writeText(folder, path, text)) {}
  get dirty() { return this.state.saved !== null && this.state.text !== this.state.saved; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  update(patch: Partial<DocumentState>) {
    this.state = { ...this.state, ...patch };
    setDirty(this, this.dirty ? this.path : null);
    this.listeners.forEach((listener) => listener());
  }
  change = (text: string) => { if (text !== this.state.text) this.update({ text, status: "" }); };
  async refresh(reload = false) {
    if (this.reading) return;
    this.reading = true;
    try {
      const raw = await this.read();
      if (!reload && raw === this.state.raw && !this.state.error && !this.state.conflict) return;
      if (reload || this.state.saved === null || !this.dirty) {
        this.update({ raw, text: raw.replace(/\r\n/g, "\n"), saved: raw.replace(/\r\n/g, "\n"), conflict: false, error: "" });
      } else if (raw !== this.state.raw) this.update({ conflict: true, status: "File changed on disk. Compare or reload before saving." });
    } catch (e) { this.update({ error: String(e) }); }
    finally { this.reading = false; }
  }
  save = (overwrite = false): Promise<void> => {
    const text = this.state.text;
    const run = async () => {
      if (this.state.raw === null) throw new Error("File has not loaded.");
      if (text.includes("\uFFFD")) throw new Error("This file is not UTF-8; saving would damage it.");
      this.update({ status: "Saving…" });
      const disk = await this.read();
      if (!overwrite && disk !== this.state.raw) {
        this.update({ conflict: true });
        throw new Error("File changed on disk. Compare, reload, or explicitly overwrite.");
      }
      const raw = this.state.raw.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text;
      await this.write(raw, disk);
      this.update({ raw, saved: text, conflict: false, error: "", status: this.state.text === text ? "Saved" : "Unsaved changes · Ctrl+S" });
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("wmux:file-saved", { detail: { path: this.path } }));
      channel?.postMessage({ path: this.path });
    };
    const pending = this.queue.then(run).catch((e) => { this.update({ status: `Could not save: ${e}`, ...(String(e).includes("File changed on disk") ? { conflict: true } : {}) }); throw e; });
    this.queue = pending.catch(() => {});
    return pending;
  };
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
    // shortcut: poll every two seconds; use native watchers if faster external updates become necessary.
    const timer = setInterval(refresh, 2000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [doc]);
  return { doc, ...state, dirty: doc.dirty };
}
