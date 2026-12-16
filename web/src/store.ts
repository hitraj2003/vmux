// Task state for the UI. The engine only runs turns; tasks, agents, queues and handoffs live here.
import type { FileChange, FileDecision } from "./components/kokonutui/ai-diff-review";
import type { EngineEvent, ToolDiagnostic } from "./engine";

export type Role = "user" | "assistant" | "activity" | "system" | "thinking" | "review" | "handoff";
/** The files a turn changed. The engine keeps their content from before and after it. */
export interface Review { id: string; files: FileChange[]; cut: boolean; decisions: Record<string, FileDecision> }
export interface Handoff { from: string; to: string; model: string; shared: string[] }
export interface Message { id: number; role: Role; text: string; speaker?: string; streaming?: boolean; tool?: ToolCall; review?: Review; handoff?: Handoff;
  /** When it was added, in milliseconds. */
  at?: number;
  /** Estimated thinking tokens, on a thinking message. */
  tokens?: number;
  /** On a user message: length of `conversation` when it was sent. Missing once the chat was compacted, then it cannot be edited. */
  turns?: number;
  /** On a user message with several versions: key in the task's `forks`. */
  fork?: string }
/** Versions of the chat from one user message on. The shown version's entry is only written when another one is picked. */
export interface Fork { at: number; versions: { messages: Message[]; conversation: [string, string][] }[] }
/** One tool call of an agent, shown by KokonutUI's AI Tool Calls. */
export interface ToolCall extends ToolDiagnostic { id: string; name: string; state: "input-available" | "output-available" | "output-error"; detail?: string; result?: string; error?: string; end?: number }
export interface Queued { id: string; text: string }
export type Status = "idle" | "running" | "attention" | "paused" | "done" | "error";

export interface Task {
  id: string;
  title: string;
  folder: string;
  model: string;
  permission: string;
  /** Run the agent's terminal commands in its sandbox. */
  sandbox?: boolean;
  status: Status;
  /** How the last turn ended when that was not a plain success: the user stopped it, or Vmux closed during it.
   *  Kept apart from `status`, which says what the task can do next. Cleared when a new turn starts. */
  outcome?: "stopped" | "interrupted";
  messages: Message[];
  files: string[];
  /** Exchanges sent back as context on follow-ups. */
  conversation: [string, string][];
  /** Output of the current turn. */
  turn: string;
  prompt: string;
  provider: string;
  queued: Queued[];
  forks?: Record<string, Fork>;
  /** How hard the model thinks; unset is the provider's own setting. */
  effort?: string;
  /** Tokens in the model's context after the last turn. */
  usage?: { cached: number; fresh: number; output: number; limit: number };
  /** Tokens used by all turns of this task, and Claude Code's cost estimate. Kept across Clear chat: they were spent. */
  spent?: { input: number; cached: number; output: number; cost?: number };
  /** The working line of the running turn: what the agent does now, from the engine's "now" events. Not saved. */
  now?: { text?: string; sub?: string; thinking?: boolean; tokens?: number; since: number };
  parentId?: string;
  agentIds: string[];
  showAgents: boolean;
  approval?: { request: string; description: string; /** The edit it asks for, when all of it can be shown. */ file?: FileChange };
  /** Set on a delegated agent: the parent's engine request awaiting this agent's result. */
  delegation?: { parentId: string; request: string };
  /** Pause after this turn and ask where to continue (simulated usage limit). */
  simulateLimit: boolean;
  /** Provider session to continue on the first turn. */
  resume?: { provider: string; id: string };
  /** Provider session of the last turn. A follow-up resumes it while `turns` still equals the conversation's length,
   *  so the agent keeps its tool results and file reads and only the new message is sent. */
  native?: { provider: string; id: string; turns: number };
  /** Provider session this task was opened from. Stays after the first turn, so reopening the session finds this task. */
  session?: { provider: string; id: string };
  /** Extra folders this thread can read and edit, beside its main folder (passed to the CLI as --add-dir). */
  dirs?: string[];
  unread: boolean;
  updated: number;
}

export interface State { tasks: Record<string, Task>; order: string[]; selected?: string }

let nextMessage = 1;
const msg = (role: Role, text: string, extra: Partial<Message> = {}): Message => ({ id: nextMessage++, role, text, at: Date.now(), ...extra });

const STORE_KEY = "wmux.tasks";

/** "Claude default" and "Codex default" were removed from the model list. */
const OLD_NAMES: Record<string, string> = { "Claude default": "Opus 5.5", "Codex default": "Sol 6.2", Sol: "Sol 6.2", Astra: "Astra 6.2", Terra: "Terra 6.1", Luna: "Luna 6", Opus: "Opus 5.5", Sonnet: "Sonnet 5.5", Haiku: "Haiku 5.5" };
/** Names of older Vmux versions, as the model they meant. */
export const realModel = (name: string) => OLD_NAMES[name] ?? name;

/** Tasks survive restarts. A turn that was running when Vmux closed is marked stopped. */
export function loadState(): State {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") as State | null;
    if (!saved?.tasks) return { tasks: {}, order: [] };
    for (const task of Object.values(saved.tasks)) {
      task.model = realModel(task.model);
      for (const fork of Object.values(task.forks ?? {})) for (const v of fork.versions) for (const m of v.messages) m.id = nextMessage++;
      for (const m of task.messages) { m.id = nextMessage++; m.streaming = false; if (m.tool?.state === "input-available") m.tool = { ...m.tool, state: "output-error", error: "Vmux closed" }; }
      if (task.status === "running" || task.status === "attention") {
        task.status = "error";
        task.outcome = "interrupted";
        task.messages.push(msg("system", "Vmux closed during this turn."));
      }
      task.approval = undefined;
      task.delegation = undefined;
      task.queued = Array.isArray(task.queued) ? task.queued.filter((q) => q && typeof q.text === "string") : []; // kept; sent only when the user resumes
    }
    // Older versions added a task on every click on a session: keep one, drop extras nobody wrote in.
    const seen = new Set<string>();
    for (const id of [...saved.order]) {
      const task = saved.tasks[id];
      if (!task) continue;
      task.session ??= task.resume;
      if (!task.session) continue;
      const key = `${task.session.provider}:${task.session.id}`;
      const untouched = task.status === "idle" && !task.conversation.length && !task.agentIds.length && !task.messages.some((m) => m.role !== "system");
      if (seen.has(key) && untouched) {
        delete saved.tasks[id];
        saved.order = saved.order.filter((x) => x !== id);
      } else seen.add(key);
    }
    return { ...saved, selected: undefined };
  } catch {
    return { tasks: {}, order: [] };
  }
}

export function saveState(state: State) {
  localStorage.setItem(STORE_KEY, JSON.stringify({ tasks: state.tasks, order: state.order }));
}

export function newTask(fields: Pick<Task, "id" | "title" | "folder" | "model" | "permission" | "showAgents"> & Partial<Task>): Task {
  return {
    status: "idle", messages: [], files: [], conversation: [], turn: "", prompt: "", provider: "",
    queued: [], agentIds: [], simulateLimit: false, unread: false, updated: Date.now(), ...fields,
  };
}

export type Action =
  | { type: "add"; task: Task; select?: boolean }
  | { type: "select"; id: string }
  | { type: "patch"; id: string; patch: Partial<Task> }
  | { type: "user"; id: string; text: string; queued?: boolean }
  /** Sends a changed message as a new version of the chat from there. */
  | { type: "edit"; id: string; message: number; text: string }
  /** Shows another version of the chat from a message on. */
  | { type: "version"; id: string; message: number; at: number }
  /** Replaces the exchanges that were summarized; newer ones stay. */
  | { type: "compacted"; id: string; from: [string, string][]; summary: string }
  /** Files of a review the user keeps, or puts back to undecided. Rejecting goes through the engine. */
  | { type: "keep"; id: string; review: string; path: string; keep: boolean }
  | { type: "handoff"; id: string; handoff: Handoff }
  | { type: "note"; id: string; text: string }
  | { type: "turn"; id: string; prompt: string; speaker?: string; quiet?: boolean }
  | { type: "events"; events: EngineEvent[] }
  | { type: "remove"; id: string }
  | { type: "cleared"; id: string };

function update(state: State, id: string, change: (task: Task) => Task): State {
  const task = state.tasks[id];
  return task ? { ...state, tasks: { ...state.tasks, [id]: change(task) } } : state;
}

function appendAssistant(task: Task, text: string): Task {
  const last = task.messages[task.messages.length - 1];
  if (last?.role === "assistant" && last.streaming) {
    return { ...task, messages: [...task.messages.slice(0, -1), { ...last, text: last.text + text }] };
  }
  // Claude ends every step with a line break, also when it only used a tool: that is no message.
  if (!text.trim()) return task;
  return { ...task, messages: [...task.messages, msg("assistant", text, { speaker: task.model, streaming: true })] };
}

function apply(state: State, event: EngineEvent): State {
  if (!event.id) return state;
  return update(state, event.id, (task) => {
    const now = { updated: Date.now(), unread: state.selected !== task.id };
    switch (event.kind) {
      case "started":
        return { ...task, provider: event.provider, now: { since: Date.now() } };
      case "now": {
        const was = task.now ?? { since: Date.now() };
        if (event.text === undefined) return { ...task, now: { ...was, tokens: event.tokens ?? was.tokens } };
        return { ...task, now: { ...was, text: event.text, sub: event.sub || undefined, thinking: !!event.thinking, tokens: event.tokens ?? was.tokens } };
      }
      case "output":
        return task.simulateLimit
          ? { ...task, turn: task.turn + event.text }
          : { ...appendAssistant(task, event.text), turn: task.turn + event.text };
      case "activity": {
        if (task.simulateLimit) return task;
        const label = event.text.trim();
        return label ? { ...task, messages: [...task.messages, msg("activity", label)] } : task;
      }
      case "tool": {
        if (task.simulateLimit) return task;
        const at = task.messages.findIndex((m) => m.tool?.id === event.call);
        const old = task.messages[at]?.tool;
        const tool: ToolCall = { ...old, id: event.call, name: event.tool, state: event.state, detail: event.detail || old?.detail, result: event.result, error: event.error,
          input: event.input ?? old?.input, output: event.output ?? old?.output, errorText: event.errorText ?? old?.errorText,
          truncated: event.truncated ?? old?.truncated, logPath: event.logPath ?? old?.logPath, logError: event.logError ?? old?.logError,
          end: event.state === "input-available" ? undefined : Date.now() };
        if (at < 0) return { ...task, messages: [...task.messages, msg("activity", `Used ${event.tool}`, { tool })] };
        return { ...task, messages: task.messages.map((m, i) => (i === at ? { ...m, tool } : m)) };
      }
      case "thinking": {
        if (task.simulateLimit) return task;
        const last = task.messages[task.messages.length - 1];
        if (last?.role !== "thinking") return { ...task, messages: [...task.messages, msg("thinking", event.text, { tokens: event.tokens })] };
        const text = [last.text, event.text].filter(Boolean).join("\n\n");
        return { ...task, messages: [...task.messages.slice(0, -1), { ...last, text, tokens: event.tokens || last.tokens }] };
      }
      case "review":
        return { ...task, messages: [...task.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
          msg("review", "", { review: { id: event.review, files: event.files, cut: event.cut, decisions: {} } })] };
      case "reviewed":
        return { ...task, messages: event.error ? [...task.messages, msg("system", `Not changed: ${event.error}`)]
          : task.messages.map((m) => (m.review?.id === event.review ? { ...m, review: { ...m.review, decisions: { ...m.review.decisions, [event.path]: event.rejected ? "rejected" as const : "pending" as const } } } : m)) };
      case "usage":
        return { ...task, usage: { cached: event.cached, fresh: event.fresh, output: event.output, limit: event.limit } };
      case "spent": {
        const s = task.spent ?? { input: 0, cached: 0, output: 0 };
        const cost = typeof event.cost === "number" ? (s.cost ?? 0) + event.cost : s.cost;
        return { ...task, spent: { input: s.input + event.input, cached: s.cached + event.cached, output: s.output + event.output, cost } };
      }
      case "session":
        return { ...task, native: { provider: task.provider, id: event.session, turns: -1 } };
      case "files":
        return { ...task, files: [...new Set([...task.files, ...event.files])] };
      case "approval":
        return { ...task, ...now, status: "attention", approval: { request: event.request, description: event.description, file: event.file } };
      case "done": {
        // Not task.prompt: a follow-up's prompt repeats the whole conversation before it.
        const asked = [...task.messages].reverse().find((m) => m.role === "user")?.text ?? task.prompt;
        const messages = task.messages.map((m) => (m.streaming ? { ...m, streaming: false }
          : m.tool?.state === "input-available" ? { ...m, tool: { ...m.tool, state: "output-error" as const, error: event.stopped ? "Stopped" : "Not finished" } } : m));
        if (event.stopped) {
          // What it did so far stays in the conversation, so a follow-up can continue from there.
          return { ...task, ...now, messages: [...messages, msg("system", "Stopped by you.")], status: "done", outcome: "stopped", approval: undefined,
            native: task.native && { ...task.native, turns: task.conversation.length + 2 },
            conversation: [...task.conversation, ["User", asked], [task.provider, `${task.turn}\n(The user stopped this turn.)`]] };
        }
        if (event.error) {
          return { ...task, ...now, messages: [...messages, msg("system", event.error)], status: "error", approval: undefined, native: undefined };
        }
        if (task.simulateLimit) {
          return { ...task, ...now, messages, status: "paused", approval: undefined };
        }
        return {
          ...task, ...now, messages, status: "done", approval: undefined,
          native: task.native && { ...task.native, turns: task.conversation.length + 2 },
          conversation: [...task.conversation, ["User", asked], [task.provider, task.turn]],
        };
      }
      default:
        return task;
    }
  });
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "add": {
      let next: State = { ...state, tasks: { ...state.tasks, [action.task.id]: action.task } };
      const parent = action.task.parentId;
      if (parent) next = update(next, parent, (t) => ({ ...t, agentIds: [...t.agentIds, action.task.id] }));
      else next.order = [action.task.id, ...state.order];
      if (action.select) next.selected = action.task.id;
      return next;
    }
    case "select":
      return update({ ...state, selected: action.id }, action.id, (t) => ({ ...t, unread: false }));
    case "patch":
      return update(state, action.id, (t) => ({ ...t, ...action.patch }));
    case "user":
      return update(state, action.id, (t) => ({
        ...t, messages: [...t.messages, msg("user", action.text, { speaker: action.queued ? "You · Queued" : "You", turns: t.conversation.length })],
      }));
    case "edit":
      return update(state, action.id, (t) => {
        const index = t.messages.findIndex((m) => m.id === action.message);
        const old = t.messages[index];
        if (old?.turns === undefined) return t;
        const key = old.fork ?? `fork-${Date.now()}-${old.id}`;
        const fork = t.forks?.[key] ?? { at: 0, versions: [{ messages: [], conversation: [] }] };
        const versions = fork.versions.map((v, i) => (i === fork.at ? { messages: t.messages.slice(index).map((m, j) => (j ? m : { ...m, fork: key })), conversation: t.conversation } : v));
        return {
          ...t, usage: undefined, native: undefined, conversation: t.conversation.slice(0, old.turns),
          messages: [...t.messages.slice(0, index), msg("user", action.text, { speaker: "You", turns: old.turns, fork: key })],
          forks: { ...t.forks, [key]: { at: versions.length, versions: [...versions, { messages: [], conversation: [] }] } },
        };
      });
    case "version":
      return update(state, action.id, (t) => {
        const index = t.messages.findIndex((m) => m.id === action.message);
        const key = t.messages[index]?.fork;
        const fork = key ? t.forks?.[key] : undefined;
        const next = fork?.versions[action.at];
        if (!key || !fork || !next || action.at === fork.at) return t;
        const versions = fork.versions.map((v, i) => (i === fork.at ? { messages: t.messages.slice(index), conversation: t.conversation } : v));
        return { ...t, usage: undefined, native: undefined, messages: [...t.messages.slice(0, index), ...next.messages], conversation: next.conversation, forks: { ...t.forks, [key]: { at: action.at, versions } } };
      });
    case "compacted":
      return update(state, action.id, (t) => {
        // Another version of the chat may have been picked meanwhile.
        if (action.from.some((turn, i) => t.conversation[i] !== turn)) return { ...t, messages: [...t.messages, msg("system", "Not compacted: the chat changed meanwhile.")] };
        return {
          ...t, usage: undefined, native: undefined, conversation: [["Summary of the earlier conversation", action.summary], ...t.conversation.slice(action.from.length)],
          messages: [...t.messages.map((m) => (m.turns === undefined ? m : { ...m, turns: undefined })), msg("system", `Conversation compacted. The agent now continues from this summary:\n\n${action.summary}`)],
        };
      });
    case "keep":
      return update(state, action.id, (t) => ({
        ...t, messages: t.messages.map((m) => (m.review?.id === action.review
          ? { ...m, review: { ...m.review, decisions: { ...m.review.decisions, [action.path]: action.keep ? "accepted" as const : "pending" as const } } } : m)),
      }));
    case "handoff":
      return update(state, action.id, (t) => ({ ...t, messages: [...t.messages, msg("handoff", "", { handoff: action.handoff })] }));
    case "note":
      return update(state, action.id, (t) => ({ ...t, messages: [...t.messages, msg("system", action.text)] }));
    case "turn":
      return update(state, action.id, (t) => ({
        ...t, status: "running", outcome: undefined, turn: "", prompt: action.prompt, approval: undefined, updated: Date.now(),
        messages: action.speaker && !action.quiet ? [...t.messages, msg("system", action.speaker)] : t.messages,
      }));
    case "events":
      return action.events.reduce(apply, state);
    case "cleared":
      // Like /clear in Claude Code: the conversation and its backend session end; the next prompt starts fresh.
      return update(state, action.id, (t) => ({ ...t, usage: undefined, native: undefined, conversation: [], messages: [msg("system", "Chat cleared. The next message starts a new session.")] }));
    case "remove": {
      const { [action.id]: _removed, ...tasks } = state.tasks;
      return { ...state, tasks, order: state.order.filter((id) => id !== action.id), selected: state.selected === action.id ? undefined : state.selected };
    }
  }
}

/** Provider of a model name or ID; the fallback covers names Vmux does not know. */
export function providerOf(model: string, models: { name: string; provider: string }[], fallback = "Claude Code") {
  const known = models.find((m) => m.name === model)?.provider;
  if (known) return known;
  if (/^(codex|gpt-)/i.test(model)) return "Codex";
  return /^(claude|opus|sonnet|haiku|fable)/i.test(model) ? "Claude Code" : fallback;
}

/** A slash command only works at the very start of the prompt. Skills get the conversation after it;
 *  built-in commands go alone, because they read everything that follows as arguments. */
export function followUp(task: Task, text: string, skills: { name: string; builtIn?: boolean }[] = [], provider = "") {
  if (!task.conversation.length || nativeResume(task, provider)) return text;
  const previous = task.conversation.map(([speaker, message]) => `${speaker}: ${message}`).join("\n\n");
  const name = /^\/([\w:.-]+)(?=\s|$)/.exec(text)?.[1];
  const skill = name ? skills.find((s) => s.name === name) : undefined;
  if (skill) return skill.builtIn ? text : `${text}\n\nEarlier conversation, for context:\n\n${previous}`;
  return `Continue this conversation.\n\n${previous}\n\nNew user message:\n${text}`;
}

/** Continue the provider session when the conversation still matches that session. */
export function nativeResume(task: Task, provider: string) {
  const n = task.native;
  if (!n || !task.conversation.length || n.provider !== provider || n.turns !== task.conversation.length) return undefined;
  return { provider: n.provider, id: n.id };
}

export const STATUS_LABEL: Record<Status, string> = {
  idle: "Ready", running: "Running", attention: "Needs approval", paused: "Choose where to continue",
  done: "Completed", error: "Failed",
};

/** What a task's header, rail and inbox say: a user stop or a restart is never shown as a success. */
export function statusLabel(task: Pick<Task, "status" | "outcome">) {
  if (task.status === "done" && task.outcome === "stopped") return "Stopped by you";
  if (task.status === "error" && task.outcome === "interrupted") return "Interrupted";
  return STATUS_LABEL[task.status];
}
