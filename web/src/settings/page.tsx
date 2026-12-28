// Settings page, modeled on Zed's Settings Editor: page sidebar, search across every setting,
// User or This folder scope, one row per setting with Reset, and a link to the raw settings.json.
import { Copy, FileJson, Plug, Plus, RefreshCw, RotateCcw, Search, SquareTerminal, Trash2 } from "lucide-react";
import { IconButton } from "../components/icon-button";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { settingsPath } from "../api";
import { send } from "../engine";
import { cn } from "../lib/utils";
import { Button, Collapse, NumberField } from "../ui";
import { askFirst } from "../components/ask-first";
import { Dropdown } from "../components/dropdown";
import { ProviderIcon } from "../components/provider-icon";
import { Account } from "../components/sign-in";
import { folderName } from "../components/home";
import { BINDINGS, bindingKeys, keyStroke, setBinding, useKeybindings } from "./keybindings";
import { DEFAULTS, GLASS_PRESETS, PAGES, SETTINGS, SHORTCUTS, type CustomAgent, type PageId, type SettingDef } from "./schema";
import { StatusLineEditor } from "../components/status-line";
import { useVmuxSettings, type Scope } from "./store";

export interface McpConfig { command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; bearer?: string }
export interface McpServer { name: string; transport: string; target: string; scope: string; enabled?: boolean; config?: McpConfig }
export interface AgentInfo { name: string; command: string; installed: boolean; path: string; version: string; mcp: McpServer[] }
export interface AgentsInfo { agents: AgentInfo[]; npm: boolean }

const EXTRA_INDEX: { page: PageId; label: string; words: string }[] = [
  { page: "agents", label: "MCP servers", words: "mcp servers model context protocol add remove copy agents" },
  { page: "agents", label: "Custom agents", words: "custom agents add agent command arguments environment start in terminal" },
  { page: "agents", label: "Status line under the chat input", words: "status line chat input footer" },
  { page: "keybindings", label: "Keyboard shortcuts", words: "keybindings keyboard shortcuts keys hotkeys" },
  { page: "advanced", label: "Settings file (JSON)", words: "settings.json json raw file open reload" },
  { page: "advanced", label: "Reset all user settings", words: "reset all user settings defaults" },
];

export function SettingsPage({ page: initial, agentsInfo, pending, onAgentAction, onOpenFile, onRunAgent }: {
  page?: PageId; agentsInfo: AgentsInfo | null; pending: Record<string, string>;
  onAgentAction: (id: string, payload: Record<string, unknown>) => void;
  onOpenFile: (dir: string, file: string) => void;
  onRunAgent: (agent: CustomAgent) => void;
}) {
  const store = useVmuxSettings();
  const [page, setPage] = useState<PageId>(initial ?? "appearance");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("user");
  useEffect(() => { if (initial) setPage(initial); }, [initial]);
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => !q ? [] : SETTINGS.filter((s) =>
    `${s.label} ${s.description} ${s.section} ${s.key}`.toLowerCase().includes(q)), [q]);
  // Sections that are not schema rows (MCP, custom agents, status line, shortcuts, raw JSON) are searchable too.
  const pageHits = useMemo(() => !q ? [] : EXTRA_INDEX.filter((e) => e.words.includes(q)), [q]);
  const openFile = async () => {
    const path = await settingsPath(scope === "folder" ? store.folder : undefined);
    if (path) onOpenFile(path.replace(/[\\/][^\\/]+$/, ""), path);
  };

  return (
    // The container is a separate element because an element cannot match its own container query.
    <div className="@container flex min-h-0 flex-1 flex-col">
    <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
      <nav className="flex shrink-0 flex-col gap-1 border-b line p-3 @2xl:w-56 @2xl:border-r @2xl:border-b-0" aria-label="Settings pages">
        <label className="mb-2 flex items-center gap-2 rounded-md border line px-2">
          <Search className="size-4 text-muted-foreground" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search settings" aria-label="Search settings"
            className="h-8 min-w-0 flex-1 bg-transparent text-small outline-none placeholder:text-muted-foreground" />
        </label>
        <select value={page} onChange={(e) => { setPage(e.target.value as PageId); setQuery(""); }} aria-label="Settings page"
          className="mb-1 h-8 rounded-md border line bg-transparent px-2 text-small outline-none focus:border-primary @2xl:hidden">
          {PAGES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        {PAGES.map((p) => (
          <button key={p.id} onClick={() => { setPage(p.id); setQuery(""); }} aria-current={!q && page === p.id ? "page" : undefined}
            className={cn("interactive hidden rounded-md px-3 py-1.5 text-left text-body @2xl:block", !q && page === p.id ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
            {p.label}
          </button>
        ))}
        <span className="hidden flex-1 @2xl:block" />
        <button onClick={openFile} className="interactive flex items-center gap-2 rounded-md px-3 py-1.5 text-left text-small text-muted-foreground hover:bg-accent hover:text-foreground">
          <FileJson className="size-4" />Open settings.json
        </button>
      </nav>

      <div className="min-w-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6 @2xl:px-8">
          {store.problems.length > 0 && (
            <div role="alert" className="rounded-xl bg-destructive-bg px-4 py-3 text-small text-foreground">
              <p className="font-medium text-destructive">Some settings were not loaded</p>
              <ul className="list-disc pl-4">{store.problems.map((m) => <li key={m}>{m}</li>)}</ul>
            </div>
          )}
          {store.saveError && (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-destructive-bg px-4 py-3 text-small text-foreground">
              <p className="min-w-0 flex-1"><span className="font-medium text-destructive">Could not save {store.saveError.scope} settings.</span> {store.saveError.message} Your change is kept and not saved yet.</p>
              <Button onClick={store.retrySave}>Retry</Button>
            </div>
          )}
          <header className="flex flex-wrap items-start gap-4">
            <div className="min-w-0 flex-1 basis-48">
              <h1 className="text-heading font-semibold text-heading">{q ? `Results for "${query.trim()}"` : PAGES.find((p) => p.id === page)?.label}</h1>
              <p className="text-small text-muted-foreground">{q ? `${matches.length} ${matches.length === 1 ? "setting" : "settings"}${pageHits.length ? `, ${pageHits.length} ${pageHits.length === 1 ? "section" : "sections"}` : ""}` : PAGES.find((p) => p.id === page)?.description}</p>
            </div>
            <div className="segmented shrink-0" role="group" aria-label="Scope">
              {(["user", "folder"] as Scope[]).map((s) => (
                <button key={s} onClick={() => setScope(s)} aria-pressed={scope === s} disabled={s === "folder" && (!store.folder || !store.folderReady)}
                  title={s === "folder" ? (store.folder ? `Saved in ${folderName(store.folder)}\\.vmux\\settings.json` : "Open a folder first") : "Applies to every folder"}
                  className={cn("interactive rounded-sm px-3 py-1 text-small disabled:opacity-50", scope === s ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {s === "user" ? "User" : store.folder ? `Folder: ${folderName(store.folder)}` : "This folder"}
                </button>
              ))}
            </div>
          </header>

          {q ? (
            <>
              {pageHits.length > 0 && (
                <ul className="flex flex-col divide-y line rounded-xl border line">
                  {pageHits.map((h) => (
                    <li key={h.label}>
                      <button onClick={() => { setPage(h.page); setQuery(""); }} className="interactive flex w-full items-center gap-2 px-4 py-2 text-left text-body hover:bg-accent">
                        <span className="flex-1">{h.label}</span>
                        <span className="text-small text-muted-foreground">{PAGES.find((p) => p.id === h.page)?.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {!matches.length && !pageHits.length && <p className="text-small text-muted-foreground">Nothing matches. Clear the search to browse the pages, or edit settings.json under Advanced.</p>}
              {matches.length > 0 && <Sections defs={matches} scope={scope} showPage />}
            </>
          )
            : page === "keybindings" ? <Keybindings />
            : page === "advanced" ? <Advanced onOpenFile={openFile} />
            : (
              <>
                {page === "agents" && <AgentsSection info={agentsInfo} pending={pending} onAction={onAgentAction} onRunAgent={onRunAgent} />}
                <Sections defs={SETTINGS.filter((s) => s.page === page)} scope={scope} />
              </>
            )}
        </div>
      </div>
    </div>
    </div>
  );
}

function Sections({ defs, scope, showPage }: { defs: SettingDef[]; scope: Scope; showPage?: boolean }) {
  const groups = new Map<string, SettingDef[]>();
  for (const d of defs) {
    const name = showPage ? `${PAGES.find((p) => p.id === d.page)?.label}: ${d.section}` : d.section;
    groups.set(name, [...(groups.get(name) ?? []), d]);
  }
  return (
    <>
      {[...groups].map(([name, list]) => (
        <section key={name}>
          <h2 className="mb-1 text-small font-medium text-muted-foreground">{name}</h2>
          {name === "Liquid glass" && scope === "user" && <GlassPresets keys={list.map((d) => d.key)} />}
          <ul className="divide-y divide-[var(--surface-line)] rounded-xl border line">
            {list.map((d) => <SettingRow key={d.key} def={d} scope={scope} />)}
          </ul>
        </section>
      ))}
    </>
  );
}

function SettingRow({ def, scope }: { def: SettingDef; scope: Scope }) {
  const store = useVmuxSettings();
  const locked = scope === "folder" && def.userOnly;
  const own = scope === "folder" ? store.folderValues : store.user;
  // Each scope shows the value it edits; the effective folder override is only annotated.
  const value = def.key in own ? own[def.key] : scope === "folder" ? store.values[def.key] : DEFAULTS[def.key];
  const changed = def.key in own;
  const overridden = scope === "user" && def.key in store.folderValues;
  const set = (v: unknown) => store.set(def.key, v, scope);
  let control: ReactNode;
  const t = def.type;
  if (t.kind === "switch") control = <SettingSwitch label={def.label} checked={!!value} onChange={set} />;
  else if (t.kind === "select") control = <Dropdown label={def.label} side="bottom" align="end" width="w-56" value={String(value)} onChange={set} options={t.options} />;
  else if (t.kind === "number") control = (
    <span className="flex items-center gap-1">
      <NumberField label={def.label} min={t.min} max={t.max} step={t.step ?? 1} value={Number(value)} onChange={set} />
      {t.unit && <span className="text-tiny text-muted-foreground">{t.unit}</span>}
    </span>
  );
  else control = (
    <input value={String(value ?? "")} placeholder={t.placeholder} aria-label={def.label} onChange={(e) => set(e.target.value)}
      className="h-8 w-full min-w-0 max-w-full rounded-md border line bg-transparent px-2 text-small outline-none focus:border-primary" />
  );
  return (
    <li className={cn("flex flex-col gap-2 px-4 py-3 @xl:flex-row @xl:items-center @xl:gap-4", locked && "opacity-50")}>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-body font-medium">
          {def.label}
          {changed && <span className="size-1.5 rounded-full bg-primary" title="Changed from the default" />}
          {overridden && <span className="text-tiny font-normal text-review">Folder uses {String(store.folderValues[def.key])}</span>}
        </p>
        {def.description && <p className="text-small text-muted-foreground">{def.description}</p>}
        {locked && <p className="text-tiny text-muted-foreground">User setting only.</p>}
      </div>
      {changed && !locked && (
        <button onClick={() => store.reset(def.key, scope)} aria-label={`Reset ${def.label}`} title="Reset to default"
          className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><RotateCcw className="size-4" /></button>
      )}
      <fieldset disabled={locked} aria-label={def.label} className="m-0 min-w-0 border-0 p-0 @xl:w-64 @xl:shrink-0">{control}</fieldset>
    </li>
  );
}

/** Named switch for a settings row. The off track has a border so it stays visible on the card. */
function SettingSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={cn("interactive relative block h-5 w-9 shrink-0 rounded-xl border disabled:opacity-50", checked ? "border-primary bg-primary" : "border-muted-foreground bg-muted")}>
      <span aria-hidden className={cn("absolute top-px left-px size-4 rounded-xl transition-transform", checked ? "translate-x-4 bg-card" : "translate-x-0 bg-muted-foreground")} />
    </button>
  );
}

function GlassPresets({ keys }: { keys: string[] }) {
  const store = useVmuxSettings();
  const active = GLASS_PRESETS.find((p) => Object.entries(p.values).every(([k, v]) => store.get(k) === v));
  const isDefault = keys.every((k) => !(k in store.user));
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      {GLASS_PRESETS.map((p) => (
        <Button key={p.name} className={cn(active === p && "bg-accent ring-1 ring-[var(--surface-line)]")} title={p.description} aria-pressed={active === p}
          onClick={() => Object.entries(p.values).forEach(([k, v]) => store.set(k, v, "user"))}>{p.name}</Button>
      ))}
      <Button disabled={isDefault} onClick={() => keys.forEach((k) => store.reset(k, "user"))} title="Every Liquid glass setting back to its default">
        <RotateCcw aria-hidden className="size-3.5" /> Reset
      </Button>
    </div>
  );
}

function Keybindings() {
  const [q, setQ] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  useKeybindings();
  const list = BINDINGS.filter((s) => `${bindingKeys(s.id).join(" ")} ${s.action} ${s.where}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <section className="flex flex-col gap-2">
      <p className="text-small text-muted-foreground">Select Record, then press the new shortcut. Escape cancels. Workspace commands require an open workspace. In a terminal, shortcuts with Ctrl+Shift or Ctrl+Alt work and other keys go to the program.</p>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search shortcuts" aria-label="Search shortcuts"
        className="h-8 rounded-md border line bg-transparent px-2 text-small outline-none focus:border-ring" />
      <p role="status" className="text-small text-destructive">{message}</p>
      <div className="overflow-auto"><table className="w-full rounded-xl border line text-small">
        <thead><tr className="text-left text-tiny text-muted-foreground"><th className="px-4 py-2 font-medium">Action</th><th className="px-4 py-2 font-medium">Keys</th><th className="px-4 py-2 font-medium">Where</th><th className="px-4 py-2 font-medium">Edit</th></tr></thead>
        <tbody>{list.map((s) => <tr key={s.id} className="border-t line">
          <td className="px-4 py-2">{s.action}</td>
          <td className="px-4 py-2"><kbd className="rounded-sm bg-muted px-1 text-tiny">{bindingKeys(s.id).join(" / ")}</kbd></td>
          <td className="px-4 py-2 text-muted-foreground">{s.where}</td>
          <td className="px-4 py-2"><div className="flex gap-2">
            <button data-shortcut-recorder="" className="interactive rounded-md border line px-2 py-1 focus-visible:outline-ring"
              aria-label={`Record shortcut for ${s.action}`} onBlur={() => setRecording(null)}
              onClick={() => { setRecording(s.id); setMessage(""); }} onKeyDownCapture={(e) => {
                if (recording !== s.id) return;
                e.preventDefault(); e.stopPropagation();
                if (e.key === "Escape") { setRecording(null); return; }
                if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
                const error = setBinding(s.id, keyStroke(e.nativeEvent));
                setMessage(error || `Saved ${s.action}.`);
                if (!error) setRecording(null);
              }}>{recording === s.id ? "Press shortcut?" : "Record"}</button>
            <IconButton label={`Reset ${s.action}`} icon={RotateCcw} onClick={() => setMessage(setBinding(s.id) || `Reset ${s.action}.`)} />
          </div></td>
        </tr>)}</tbody>
      </table></div>
      <p className="text-tiny text-muted-foreground">Editor and composer shortcuts are controlled by their editors.</p>
      <ul className="text-tiny text-muted-foreground">{SHORTCUTS.filter((s) => ["Composer", "Markdown editor"].includes(s.where)).map((s) => <li key={s.action}>{s.action}: {s.keys} ({s.where})</li>)}</ul>
    </section>
  );
}

function Advanced({ onOpenFile }: { onOpenFile: () => void }) {
  const store = useVmuxSettings();
  return (
    <section className="flex flex-col divide-y divide-[var(--surface-line)] rounded-xl border line">
      <div className="flex flex-wrap items-center gap-4 px-4 py-3">
        <div className="min-w-0 flex-1 basis-48"><p className="text-body font-medium">Settings file</p><p className="text-small text-muted-foreground">Edit settings as JSON, including ones this page does not show.</p></div>
        <Button onClick={onOpenFile}>Open settings.json</Button>
      </div>
      <div className="flex flex-wrap items-center gap-4 px-4 py-3">
        <div className="min-w-0 flex-1 basis-48"><p className="text-body font-medium">Reload from disk</p><p className="text-small text-muted-foreground">Read settings.json again after editing it by hand. Waits while changes are still being saved.</p></div>
        <Button onClick={store.reload}><RefreshCw className="size-4" />Reload</Button>
      </div>
      <div className="flex items-center gap-4 px-4 py-3">
        <div className="flex-1"><p className="text-body font-medium">Reset all user settings</p><p className="text-small text-muted-foreground">Every setting goes back to its default. Folder settings stay.</p></div>
        <Button variant="danger" onClick={async () => { if (await askFirst({ title: "Reset every setting?", body: "All your user settings go back to their defaults.", action: "Reset", danger: true })) Object.keys(store.user).forEach((k) => store.reset(k, "user")); }}>Reset</Button>
      </div>
    </section>
  );
}

let actionId = 0;

/** Agents found on PATH are listed automatically. Any other agent is configured by hand: command, arguments, environment. */
function AgentsSection({ info, pending, onAction, onRunAgent }: {
  info: AgentsInfo | null; pending: Record<string, string>;
  onAction: (id: string, payload: Record<string, unknown>) => void; onRunAgent: (agent: CustomAgent) => void;
}) {
  const store = useVmuxSettings();
  const raw = store.get<unknown>("agents.custom");
  const custom = Array.isArray(raw) ? (raw as CustomAgent[]).filter((a) => a && typeof a === "object" && typeof a.id === "string") : [];
  const setCustom = (list: CustomAgent[]) => store.set("agents.custom", list, "user");
  const [adding, setAdding] = useState(false);
  const [removed, setRemoved] = useState<{ agent: CustomAgent; at: number } | null>(null);
  const addButton = useRef<HTMLSpanElement>(null);
  const closeForm = () => { setAdding(false); addButton.current?.querySelector("button")?.focus(); };
  const remove = (a: CustomAgent) => { setRemoved({ agent: a, at: custom.findIndex((x) => x.id === a.id) }); setCustom(custom.filter((x) => x.id !== a.id)); };
  const undo = () => { if (!removed) return; const list = [...custom]; list.splice(Math.min(removed.at, list.length), 0, removed.agent); setCustom(list); setRemoved(null); };
  useEffect(() => { send({ op: "agents", folder: store.folder }); }, [store.folder]);
  const act = (agent: string, payload: Record<string, unknown>) => onAction(`ag${++actionId}`, { agent, folder: store.folder, ...payload });
  const busy = (agent: string, key: string) => Object.values(pending).includes(`${agent}:${key}`);
  return (
    <>
      <section>
        <div className="mb-1 flex items-center">
          <h2 className="flex-1 text-small font-medium text-muted-foreground">Installed agents</h2>
          <Button variant="ghost" onClick={() => send({ op: "agents", folder: store.folder })}><RefreshCw className="size-4" />Check again</Button>
        </div>
        {!info && <p className="text-small text-muted-foreground">Looking for agent CLIs on PATH…</p>}
        <h3 className="mb-1 mt-2 text-small font-medium text-muted-foreground">Accounts</h3>
        {["Claude Code", "Codex"].map((p) => <Account key={p} provider={p} />)}
        <div className="flex flex-col gap-3">
          {info?.agents.filter((a) => a.installed).map((a) => (
            <InstalledAgent key={a.name} agent={a} busy={(k) => busy(a.name, k)} act={(p) => act(a.name, p)}
              others={info.agents.filter((o) => o.installed && o.name !== a.name)}
              copy={(to, s) => act(to, { action: "add_mcp", key: `copy:${s.name}`, name: s.name, scope: "user", ...s.config })}
              copying={(to, name) => busy(to, `copy:${name}`)} />
          ))}
          {info && !info.agents.some((a) => a.installed) && <p className="text-small text-muted-foreground">No supported agent CLI found on PATH. Vmux checks for claude and codex.</p>}
        </div>
      </section>

      <section>
        <h2 className="mb-1 text-small font-medium text-muted-foreground">Status line under the chat input</h2>
        <div className="rounded-xl border line p-2"><StatusLineEditor /></div>
      </section>

      <section>
        <div className="mb-1 flex items-center">
          <h2 className="flex-1 text-small font-medium text-muted-foreground">Custom agents</h2>
          <span ref={addButton}><Button variant="ghost" onClick={() => setAdding((v) => !v)}><Plus className="size-4" />Add agent</Button></span>
        </div>
        <Collapse open={adding}>
          <div inert={!adding}><CustomAgentForm onSave={(a) => { setCustom([...custom, a]); closeForm(); }} onCancel={closeForm} /></div>
        </Collapse>
        {removed && (
          <div role="status" className="mb-2 flex items-center gap-2 text-small text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">Removed {removed.agent.name}.</span>
            <Button variant="ghost" onClick={undo}>Undo</Button>
          </div>
        )}
        {custom.length ? (
          <ul className="divide-y divide-[var(--surface-line)] rounded-xl border line">
            {custom.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-4 py-3">
                <SquareTerminal className="size-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium">{a.name}</p>
                  <p className="truncate font-mono text-tiny text-muted-foreground">{[a.command, a.args].filter(Boolean).join(" ")}</p>
                </div>
                <Button onClick={() => onRunAgent(a)}>Start in terminal</Button>
                <button aria-label={`Remove ${a.name}`} onClick={() => remove(a)}
                  className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-destructive"><Trash2 className="size-4" /></button>
              </li>
            ))}
          </ul>
        ) : !adding && <p className="text-small text-muted-foreground">Add any other agent CLI by its command. It runs in a terminal tab in the open folder.</p>}
      </section>
    </>
  );
}

/** Why a server cannot be copied to `to` through its CLI, or "". */
function cannotCopy(s: McpServer, to: string) {
  const c = s.config;
  if (!c || (!c.url && !c.command)) return "Not enough details to copy this server.";
  if (c.bearer) return `Uses the bearer token variable ${c.bearer}. Add it to ${to} by hand.`;
  if (to === "Codex" && c.headers && Object.keys(c.headers).length) return "Has headers, which codex mcp add cannot set.";
  return "";
}

function InstalledAgent({ agent, busy, act, others, copy, copying }: {
  agent: AgentInfo; busy: (key: string) => boolean; act: (payload: Record<string, unknown>) => void;
  others: AgentInfo[]; copy: (to: string, server: McpServer) => void; copying: (to: string, name: string) => boolean;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="rounded-xl border line">
      <div className="flex items-center gap-3 border-b line px-4 py-3">
        <ProviderIcon provider={agent.name} className="size-5" />
        <div className="min-w-0 flex-1">
          <p className="text-body font-semibold">{agent.name}</p>
          <p className="truncate text-tiny text-muted-foreground" title={agent.path}>{agent.version || "Installed"}, {agent.path}</p>
        </div>
      </div>
      <div className="px-4 py-3">
        <div className="mb-1 flex items-center gap-2">
          <Plug className="size-4 text-muted-foreground" />
          <p className="flex-1 text-small font-medium">MCP servers</p>
          <Button variant="ghost" onClick={() => setAdding((v) => !v)}><Plus className="size-4" />Add server</Button>
        </div>
        <Collapse open={adding}>
          <div inert={!adding}><AddServer claude={agent.name === "Claude Code"} busy={busy("add")} onAdd={(p) => { act({ action: "add_mcp", key: "add", ...p }); }} /></div>
        </Collapse>
        {agent.mcp.length ? (
          <ul>
            {agent.mcp.map((s) => (
              <li key={`${s.scope}:${s.name}`} className="group flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent">
                <span className={cn("size-2 shrink-0 rounded-full", s.enabled === false ? "bg-muted-foreground" : "bg-active")} aria-hidden />
                <span className="text-small font-medium">{s.name}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-tiny text-muted-foreground" title={s.target}>{s.target}</span>
                <span className="rounded-sm bg-muted px-1.5 text-tiny text-muted-foreground">{s.transport}</span>
                <span className="rounded-sm bg-muted px-1.5 text-tiny text-muted-foreground">{s.scope}</span>
                {others.filter((o) => !o.mcp.some((m) => m.name === s.name)).map((o) => {
                  const why = cannotCopy(s, o.name);
                  return (
                    <button key={o.name} type="button" disabled={!!why || copying(o.name, s.name)} onClick={() => copy(o.name, s)}
                      aria-label={`Copy ${s.name} to ${o.name}`} title={why || `Add ${s.name} to ${o.name} for all folders`}
                      className="interactive flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-tiny text-muted-foreground enabled:hover:bg-background enabled:hover:text-foreground disabled:opacity-40">
                      <Copy className="size-3" />{copying(o.name, s.name) ? "Copying…" : `Copy to ${o.name}`}
                    </button>
                  );
                })}
                <button aria-label={`Remove ${s.name}`} disabled={busy(`rm:${s.name}`)}
                  onClick={async () => { if (await askFirst({ title: `Remove ${s.name}?`, body: `The MCP server is removed from ${agent.name} (${s.scope} scope).`, action: "Remove", danger: true })) act({ action: "remove_mcp", key: `rm:${s.name}`, name: s.name, scope: s.scope }); }}
                  className="interactive rounded-sm p-1 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100"><Trash2 className="size-4" /></button>
              </li>
            ))}
          </ul>
        ) : <p className="px-2 text-small text-muted-foreground">No MCP servers configured.</p>}
      </div>
    </div>
  );
}

const field = "h-8 rounded-md border line bg-transparent px-2 text-small outline-none focus:border-primary";

function AddServer({ claude, busy, onAdd }: { claude: boolean; busy: boolean; onAdd: (payload: Record<string, unknown>) => void }) {
  const [kind, setKind] = useState("stdio");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [scope, setScope] = useState("user");
  const nameOk = /^[\w.-]+$/.test(name);
  const urlOk = kind !== "http" || /^https?:\/\/\S+$/i.test(target.trim());
  const valid = nameOk && !!target.trim() && urlOk;
  const nameHint = name && !nameOk ? "Use letters, numbers, dot, dash or underscore. No spaces." : "";
  const targetHint = kind === "http" && target.trim() && !urlOk ? "Enter a full URL starting with http:// or https://." : "";
  const submit = () => {
    if (!valid) return;
    if (kind === "http") onAdd({ name, url: target.trim(), scope });
    else {
      const [command, ...args] = (target.trim().match(/"[^"]*"|\S+/g) ?? []).map((p) => p.replace(/^"|"$/g, ""));
      onAdd({ name, command, args, scope });
    }

  };
  return (
    <div className="mb-2 flex flex-col gap-2 rounded-lg bg-muted p-3">
      <div className="flex gap-2">
        <Dropdown label="Server type" side="bottom" align="start" width="w-56" value={kind} onChange={setKind}
          options={[{ value: "stdio", label: "Local command" }, { value: "http", label: "Remote URL" }]} />
        {claude && <Dropdown label="Scope" side="bottom" align="start" width="w-64" value={scope} onChange={setScope}
          options={[{ value: "user", label: "All folders" }, { value: "local", label: "This folder, only me" }, { value: "project", label: "This folder, shared (.mcp.json)" }]} />}
      </div>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, for example github" aria-label="Server name"
        aria-invalid={!!nameHint} aria-describedby={nameHint ? "mcp-name-hint" : undefined} className={field} />
      {nameHint && <p id="mcp-name-hint" className="text-tiny text-destructive">{nameHint}</p>}
      <input value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} aria-label={kind === "http" ? "Server URL" : "Command"}
        aria-invalid={!!targetHint} aria-describedby={targetHint ? "mcp-target-hint" : undefined}
        placeholder={kind === "http" ? "https://example.com/mcp" : "npx -y @modelcontextprotocol/server-filesystem C:\\work"} className={cn(field, "font-mono")} />
      {targetHint && <p id="mcp-target-hint" className="text-tiny text-destructive">{targetHint}</p>}
      <div className="flex justify-end"><Button variant="primary" disabled={!valid || busy} onClick={submit}>{busy ? "Adding…" : "Add server"}</Button></div>
    </div>
  );
}

function CustomAgentForm({ onSave, onCancel }: { onSave: (a: CustomAgent) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const valid = name.trim() && command.trim();
  return (
    <div className="mb-2 flex flex-col gap-2 rounded-lg bg-muted p-3">
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, for example Gemini CLI" aria-label="Agent name" className={field} />
      <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="Command, for example gemini" aria-label="Command" className={cn(field, "font-mono")} />
      <input value={args} onChange={(e) => setArgs(e.target.value)} placeholder="Arguments (optional)" aria-label="Arguments" className={cn(field, "font-mono")} />
      <textarea value={env} onChange={(e) => setEnv(e.target.value)} rows={2} placeholder={"Environment, one per line (optional)\nNAME=value"} aria-label="Environment"
        className="rounded-md border line bg-transparent px-2 py-1 font-mono text-small outline-none focus:border-primary" />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={!valid}
          onClick={() => onSave({ id: `c${Date.now().toString(36)}`, name: name.trim(), command: command.trim(), args: args.trim(), env: env.trim() })}>Save agent</Button>
      </div>
    </div>
  );
}
