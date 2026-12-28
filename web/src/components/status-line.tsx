// The lines under the chat input. The user picks the items, how each looks and the line it sits on.
import { ArrowDown, ArrowUp, Bot, CalendarDays, Clock, Coins, FileCode2, Folder, Gauge, GitBranch, Settings2, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { keep } from "../storage";
import { folderName } from "./home";
import { cn } from "../lib/utils";
import { Checkbox } from "../ui";
import { Dropdown } from "./dropdown";
import { useVmuxSettings } from "../settings/store";
import type { Task } from "../store";

interface LimitWindow { used: number; resets: number }
export interface Limits { provider: string; five?: LimitWindow; week?: LimitWindow }

// Limits belong to the account, not to a task, and are only reported during turns: the last ones are kept.
const KEY = "wmux.limits";
let limits: Record<string, Limits> = {};
try { limits = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch { /* none kept */ }
const listeners = new Set<() => void>();
export function setLimits({ provider, five, week }: Limits) {
  limits = { ...limits, [provider]: { provider, five, week } };
  keep(KEY, JSON.stringify(limits));
  listeners.forEach((l) => l());
}
const useLimits = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => limits);

type View = "text" | "bar" | "ring" | "icon";
type Id = "context" | "five" | "week" | "spent" | "skill" | "dir" | "branch" | "model" | "files";
interface Item { id: Id; view: View; line: number }

const METER: [View, string][] = [["text", "Text"], ["bar", "Bar"], ["ring", "Ring"]];
const PLAIN: [View, string][] = [["icon", "Icon and text"], ["text", "Text"]];
const ITEMS: Record<Id, { label: string; short: string; icon: typeof Clock; views: [View, string][] }> = {
  context: { label: "Context", short: "ctx", icon: Gauge, views: METER },
  five: { label: "5-hour usage", short: "5h", icon: Clock, views: METER },
  week: { label: "7-day usage", short: "7d", icon: CalendarDays, views: METER },
  spent: { label: "Spent in this task", short: "spent", icon: Coins, views: PLAIN },
  skill: { label: "Last skill", short: "skill", icon: Sparkles, views: PLAIN },
  dir: { label: "Folder", short: "dir", icon: Folder, views: PLAIN },
  branch: { label: "Branch", short: "branch", icon: GitBranch, views: PLAIN },
  model: { label: "Model", short: "model", icon: Bot, views: PLAIN },
  files: { label: "Changed files", short: "files", icon: FileCode2, views: PLAIN },
};
const DEFAULT: Item[] = [
  { id: "context", view: "bar", line: 1 }, { id: "five", view: "bar", line: 1 }, { id: "week", view: "bar", line: 1 },
  { id: "skill", view: "icon", line: 2 },
  { id: "spent", view: "icon", line: 2 },
];
const LINES = [1, 2, 3];

/** settings.json can be edited by hand, so anything unknown is dropped. */
function useItems() {
  const store = useVmuxSettings();
  const saved = store.values["chat.statusLine"];
  const items = Array.isArray(saved)
    ? (saved as Item[]).filter((x, i, all) => x && ITEMS[x.id] && all.findIndex((y) => y?.id === x.id) === i)
      .map((x) => ({ id: x.id, view: ITEMS[x.id].views.some(([v]) => v === x.view) ? x.view : ITEMS[x.id].views[0][0], line: LINES.includes(x.line) ? x.line : 1 }))
    : DEFAULT;
  return [items, (next: Item[]) => store.set("chat.statusLine", next)] as const;
}

function lastSkill(task?: Task) {
  for (const m of [...(task?.messages ?? [])].reverse()) {
    if (m.tool?.name === "Skill" && m.tool.detail) return m.tool.detail;
    const typed = m.role === "user" && /^\/([\w:.-]+)(?=\s|$)/.exec(m.text);
    if (typed) return typed[1];
  }
  return "";
}

const tokens = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n}`;

function spentText(task?: Task) {
  const s = task?.spent;
  if (!s) return { text: "", title: "" };
  const cost = s.cost === undefined ? "" : `, $${s.cost.toFixed(2)}`;
  const title = [`Spent in this task: ${(s.input + s.cached + s.output).toLocaleString()} tokens`,
    `New input ${s.input.toLocaleString()}, cached input ${s.cached.toLocaleString()}, output ${s.output.toLocaleString()}`,
    ...(s.cost === undefined ? [] : ["Cost is Claude Code's estimate at API prices. A subscription is not billed per token."])].join("\n");
  return { text: `${tokens(s.input + s.cached + s.output)} tok${cost}`, title };
}

function Meter({ view, label, percent }: { view: View; label: string; percent: number | null }) {
  const tone = percent === null ? "text-muted-foreground" : percent >= 95 ? "text-destructive" : percent >= 80 ? "text-review" : "text-primary";
  const share = Math.min(100, percent ?? 0);
  return (
    <>
      <span>{label}</span>
      {view === "bar" && <span aria-hidden className={cn("h-1 w-12 overflow-hidden rounded-full bg-accent", tone)}><span className="block h-full rounded-full bg-current" style={{ width: `${share}%` }} /></span>}
      {view === "ring" && (
        <svg aria-hidden viewBox="0 0 16 16" className={cn("size-3.5 -rotate-90", tone)} fill="none" stroke="currentColor" strokeWidth="2.5">
          <circle cx="8" cy="8" r="6" opacity="0.2" /><circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray={`${share} 100`} />
        </svg>
      )}
      <span className="tabular-nums text-foreground">{percent === null ? "–" : `${Math.round(percent)}%`}</span>
    </>
  );
}

export function StatusLine({ task, folder, branch, model, provider }: { task?: Task; folder: string; branch: string; model: string; provider: string }) {
  const [items] = useItems();
  const account = useLimits()[provider];
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // Keyboard users land inside the editor and return to the trigger when it closes.
  useEffect(() => { if (open) dialog.current?.querySelector<HTMLElement>("input, button:not(:disabled)")?.focus(); }, [open]);
  // A window that reset since the last turn says nothing any more.
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const draw = ({ id, view }: Item): ReactNode => {
    const { label, short, icon: Icon } = ITEMS[id];
    let title = label;
    let body: ReactNode;
    if (id === "context" || id === "five" || id === "week") {
      let percent: number | null = null;
      if (id === "context") {
        const u = task?.usage;
        if (u) { const used = u.cached + u.fresh + u.output; percent = (used / u.limit) * 100; title = `Context: ${used.toLocaleString()} of ${u.limit.toLocaleString()} tokens`; }
        else title = "Context: known after the first turn";
      } else {
        const w = account?.[id];
        if (w && w.resets * 1000 > now) { percent = w.used; title = `${provider} ${label}, resets ${new Date(w.resets * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}`; }
        else title = `${provider} ${label}: known after the next turn`;
      }
      body = <Meter view={view} label={short} percent={percent} />;
    } else {
      const spent = id === "spent" ? spentText(task) : null;
      const text = spent ? spent.text : id === "skill" ? lastSkill(task) : id === "dir" ? folderName(folder) : id === "branch" ? branch : id === "model" ? model
        : task?.files.length ? `${task.files.length} changed` : "";
      if (!text) return null;
      title = spent ? spent.title : `${label}: ${id === "dir" ? folder : text}`;
      body = <>{view === "icon" && <Icon aria-hidden className="size-3 shrink-0" />}<span className="truncate">{text}</span></>;
    }
    return <span key={id} title={title} className="flex max-w-48 min-w-0 items-center gap-1.5">{body}</span>;
  };
  const rows = LINES.map((line) => items.filter((x) => x.line === line).map(draw).filter(Boolean)).filter((r) => r.length);

  return (
    <div ref={root} className="relative mt-2 flex items-start gap-2 px-2 text-tiny text-muted-foreground"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open || e.defaultPrevented) return;
        // A nested open listbox handles its own Escape first; only close the dialog when focus is not inside one.
        if ((e.target as HTMLElement).closest("[role=listbox]")) return;
        e.stopPropagation(); setOpen(false); trigger.current?.focus();
      }}>
      <div aria-label="Status line" role="group" className="flex min-w-0 flex-1 flex-col gap-1">
        {rows.map((row, i) => <div key={i} className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1">{row}</div>)}
      </div>
      <button ref={trigger} type="button" aria-label="Customize status line" title="Customize status line" aria-expanded={open} onClick={() => setOpen(!open)}
        className="interactive flex size-5 shrink-0 items-center justify-center rounded-md hover:bg-accent hover:text-foreground"><Settings2 className="size-3" /></button>
      {open && (
        <div ref={dialog} role="dialog" aria-label="Customize status line" className="surface-raised absolute right-0 bottom-full z-40 mb-1 max-h-96 w-96 max-w-full overflow-auto rounded-lg bg-popover p-2">
          <StatusLineEditor />
        </div>
      )}
    </div>
  );
}

/** Also on the Agents page of Settings. */
export function StatusLineEditor() {
  const [items, save] = useItems();
  const hidden = (Object.keys(ITEMS) as Id[]).filter((id) => !items.some((x) => x.id === id));
  const patch = (id: Id, change: Partial<Item>) => save(items.map((x) => (x.id === id ? { ...x, ...change } : x)));
  const move = (i: number, by: number) => { const next = [...items]; next.splice(i + by, 0, ...next.splice(i, 1)); save(next); };
  const arrow = "interactive flex size-6 items-center justify-center rounded-md enabled:hover:bg-accent disabled:opacity-30";
  return (
    <ul className="flex flex-col text-small text-foreground">
      {[...items, ...hidden.map((id): Item => ({ id, view: ITEMS[id].views[0][0], line: 1 }))].map((x, i) => {
        const on = i < items.length;
        const { label, views } = ITEMS[x.id];
        return (
          // In a narrow pane the controls wrap below the label instead of squeezing it away.
          <li key={x.id} className="flex flex-wrap items-center gap-1 px-1 py-1">
            <span className="flex min-w-40 flex-1 items-center gap-2">
              <Checkbox label={label} checked={on} onChange={() => save(on ? items.filter((y) => y.id !== x.id) : [...items, x])} />
              <span className="truncate">{label}</span>
            </span>
            {/* A disabled fieldset disables the dropdown triggers for keyboard and assistive technology too. */}
            <fieldset disabled={!on} aria-label={`${label} options`} className={cn("ml-auto flex items-center gap-1", !on && "opacity-40")}>
              <Dropdown label={`${label}: view`} side="bottom" align="end" width="w-40" value={x.view}
                options={views.map(([v, name]) => ({ value: v, label: name }))} onChange={(v) => patch(x.id, { view: v as View })} />
              <Dropdown label={`${label}: line`} side="bottom" align="end" width="w-32" value={String(x.line)}
                options={LINES.map((n) => ({ value: String(n), label: `Line ${n}` }))} onChange={(v) => patch(x.id, { line: Number(v) })} />
              <button type="button" aria-label={`Move ${label} earlier`} title="Earlier" disabled={i === 0} onClick={() => move(i, -1)} className={arrow}><ArrowUp className="size-3" /></button>
              <button type="button" aria-label={`Move ${label} later`} title="Later" disabled={i === items.length - 1} onClick={() => move(i, 1)} className={arrow}><ArrowDown className="size-3" /></button>
            </fieldset>
          </li>
        );
      })}
    </ul>
  );
}
