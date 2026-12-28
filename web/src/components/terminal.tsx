// Integrated terminal: xterm.js on top of a real pseudo-console from the Rust shell.
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { ArrowDown, ArrowUp, ChevronDown, Columns2, Ellipsis, Maximize2, Minimize2, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { onTerm, shellProfiles, termClose, termOpen, termResize, termWrite } from "../api";
import { cn } from "../lib/utils";
import { newSurface } from "../layout";
import { startDrag } from "./drag";
import { openMenu, openMenuAt, openNextMenu, type MenuItem } from "./context-menu";
import { loadTasks } from "./tasks";
import { useVmuxSettings } from "../settings/store";
import { jumpTo } from "./file-state";
import { commandForChat, Commands, describeResult, windowsFolder } from "./terminal-commands";
import { terminalLinks, terminalMatches, terminalText, type TerminalMatch } from "./terminal-tools";

// Random start: every window shares one list of shells in the Rust side, so IDs must not repeat.
let nextId = 1 + Math.floor(Math.random() * 2_000_000_000);

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// ANSI palettes. Dark: Campbell, the Windows Terminal default. Light: the same hues, darkened until they
// read on a light surface (no approved ANSI tokens exist yet, so these are the only hardcoded colors here).
const ANSI_DARK = {
  black: "#0C0C0C", red: "#C50F1F", green: "#13A10E", yellow: "#C19C00", blue: "#0037DA", magenta: "#881798", cyan: "#3A96DD", white: "#CCCCCC",
  brightBlack: "#767676", brightRed: "#E74856", brightGreen: "#16C60C", brightYellow: "#F9F1A5", brightBlue: "#3B78FF", brightMagenta: "#B4009E", brightCyan: "#61D6D6", brightWhite: "#F2F2F2",
};
const ANSI_LIGHT = {
  black: "#0C0C0C", red: "#C50F1F", green: "#0B6A0B", yellow: "#7A5C00", blue: "#0037DA", magenta: "#881798", cyan: "#0B6E8A", white: "#6B6B6B",
  brightBlack: "#5A5A5A", brightRed: "#B3202E", brightGreen: "#0F6B0F", brightYellow: "#6B5200", brightBlue: "#1E4FD0", brightMagenta: "#9B0A86", brightCyan: "#0E6B6B", brightWhite: "#3C3C3C",
};

/** xterm theme from the current surface tokens and mode. */
function termTheme() {
  const bg = cssVar("--card") || cssVar("--background");
  const light = document.documentElement.dataset.mode !== "dark";
  return {
    background: document.documentElement.dataset.theme === "glass" && /^#[0-9a-f]{6}$/i.test(bg) ? `${bg}00` : bg, foreground: cssVar("--foreground"), cursor: cssVar("--foreground"), cursorAccent: bg,
    selectionBackground: cssVar("--accent"),
    ...(light ? ANSI_LIGHT : ANSI_DARK),
  };
}

export interface TerminalAlert { title: string; body: string }

/** Desktop-notification escape sequences that shells and agents print: OSC 9 (iTerm2/ConEmu), OSC 777 (rxvt), OSC 99 (kitty). */
export function parseOsc(code: number, data: string): TerminalAlert | null {
  if (code === 9) {
    if (/^\d+;/.test(data)) return null; // ConEmu progress and other numbered subcommands, not a message.
    return { title: "Terminal", body: data };
  }
  if (code === 777) {
    const [kind, title = "Terminal", ...body] = data.split(";");
    return kind === "notify" ? { title, body: body.join(";") } : null;
  }
  if (code === 99) {
    const split = data.indexOf(";");
    const meta = split >= 0 ? data.slice(0, split) : "";
    const payload = split >= 0 ? data.slice(split + 1) : data;
    if (!payload) return null;
    return /(^|:)p=body/.test(meta) ? { title: "Terminal", body: payload } : { title: payload, body: "" };
  }
  return null;
}

// Live shells by key. A terminal outlives its component for a moment, so moving it to another pane,
// the panel or the editor area puts the same shell in the new place instead of starting another.
interface Live {
  term: Terminal; fit: FitAddon; el: HTMLDivElement; timer?: ReturnType<typeof setTimeout>;
  alert?: (alert: TerminalAlert) => void; exited?: boolean; onExit?: () => void; copyOnSelect: boolean; dispose: () => void;
  find?: () => void;
  commands: Commands; notifyAfter: number; run: (text: string) => void;
}
const live = new Map<string, Live>();
// Mode or theme change (including OS dark mode): every live terminal takes the new colors, keeping its output.
if (typeof document !== "undefined") {
  new MutationObserver(() => {
    const theme = termTheme();
    live.forEach((s) => { s.term.options.theme = theme; });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode", "data-theme"] });
}
/** Files dragged from the tree (file-tree.tsx). */
const TREE_PATHS = "application/x-vmux-paths";
const newKey = () => `t${Date.now().toString(36)}-${nextId++}`;

function startShell(key: string, host: HTMLElement, cwd: string, values: Record<string, unknown>, startup?: string, program?: string): Live {
  const pty = nextId++;
  const el = document.createElement("div");
  el.style.height = "100%";
  host.append(el);
  const term = new Terminal({
    ...termOptions(values),
    windowsPty: { backend: "conpty" },
    theme: termTheme(), allowTransparency: true,
    allowProposedApi: true, // Decorations, for the marks beside commands.
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  // Same renderer as VS Code: draws block and line characters without gaps. Falls back to the DOM renderer.
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    term.loadAddon(gl);
  } catch { /* no WebGL */ }
  fit.fit();
  const commands = new Commands(term, cwd, {
    ready: () => { if (first) { const text = first; first = undefined; termWrite(pty, `${text}\r`); } },
    mark: (command, x, y) => openMenuAt(x, y, commandMenu(shell, command)),
    finished: (command) => {
      const least = Number(shell.notifyAfter) * 1000;
      if (least && command.ended! - command.started! >= least) shell.alert?.({ title: command.text.split("\n")[0].slice(0, 80) || "Terminal", body: describeResult(command) });
    },
  });
  // Typed once the shell shows its first prompt; a shell without marks gets it after a moment.
  let first = startup;
  const started = Date.now();
  const stop = onTerm(pty, (text) => term.write(text), (code) => {
    // Like VS Code, the tab closes with its shell. A shell that fails at once stays, so its message can be read.
    if (code !== 0 && Date.now() - started < 3000) { term.write(`\r\n[Process ended with code ${code}]\r\n`); return; }
    shell.exited = true;
    shell.onExit?.();
  });
  const marks = values["terminal.shellIntegration"] !== false;
  termOpen(pty, cwd, term.cols, term.rows, program || String(values["terminal.shell"] ?? ""), marks).then(() => {
    setTimeout(() => { if (first) { termWrite(pty, `${first}\r`); first = undefined; } }, marks ? 5000 : 0);
  }).catch((e) => term.write(`Could not start terminal: ${e}\r\n`));
  const shell: Live = {
    term, fit, el, copyOnSelect: false, commands, notifyAfter: 0,
    run: (text) => { term.focus(); term.scrollToBottom(); term.paste(text); termWrite(pty, "\r").catch(() => {}); },
    dispose: () => { live.delete(key); stop(); links.dispose(); term.dispose(); el.remove(); termClose(pty); },
  };
  const openLink = (link: { url?: string; path?: string; line?: number; column?: number }) => {
    if (link.url) window.dispatchEvent(new CustomEvent("wmux:open-browser", { detail: { url: link.url, folder: cwd } }));
    else if (link.path) {
      window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: link.path }));
      jumpTo(link.path, link);
    }
  };
  term.options.linkHandler = { activate: (_e, text) => { if (/^https?:\/\//i.test(text)) openLink({ url: text }); } };
  const links = term.registerLinkProvider({ provideLinks: (row, done) => done(terminalLinks(terminalText(term, row - 1), commands.folderAt(row - 1)).map((link) => ({
    text: link.text,
    range: { start: { x: link.start.x + 1, y: link.start.y + 1 }, end: { x: link.end.x + link.end.width, y: link.end.y + 1 } },
    activate: () => openLink(link),
  }))) });
  for (const code of [9, 99, 777]) term.parser.registerOscHandler(code, (data) => {
    if (code === 9 && data.startsWith("9;")) { commands.folder = windowsFolder(data.slice(2)) ?? commands.folder; return true; }
    const alert = parseOsc(code, data);
    if (alert) shell.alert?.(alert);
    return true;
  });
  term.onSelectionChange(() => {
    if (shell.copyOnSelect && term.hasSelection()) navigator.clipboard.writeText(term.getSelection()).catch(() => {});
  });
  // One press or click pastes once. Reading the clipboard can take a moment, and pastes asked for meanwhile would all land
  // together when it answers, so they are dropped.
  let pasting = false;
  const paste = (empty?: () => void) => {
    if (pasting) return;
    pasting = true;
    navigator.clipboard.readText().then((text) => { if (text) term.paste(text); else empty?.(); }, () => empty?.()).finally(() => { pasting = false; });
  };
  // Windows Terminal keys: Ctrl+C copies only with a selection, else it reaches the program (stops a server).
  // Ctrl+V / Ctrl+Shift+V paste text. Alt+V and Ctrl+V with an image go to the program, which reads the clipboard image itself.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    const k = e.key.toLowerCase();
    // A running program gets these keys; at the prompt they move between commands.
    if (e.ctrlKey && !e.altKey && !e.shiftKey && (k === "arrowup" || k === "arrowdown") && !commands.running && commands.jump(k === "arrowup" ? -1 : 1)) { e.preventDefault(); return false; }
    if (e.ctrlKey && !e.altKey && !e.shiftKey && k === "f") { e.preventDefault(); shell.find?.(); return false; }
    if (e.ctrlKey && !e.altKey && k === "c" && (e.shiftKey || term.hasSelection())) {
      if (term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()).catch(() => {}); term.clearSelection(); }
      e.preventDefault(); return false;
    }
    if (e.ctrlKey && !e.altKey && k === "v") {
      e.preventDefault();
      if (!e.repeat) paste(() => { termWrite(pty, "").catch(() => {}); });
      return false;
    }
    return true;
  });
  // A program that follows the mouse would get the right-click too and could paste on its own.
  el.addEventListener("mousedown", (e) => { if (e.button === 2) e.stopPropagation(); }, true);
  // Right-click: copy the selection, or paste.
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault(); e.stopPropagation();
    if (term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()).catch(() => {}); term.clearSelection(); }
    else paste();
  });
  term.onBell(() => shell.alert?.({ title: "Terminal", body: "Bell" }));
  term.onData((data) => { commands.point(); termWrite(pty, data).catch(() => {}); });
  term.onResize(({ cols, rows }) => { termResize(pty, cols, rows).catch(() => {}); });
  live.set(key, shell);
  return shell;
}

const toChat = (text: string) => window.dispatchEvent(new CustomEvent("wmux:add-to-chat", { detail: { text } }));
const copy = (text: string) => { navigator.clipboard.writeText(text).catch(() => {}); };
/** What can be done with a finished command; the last one when none is given. */
function commandMenu(shell: Live | undefined, command = shell?.commands.last): MenuItem[] {
  const last = command === shell?.commands.last ? "Last " : "", none = !command;
  return [
    { label: `Add ${last}Output to Chat`, disabled: none, run: () => toChat(commandForChat(command!, shell!.commands.outputOf(command!))) },
    { label: `Copy ${last}Output`, disabled: none, run: () => copy(shell!.commands.outputOf(command!)) },
    { label: `Copy ${last}Command`, disabled: none, run: () => copy(command!.text) },
    { label: `Run ${last}Command Again`, disabled: none || !!shell?.commands.running, run: () => shell!.run(command!.text) },
  ];
}
/** The terminal used last, for commands from the palette. */
let used = "";
if (typeof window !== "undefined") window.addEventListener("wmux:terminal-command", (e) => {
  const shell = live.get(used) ?? [...live.values()].at(-1), name = (e as CustomEvent<string>).detail;
  if (!shell) return;
  if (name === "selection") { if (shell.term.hasSelection()) toChat(selectionForChat(shell)); }
  else commandMenu(shell).filter((item) => typeof item === "object" && !item.disabled && item.label === name).forEach((item) => { if (typeof item === "object") item.run?.(); });
});
const selectionForChat = (shell: Live) => commandForChat({ text: "(selected text)", folder: shell.commands.folder }, shell.term.getSelection());

/** Ends every shell of this window, before it closes. */
export const closeShells = () => [...live.values()].forEach((s) => s.dispose());

export function TerminalView({ id, cwd, active, focused = true, shell: program, onAlert, onExit, startup }: { id: string; cwd: string; active: boolean; focused?: boolean; shell?: string; onAlert?: (alert: TerminalAlert) => void; onExit?: () => void; startup?: string }) {
  const prefs = useVmuxSettings();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const host = useRef<HTMLDivElement>(null);
  const alertRef = useRef(onAlert);
  alertRef.current = onAlert;
  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  const shellRef = useRef<Live>(null);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<TerminalMatch[]>([]);
  const [matchIndex, setMatchIndex] = useState(-1);
  const searchInput = useRef<HTMLInputElement>(null);
  const matchesRef = useRef<TerminalMatch[]>([]);
  const matchIndexRef = useRef(-1);
  const selectMatch = (list: TerminalMatch[], index: number) => {
    const term = shellRef.current?.term;
    matchesRef.current = list; matchIndexRef.current = index;
    setMatches(list); setMatchIndex(index);
    if (!term) return;
    const match = list[index];
    if (!match) { term.clearSelection(); return; }
    const shell = shellRef.current!;
    const copying = shell.copyOnSelect;
    shell.copyOnSelect = false;
    term.select(match.start.x, match.start.y, (match.end.y - match.start.y) * term.cols + match.end.x + match.end.width - match.start.x);
    shell.copyOnSelect = copying;
    term.scrollToLine(match.start.y);
  };
  const closeFind = () => { setFinding(false); shellRef.current?.term.clearSelection(); shellRef.current?.term.focus(); };
  const navigate = (direction: number) => {
    const list = matchesRef.current;
    if (list.length) selectMatch(list, (matchIndexRef.current + direction + list.length) % list.length);
  };
  useEffect(() => {
    const at = host.current!;
    const known = live.get(id);
    if (known) { clearTimeout(known.timer); at.append(known.el); }
    const shell = known ?? startShell(id, at, cwd, prefsRef.current.values, startup, program);
    const alert = (a: TerminalAlert) => alertRef.current?.(a);
    shell.alert = alert;
    shell.onExit = () => exitRef.current?.();
    shell.find = () => { setFinding(true); requestAnimationFrame(() => { searchInput.current?.focus(); searchInput.current?.select(); }); };
    if (shell.exited) shell.onExit();
    shell.copyOnSelect = !!prefsRef.current.values["terminal.copyOnSelect"];
    shell.notifyAfter = Number(prefsRef.current.values["terminal.notifyAfter"]) || 0;
    shellRef.current = shell;
    const observer = new ResizeObserver(() => { if (at.offsetWidth) shell.fit.fit(); });
    observer.observe(at);
    return () => {
      observer.disconnect();
      shellRef.current = null;
      // Another view may already show this shell; only the last one to let go ends it.
      if (shell.alert === alert) { shell.alert = undefined; shell.onExit = undefined; shell.find = undefined; clearTimeout(shell.timer); shell.timer = setTimeout(shell.dispose, 1000); }
    };
  }, [id]);
  // Settings changes apply to open terminals at once.
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    Object.assign(shell.term.options, termOptions(prefs.values));
    shell.copyOnSelect = !!prefs.values["terminal.copyOnSelect"];
    shell.notifyAfter = Number(prefs.values["terminal.notifyAfter"]) || 0;
    requestAnimationFrame(() => { if (host.current?.offsetWidth) shellRef.current?.fit.fit(); });
  }, [prefs.values]);
  useEffect(() => {
    if (active) requestAnimationFrame(() => { shellRef.current?.fit.fit(); if (focused) shellRef.current?.term.focus(); });
  }, [active, focused]);
  useEffect(() => {
    const term = shellRef.current?.term;
    if (!finding || !term) return;
    const refresh = () => {
      const list = query ? terminalMatches(terminalText(term), query) : [];
      const previous = matchesRef.current[matchIndexRef.current];
      const index = previous ? list.findIndex((m) => m.start.x === previous.start.x && m.start.y === previous.start.y) : -1;
      selectMatch(list, list.length ? Math.max(0, index) : -1);
    };
    refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => { if (!timer) timer = setTimeout(() => { timer = undefined; refresh(); }, 100); };
    const output = term.onWriteParsed(schedule), resize = term.onResize(schedule);
    return () => { clearTimeout(timer); output.dispose(); resize.dispose(); };
  }, [finding, query, id]);
  const searchTool = "interactive rounded-md p-1 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";
  return <div className={cn("flex h-full min-h-0 flex-col", !active && "hidden")}
    onKeyDownCapture={(e) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); e.stopPropagation(); shellRef.current?.find?.(); }
      if (finding && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
    }}>
    {finding && <div role="search" aria-label="Find in terminal" className="flex flex-wrap items-center gap-2 rounded-md bg-card p-2 text-small text-foreground">
      <input ref={searchInput} aria-label="Find in terminal" value={query} onChange={(e) => { matchIndexRef.current = -1; setQuery(e.target.value); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); navigate(e.shiftKey ? -1 : 1); } }}
        className="min-w-0 flex-1 rounded-md border line bg-card p-2 outline-none focus:border-ring" />
      <span role="status">{query ? matches.length ? `${matchIndex + 1} of ${matches.length}` : "No results" : "Enter search text"}</span>
      <button aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!matches.length} onClick={() => navigate(-1)} className={searchTool}><ArrowUp className="size-4" /></button>
      <button aria-label="Next match" title="Next match (Enter)" disabled={!matches.length} onClick={() => navigate(1)} className={searchTool}><ArrowDown className="size-4" /></button>
      <button aria-label="Close terminal search" title="Close (Escape)" onClick={closeFind} className={searchTool}><X className="size-4" /></button>
    </div>}
    <div ref={host} onMouseDown={() => shellRef.current?.term.focus()} onFocus={() => { used = id; }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes(TREE_PATHS)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; } }}
      onDrop={(e) => {
        const data = e.dataTransfer.getData(TREE_PATHS), shell = shellRef.current;
        if (!data || !shell) return;
        e.preventDefault(); e.stopPropagation();
        // Git Bash reads a bare backslash as an escape, so anything but a plain path is quoted.
        const bash = /bash/i.test(program || String(prefs.values["terminal.shell"] ?? ""));
        shell.term.paste((JSON.parse(data) as { paths: string[] }).paths.map((path) => (bash || !/^[\w:\\.-]+$/.test(path) ? `"${path}"` : path)).join(" ") + " ");
        shell.term.focus();
      }} className="terminal-host min-h-0 flex-1 p-2" />
  </div>;
}

/** What a terminal runs: a shell program, and a command typed into it once. Empty fields mean the default shell. */
export interface Profile { name?: string; shell?: string; startup?: string; folder?: string }
interface Entry extends Profile { key: string }
export interface PanelRequest { kind: "new" | "split" | "next" | "previous"; n: number }

const shellName = (path: string) => {
  const file = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return !file || /^(pwsh|powershell)/.test(file) ? "PowerShell" : file.startsWith("bash") ? "Git Bash" : file.startsWith("cmd") ? "Command Prompt" : file.replace(/\.exe$/, "");
};

/** The terminal panel: tabs, each holding one terminal or several side by side. adopt is a terminal moved here from the editor area. */
export function TerminalPanel({ cwd, onClose, active = true, onAlert, actions, where, adopt, request, maximized, onMaximize, onToEditor, onDragged, onWindow, onSettings, onConfigureTasks, onError }: {
  cwd: string; onClose: () => void; active?: boolean; onAlert?: (alert: TerminalAlert) => void; actions?: React.ReactNode;
  /** The line that names the folder and branch the current terminal works in. */
  where?: (folder: string, open: (folder: string) => void) => React.ReactNode;
  adopt?: Entry[]; request?: PanelRequest; maximized: boolean; onMaximize: () => void;
  /** Moves a terminal to the editor area, or opens a new one when no entry is given. */
  onToEditor: (entry?: Entry) => void;
  /** Terminals were dragged from here into a pane. */
  onDragged: (entries: Entry[]) => void; onWindow: () => void; onSettings: () => void; onConfigureTasks: () => void; onError: (text: string) => void;
}) {
  const prefs = useVmuxSettings();
  const [groups, setGroups] = useState<Entry[][]>(() => (adopt?.length ? adopt.map((t) => [t]) : [[{ key: newKey(), folder: cwd }]]));
  const [current, setCurrent] = useState(() => groups[0][0].key);
  const add = (profile: Profile = {}) => { const entry = { ...profile, folder: profile.folder ?? cwd, key: newKey() }; setGroups((g) => [...g, [entry]]); setCurrent(entry.key); };
  const split = (profile?: Profile) => {
    const from = groups.flat().find((t) => t.key === current);
    if (!from) { add(profile); return; }
    // A plain split repeats the shell, not the command it was started with.
    const entry = { ...(profile ?? { name: from.startup ? undefined : from.name, shell: from.shell }), folder: profile?.folder ?? live.get(current)?.commands.folder ?? cwd, key: newKey() };
    setGroups((g) => g.map((list) => (list.some((t) => t.key === current) ? [...list, entry] : list)));
    setCurrent(entry.key);
  };
  useEffect(() => {
    if (!adopt?.length) return;
    setGroups((g) => [...g, ...adopt.filter((a) => !g.flat().some((t) => t.key === a.key)).map((t) => [t])]);
    setCurrent(adopt[adopt.length - 1].key);
  }, [adopt?.map((t) => t.key).join()]);
  // Every terminal was closed or moved out: start a fresh one when the panel opens again.
  const handled = useRef(request?.n);
  useEffect(() => {
    const asked = request && request.n !== handled.current ? request.kind : null;
    handled.current = request?.n;
    if (active && !groups.length) add();
    else if (asked === "new") add();
    else if (asked === "split") split();
    else if (asked) {
      const all = groups.flat(), at = all.findIndex((t) => t.key === current);
      setCurrent(all[(at + (asked === "next" ? 1 : -1) + all.length) % all.length].key);
    }
  }, [active, groups.length, request?.n]);
  const drop = (keys: string[]) => {
    const rest = groups.map((list) => list.filter((t) => !keys.includes(t.key))).filter((list) => list.length);
    const home = groups.find((list) => list.some((t) => keys.includes(t.key)));
    setGroups(rest);
    if (keys.includes(current)) setCurrent((home?.find((t) => !keys.includes(t.key)) ?? rest[rest.length - 1]?.[0])?.key ?? "");
    // A shell can also end while the panel is hidden.
    if (!rest.length && active) onClose();
  };
  const toEditor = (key: string) => { const entry = groups.flat().find((t) => t.key === key); if (entry) { drop([key]); onToEditor(entry); } };
  const defaultShell = String(prefs.values["terminal.shell"] ?? "");
  const nameOf = (t: Entry) => t.name ?? shellName(t.shell ?? defaultShell);

  const openProfiles = async (e: React.MouseEvent) => {
    const at = { ...e, clientX: e.clientX, clientY: e.clientY, preventDefault() {}, stopPropagation() {} } as React.MouseEvent;
    const shells = await shellProfiles().catch(() => []);
    const profiles: Profile[] = shells.map((p) => ({ name: p.name, shell: p.path }));
    const agents: Profile[] = [{ name: "Claude Code", startup: "claude" }, { name: "Codex", startup: "codex" }];
    openMenu(at, [
      { label: "New Terminal", hint: "Ctrl+Shift+`", run: () => add() },
      { label: "New Terminal Window", hint: "Ctrl+Shift+Alt+`", run: onWindow },
      { label: "Split Terminal", hint: "Ctrl+Shift+5", run: () => split() },
      "-",
      ...agents.map((p) => ({ label: p.name!, run: () => add(p) })),
      "-",
      ...profiles.map((p) => ({ label: p.name!, hint: p.shell === defaultShell ? "Default" : undefined, run: () => add(p) })),
      { label: "Split Terminal with Profile…", run: () => openNextMenu([...profiles, ...agents].map((p) => ({ label: p.name!, run: () => split(p) }))) },
      "-",
      { label: "Configure Terminal Settings", run: onSettings },
      { label: "Select Default Profile…", run: () => openNextMenu([
        { label: "Automatic (PowerShell)", hint: defaultShell ? undefined : "Current", run: () => prefs.set("terminal.shell", "", "user") },
        ...shells.map((p) => ({ label: p.name, hint: p.path === defaultShell ? "Current" : undefined, run: () => prefs.set("terminal.shell", p.path, "user") })),
      ]) },
      "-",
      { label: "Run Task…", run: async () => {
        const { tasks, error } = await loadTasks(cwd);
        if (error) onError(error);
        openNextMenu(tasks.length ? tasks.map((t) => ({
          label: t.label, hint: t.problem ?? t.source, disabled: !!t.problem, run: () => add({ name: t.label, shell: "powershell.exe", startup: t.command }),
        })) : [{ label: "No tasks in this folder", disabled: true, run: () => {} }, { label: "Configure Tasks…", run: onConfigureTasks }]);
      } },
      { label: "Configure Tasks…", run: onConfigureTasks },
    ]);
  };
  const drag = (e: React.DragEvent, list: Entry[]) => startDrag(e, {
    surfaces: list.map((t) => newSurface.terminal(undefined, t.name, t.key, t.shell, t.folder ?? cwd)),
    taken: () => { drop(list.map((t) => t.key)); onDragged(list); },
  });
  const menu = (key: string): MenuItem[] => [
    { label: "Move Terminal into Editor Area", run: () => toEditor(key) },
    { label: "New Terminal in Editor Area", run: () => onToEditor() },
    "-",
    ...commandMenu(live.get(key)),
    { label: "Add Selection to Chat", disabled: !live.get(key)?.term.hasSelection(), run: () => toChat(selectionForChat(live.get(key)!)) },
    "-",
    { label: "Previous Command", hint: "Ctrl+Up", disabled: !live.get(key)?.commands.list.length, run: () => { live.get(key)?.commands.jump(-1); } },
    { label: "Find in Terminal", hint: "Ctrl+F", run: () => live.get(key)?.find?.() },
    { label: "Clear Terminal", run: () => live.get(key)?.term.clear() },
    { label: "Kill Terminal", danger: true, run: () => drop([key]) },
  ];
  const icon = "interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b line px-2" draggable onDragStart={(e) => drag(e, groups.flat())}>
        <span className="px-2 text-tiny font-medium text-muted-foreground">Terminal</span>
        <div className="tab-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {groups.map((list, i) => {
            const shown = list.some((t) => t.key === current);
            const head = list.find((t) => t.key === current) ?? list[0];
            return (
              <span key={list[0].key} draggable onDragStart={(e) => drag(e, list)} onContextMenu={(e) => openMenu(e, menu(head.key))} onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                onAuxClick={(e) => { if (e.button === 1) drop(list.map((t) => t.key)); }}
                className={cn("flex shrink-0 items-center rounded-md", shown ? "bg-accent" : "hover:bg-accent")}>
                <button onClick={() => setCurrent(head.key)} className="interactive px-2 py-1 text-tiny">{i + 1}: {nameOf(head)}{list.length > 1 ? ` (${list.length})` : ""}</button>
                <button aria-label="Close terminal" onClick={() => drop(list.map((t) => t.key))} className="interactive mr-1 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"><X className="size-3" /></button>
              </span>
            );
          })}
        </div>
        {where?.(groups.flat().find((t) => t.key === current)?.folder ?? cwd, (folder) => add({ folder }))}
        <button aria-label="New terminal" title="New terminal (Ctrl+Shift+`)" onClick={() => add()} className={icon}><Plus className="size-3.5" /></button>
        <button aria-label="Terminal profiles and tasks" title="Terminal profiles and tasks" onClick={openProfiles} className={cn(icon, "-ml-1 px-0.5")}><ChevronDown className="size-3" /></button>
        <button aria-label="Split terminal" title="Split terminal (Ctrl+Shift+5)" onClick={() => split()} className={icon}><Columns2 className="size-3.5" /></button>
        <button aria-label="Kill terminal" title="Kill terminal" disabled={!current} onClick={() => drop([current])} className={icon}><Trash2 className="size-3.5" /></button>
        <button aria-label="More terminal actions" title="More actions" disabled={!current} onClick={(e) => openMenu(e, menu(current))} className={icon}><Ellipsis className="size-3.5" /></button>
        <button aria-label="Find in terminal" title="Find in terminal (Ctrl+F)" disabled={!current} onClick={() => live.get(current)?.find?.()} className={icon}><Search className="size-4" /></button>
        {actions}
        <button aria-label={maximized ? "Restore panel size" : "Maximize panel"} title={maximized ? "Restore panel size" : "Maximize panel"} onClick={onMaximize} className={icon}>
          {maximized ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </button>
        <button aria-label="Hide terminal" title="Hide panel (Ctrl+`)" onClick={onClose} className={icon}><X className="size-4" /></button>
      </div>
      <div className="min-h-0 flex-1">
        {groups.map((list) => {
          const shown = list.some((t) => t.key === current);
          return (
            <div key={list[0].key} className={cn("h-full min-h-0", shown ? "flex" : "hidden")}>
              {list.map((t, i) => (
                <div key={t.key} onMouseDownCapture={() => setCurrent(t.key)} className={cn("h-full min-w-0 flex-1", i > 0 && "border-l line")}>
                  <TerminalView id={t.key} cwd={t.folder ?? cwd} shell={t.shell} startup={t.startup} active={active && shown} focused={t.key === current} onAlert={onAlert} onExit={() => drop([t.key])} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One terminal as a pane tab: a single shell, no inner tab strip. */
export function TerminalSurface({ id, cwd, active, shell, onAlert, onExit, startup }: { onExit?: () => void; id: string; shell?: string; cwd: string; active: boolean; onAlert?: (alert: TerminalAlert) => void; startup?: string }) {
  // A terminal tab that was never shown starts no shell; it starts the first time it is shown, then keeps running.
  const [shown, setShown] = useState(active);
  useEffect(() => { if (active) setShown(true); }, [active]);
  if (!shown) return <div className="h-full min-h-0 flex-1" />;
  return <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <div className="min-h-0 flex-1"><TerminalView key={id} id={id} cwd={cwd} shell={shell} active={active} onAlert={onAlert} onExit={onExit} startup={startup} /></div>
  </div>;
}

/** xterm options from the Terminal settings. */
function termOptions(v: Record<string, unknown>) {
  const family = String(v["terminal.fontFamily"] || "Cascadia Mono");
  return {
    fontFamily: `"${family}", "Cascadia Code", Consolas, "Courier New", monospace`,
    fontSize: Number(v["terminal.fontSize"]) || 14,
    lineHeight: Number(v["terminal.lineHeight"]) || 1.2,
    cursorBlink: v["terminal.cursorBlink"] !== false,
    cursorStyle: (v["terminal.cursorStyle"] as "bar" | "block" | "underline") || "bar",
    scrollback: Number(v["terminal.scrollback"]) || 10000,
  };
}
