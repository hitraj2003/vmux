// Bridge to the engine process owned by the Tauri shell.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { FileChange } from "./components/kokonutui/ai-diff-review";

export interface ToolDiagnostic { input?: string; output?: string; errorText?: string; truncated?: boolean; logPath?: string; logError?: string }

export type EngineEvent =
  | { id: string; kind: "meta"; models: { name: string; provider: string; efforts?: string[] }[]; permissions: string[] }
  | { id: string; kind: "started"; provider: string }
  | { id: string; kind: "output" | "activity" | "error"; text: string }
  | ({ id: string; kind: "tool"; call: string; tool: string; state: "input-available" | "output-available" | "output-error"; detail?: string; result?: string; error?: string } & ToolDiagnostic)
  | { id: string; kind: "thinking"; text: string; tokens: number }
  | { id: string; kind: "review"; review: string; files: FileChange[]; cut: boolean }
  | { id: string; kind: "reviewed"; review: string; path: string; rejected: boolean; error: string }
  | { id: string; kind: "limits"; provider: string; five?: { used: number; resets: number }; week?: { used: number; resets: number } }
  | { id: string; kind: "usage"; cached: number; fresh: number; output: number; limit: number }
  | { id: string; kind: "spent"; input: number; cached: number; output: number; cost?: number | null }
  | { id: string; kind: "now"; text?: string; sub?: string; thinking?: boolean; tokens?: number }
  | { id: string; kind: "files"; files: string[] }
  | { id: string; kind: "session"; session: string }
  | { id: string; kind: "approval"; request: string; description: string; file?: FileChange }
  | { id: string; kind: "delegate"; request: string; assignment: string; model: string }
  | { id: string; kind: "done"; error: string; stopped?: boolean }
  | { id: string; kind: "status"; folder: string; status: string }
  | { id: string; kind: "commit_message"; text: string; error?: string }
  | { id: string; kind: "restored"; request: string; error?: string }
  | { id: string; kind: "sessions"; folder: string; sessions: { provider: string; id: string; title: string; updated: number; source?: string }[] }
  /** Messages of an old chat, for the screen only; `more` when older ones were left out. */
  | { id: string; kind: "history"; messages: { role: "user" | "assistant"; text: string; at?: string }[]; more: boolean };

export const inTauri = "__TAURI_INTERNALS__" in window;

// One listener for the app's lifetime. Commands wait until it is registered, so no reply arrives
// before anyone listens. Events that arrive with no subscriber wait in the queue.
let queue: EngineEvent[] = [];
let frame = 0;
let onBatch: ((events: EngineEvent[]) => void) | null = null;
const flush = () => {
  frame = 0;
  if (!onBatch) return;
  const batch = queue;
  queue = [];
  onBatch(batch);
};
const listening = inTauri ? listen<string>("engine", ({ payload }) => {
  try {
    queue.push(JSON.parse(payload));
  } catch {
    return;
  }
  if (!frame) frame = requestAnimationFrame(flush);
}) : Promise.resolve();

export function send(command: Record<string, unknown>) {
  if (!inTauri) return Promise.resolve();
  return listening.then(() => invoke("engine_send", { line: JSON.stringify(command) }));
}

/** One answer from a model that cannot use tools. Rejects with a message for the user. */
export function ask(prompt: string, model: string, folder: string, signal?: AbortSignal) {
  const id = `ask-${Date.now()}-${Math.random()}`;
  return new Promise<string>((resolve, reject) => {
    let ended = false;
    const end = (finish: () => void) => { if (ended) return; ended = true; clearTimeout(timer); window.removeEventListener("wmux:asked", on); signal?.removeEventListener("abort", stop); finish(); };
    const on = (e: Event) => {
      const answer = (e as CustomEvent<{ id: string; text: string; error?: string }>).detail;
      if (answer.id === id) end(() => (answer.error ? reject(new Error(answer.error)) : resolve(answer.text)));
    };
    const stop = () => { void send({ op: "cancel", id }).catch(() => {}); end(() => reject(new Error("Stopped."))); };
    const timer = setTimeout(() => end(() => reject(new Error("No answer. If Vmux was updated, restart it."))), 180000);
    window.addEventListener("wmux:asked", on);
    signal?.addEventListener("abort", stop);
    if (signal?.aborted) { stop(); return; }
    send({ op: "ask", id, prompt, model, folder }).catch((error) => end(() => reject(error)));
  });
}

/** Delivers engine events in batches, once per animation frame, so streaming text causes one render per frame. */
export function subscribe(handler: (events: EngineEvent[]) => void) {
  if (!inTauri) return () => {};
  onBatch = handler;
  if (queue.length && !frame) frame = requestAnimationFrame(flush);
  return () => {
    if (onBatch === handler) onBatch = null;
  };
}

export async function pickFolder() {
  if (!inTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const folder = await open({ directory: true });
  return typeof folder === "string" ? folder : null;
}

/** Folder passed on the command line (vmux.exe <folder>), like `code <folder>`. Empty when none. */
export async function launchFolder() {
  return inTauri ? invoke<string>("launch_folder") : "";
}
