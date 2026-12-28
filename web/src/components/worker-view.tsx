// A delegated worker (Codex CLI or Claude CLI started through the Rust worker command) shown like a task:
// the prompt and replies as messages, the agent's text as answers, commands folded, hook noise hidden,
// and a reply box that resumes the same agent session.
import { ArrowUp, Check, ChevronRight, Copy, Cpu, Square, SquareTerminal } from "lucide-react";
import { IconButton } from "./icon-button";
import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { listen } from "@tauri-apps/api/event";
import { openExternal } from "../api";
import { inTauri, send as engineSend } from "../engine";
import { decode, resolvePath } from "./markdown/paths";
import { jumpTo } from "./file-state";
import { cn } from "../lib/utils";
import CodeBlock from "./markdown/code-block";
import { ConversationTools, CopyAnswer } from "./markdown/conversation-tools";
import { insertChatCode } from "./markdown/code-insertion";

export interface Worker {
  id: string;
  meta: { provider: string; model: string; effort: string; sandbox: string; cwd: string; title: string; started: number; parentTask?: string };
  prompt: string;
  log: string;
  status?: { status: "done" | "failed" | "stopped"; code: number; error?: string; ended?: number };
}

/** Shared by chat and worker Markdown; navigation must never unload the application. */
export function markdownLinks(folder: string, onInsertCode: (code: string) => void | Promise<void> = insertChatCode): Components {
  return { pre: ({ children, node }) => {
    const code = node?.children.find((child) => child.type === "element" && child.tagName === "code");
    if (code?.type !== "element") return <pre>{children}</pre>;
    const source = code.children.map((child) => child.type === "text" ? child.value : "").join("");
    const name = /language-([^\s,]+)/.exec(String(code.properties.className ?? ""))?.[1] ?? "";
    return <CodeBlock code={source} name={name} onInsert={onInsertCode} />;
  }, a: ({ href, children, node: _node, ...props }: ComponentProps<"a"> & { node?: unknown }) => (
    <a {...props} href={href} className="text-primary underline underline-offset-2" onClick={(event) => {
      event.preventDefault();
      if (!href) return;
      if (href.startsWith("#")) {
        const target = decode(href.slice(1));
        const transcript = event.currentTarget.closest(".content-zoom");
        const element = [...(transcript?.querySelectorAll<HTMLElement>("[id]") ?? [])].find((el) => el.id === target);
        element?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (/^https?:\/\//i.test(href)) { void openExternal(href).catch(console.error); return; }
      let path = decode(href);
      if (/^file:\/\//i.test(path)) {
        try { const url = new URL(href); path = decode(url.pathname).replace(/^\/([a-z]:\/)/i, "$1"); if (url.hostname) path = `\\\\${url.hostname}${path}`; } catch { return; }
      } else if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return;
      path = path.split("#")[0];
      const line = /:(\d+)(?::\d+)?$/.exec(path);
      if (line) path = path.slice(0, line.index);
      const absolute = /^[\\/]/.test(path) ? path.replace(/\//g, "\\") : resolvePath(folder, path);
      if (!absolute) return;
      if (line) jumpTo(absolute, { line: Number(line[1]) });
      window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: absolute }));
    }}>{children}</a>
  ) };
}
export const markdownUrlTransform = (url: string) => /^(?:[a-z]:[\\/]|file:\/\/)/i.test(url) ? url : defaultUrlTransform(url);

export function ChatMarkdown({ text, folder }: { text: string; folder: string }) {
  return <><div className="prose-chat min-w-0 wrap-anywhere"><Markdown remarkPlugins={[remarkGfm]} components={markdownLinks(folder)} urlTransform={markdownUrlTransform}>{text}</Markdown></div><CopyAnswer text={text} /></>;
}

type Block = { kind: "user" | "agent" | "exec" | "thinking" | "note"; text: string };

const HEADERS: Record<string, Block["kind"]> = { user: "user", codex: "agent", exec: "exec", thinking: "thinking" };
// Lines the CLIs print around the conversation. Only checked outside code fences.
const NOISE = /^(hook: |warning: clamping|Reading prompt from stdin|Warning: this sign-in)/;
const BANNER = /^OpenAI Codex v/;
const SETUP = /^(workdir|model|provider|approval|sandbox|reasoning effort|reasoning summaries|session id): |^--------$/;
// Codex prints the command, its folder and its result right after an `exec` header.
const COMMAND = / in (?:[a-z]:[\\/]|\/)|\bsucceeded\b|\bexited -?\d+|\bfailed\b/i;
const FENCE = /^\s*(```|~~~)/;

/**
 * Splits Codex's plain-text exec output (or Claude's printed answer) into message blocks.
 * A header word only counts at a real envelope boundary, so answers that contain a bare
 * `user` or `exec` line, numbers or setup-like text keep that content verbatim.
 */
function parse(log: string, prompt: string, provider: string): Block[] {
  const blocks: Block[] = [{ kind: "user", text: prompt.trim() }];
  let current: Block | null = provider === "codex" ? null : { kind: "agent", text: "" };
  if (current) blocks.push(current);
  let skipFirstUser = provider === "codex";
  // Between Codex's banner and its first header: setup lines, then the echoed prompt.
  let banner = provider === "codex";
  let fenced = false, afterTokens = false, previous = "";
  const lines = log.split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = raw.trimEnd();
    const before = previous;
    previous = line;
    if (fenced) {
      if (FENCE.test(line)) fenced = false;
      if (current) current.text += (current.text ? "\n" : "") + line;
      return;
    }
    if (NOISE.test(line)) return;
    if (BANNER.test(line)) { banner = true; return; }
    if (banner && SETUP.test(line)) return;
    if (line === "tokens used") { afterTokens = true; return; }
    if (afterTokens) { afterTokens = false; if (/^\d[\d,]*$/.test(line)) return; }
    const head = HEADERS[line];
    // The worker command writes follow-ups as "\n\nuser\n", and Codex echoes the prompt straight after its banner.
    const boundary = head === "user" ? banner || before === "" || index === 0
      : head === "exec" ? COMMAND.test(lines[index + 1] ?? "")
      : !!head;
    if (head && boundary) {
      if (head === "user" && provider === "codex" && (banner || skipFirstUser)) {
        current = { kind: "note", text: "" }; skipFirstUser = false; banner = false; return;
      }
      banner = false;
      current = { kind: head, text: "" };
      blocks.push(current);
      return;
    }
    if (!current) return;
    if (FENCE.test(line)) fenced = true;
    current.text += (current.text ? "\n" : "") + line;
    // After a Claude follow-up message, the next text is the answer.
    if (provider !== "codex" && current.kind === "user" && line === "" && current.text.trim()) {
      current = { kind: "agent", text: "" }; blocks.push(current);
    }
  });
  return blocks.map((b) => ({ ...b, text: b.text.trim() })).filter((b) => b.text && b.kind !== "note");
}

function Exec({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState("");
  const [command] = text.split("\n");
  const ok = /succeeded/.test(command), failed = /exited \d+|failed/.test(command);
  const shown = command.replace(/^"[^"]*powershell\.exe" -Command /i, "").replace(/ in [A-Z]:\\.*$/, "");
  return (
    <div className="rounded-md border line">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="interactive flex w-full items-center gap-2 px-2 py-1 text-left text-tiny text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />
        <SquareTerminal className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-mono">{shown}</span>
        <span className={cn(ok ? "text-active" : failed ? "text-destructive" : "")}>{ok ? "ran" : failed ? "failed" : ""}</span>
      </button>
      {open && <div className="border-t line p-2 text-small"><IconButton label="Copy diagnostic" icon={copied === "Copied" ? Check : Copy} onClick={async () => {
        try { await navigator.clipboard.writeText(text); setCopied("Copied"); } catch { setCopied("Copy failed"); }
      }} /><span role="status">{copied}</span><pre tabIndex={0} className="max-h-72 overflow-auto font-mono text-small whitespace-pre-wrap wrap-anywhere">{text}</pre></div>}
    </div>
  );
}

export function WorkerView({ worker, from, onReply, onStop }: { worker?: Worker; from?: { title: string; open: () => void }; onReply: (text: string) => void | Promise<unknown>; onStop?: () => void | Promise<unknown> }) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const draft = useRef("");
  const end = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const blocks = useMemo(() => (worker ? parse(worker.log, worker.prompt, worker.meta.provider) : []), [worker]);
  useEffect(() => { if (follow.current) end.current?.scrollIntoView({ block: "end" }); }, [blocks.length, worker?.log]);
  useEffect(() => { submitting.current = false; setPending(false); }, [worker?.id, worker?.status]);
  useEffect(() => {
    if (!inTauri || !worker) return;
    const unlisten = listen<string>("engine", ({ payload }) => {
      let event: { kind: string; worker: string; error?: string };
      try { event = JSON.parse(payload); } catch { return; }
      if (event.worker !== worker.id || event.kind !== "worker_reply_error") return;
      submitting.current = false; setPending(false); setError(event.error || "The worker could not resume.");
      setText((value) => value || draft.current);
    });
    return () => { void unlisten.then((stop) => stop()).catch(console.error); };
  }, [worker?.id]);
  if (!worker) return <p className="p-4 text-small text-muted-foreground">This worker is no longer running in this session.</p>;
  const { meta, status } = worker;
  const running = !status || pending;
  const state = pending ? "Starting…" : !status ? "Running" : status.status === "done" ? "Done" : status.status === "stopped" ? "Stopped" : `Failed (exit ${status.code})`;
  const send = async () => {
    if (!text.trim() || running || submitting.current) return;
    submitting.current = true; setPending(true); setError(""); draft.current = text.trim();
    setText(""); follow.current = true;
    try { await onReply(draft.current); }
    catch (reason) { submitting.current = false; setPending(false); setText(draft.current); setError(String(reason)); }
  };
  const stop = async () => {
    try { await (onStop ? onStop() : engineSend({ op: "worker_stop", worker: worker.id })); }
    catch (reason) { setError(String(reason)); }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b line px-4 py-2">
        <Cpu className="size-4 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium">{meta.title}</p>
          <p className="truncate text-tiny text-muted-foreground">
            {meta.provider === "codex" ? "Codex" : "Claude"} worker, {meta.model}, {meta.effort}, {meta.sandbox}
            {from ? <>, delegated from <button onClick={from.open} className="interactive rounded-sm text-primary underline-offset-2 hover:underline">{from.title}</button></>
              : <>, started outside a Vmux chat</>}
          </p>
        </div>
        <span className={cn("flex items-center gap-1 rounded-sm px-2 py-0.5 text-tiny", running ? "bg-primary text-primary-foreground" : status?.status === "done" ? "bg-active-bg text-active" : status?.status === "stopped" ? "bg-muted text-muted-foreground" : "bg-destructive-bg text-destructive")}>
          {running && <span className="dot-pulse size-1.5 rounded-full bg-current" />}{state}
        </span>
      </header>

      <ConversationTools container={transcript} revision={worker.log} />
      <div ref={transcript} tabIndex={0} aria-label="Worker conversation" className="content-zoom min-h-0 flex-1 overflow-auto px-4 py-3"
        onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {blocks.map((b, i) => {
            if (b.kind === "user") return <div key={i} className="surface-raised self-end max-w-[85%] min-w-0 rounded-lg px-3 py-2 text-small whitespace-pre-wrap wrap-anywhere">{b.text}</div>;
            if (b.kind === "exec") return <Exec key={i} text={b.text} />;
            if (b.kind === "thinking") return <p key={i} className="min-w-0 text-tiny italic text-muted-foreground whitespace-pre-wrap wrap-anywhere">{b.text}</p>;
            return <div key={i} data-conversation-message className="min-w-0"><ChatMarkdown text={b.text} folder={meta.cwd} /></div>;
          })}
          {running && <p className="flex items-center gap-2 text-tiny text-muted-foreground"><span className="dot-pulse size-1.5 rounded-full bg-primary" />Working…</p>}
          {status?.error && <p className="text-small text-destructive">{status.error}</p>}
          {error && <p role="alert" className="text-small text-destructive">{error}</p>}
          <div ref={end} />
        </div>
      </div>

      <div className="border-t line p-3">
        <div className="surface-raised mx-auto flex max-w-3xl items-end gap-2 rounded-lg px-3 py-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} disabled={running}
            placeholder={running ? "Worker is running…" : `Reply to this ${meta.provider === "codex" ? "Codex" : "Claude"} worker`}
            aria-label="Reply to worker"
            onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
            className="max-h-40 min-h-6 flex-1 resize-none bg-transparent text-small outline-none placeholder:text-muted-foreground disabled:opacity-60" />
          <button aria-label={running ? "Stop worker" : "Send"} onClick={running ? stop : send} disabled={!running && !text.trim()}
            className="interactive rounded-md bg-primary p-1 text-primary-foreground disabled:opacity-40">{running ? <Square className="size-4" /> : <ArrowUp className="size-4" />}</button>
        </div>
      </div>
    </div>
  );
}
