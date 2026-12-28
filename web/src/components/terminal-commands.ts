// Knows each command run in a terminal: its text, output, exit code, time and folder. The shell marks them
// (src-tauri/src/shell, OSC 133 and OSC 9;9); without marks the list stays empty and nothing else changes.
import type { IDecoration, IMarker, Terminal } from "@xterm/xterm";
import { terminalText } from "./terminal-tools";

export interface TerminalCommand {
  text: string; folder: string; prompt: IMarker;
  /** First line of the output, and the line after its last one. */
  output?: IMarker; end?: IMarker;
  /** Unknown for shells that do not tell it, such as Command Prompt. */
  code?: number; started?: number; ended?: number;
}

/** "C:\a" for what a shell reports: a Windows path, or Git Bash's "/c/a". Other Git Bash paths have no fixed place on disk. */
export function windowsFolder(path: string): string | undefined {
  const text = path.replace(/^"|"$/g, "");
  const drive = text.match(/^\/([a-z])(\/.*)?$/i);
  if (drive) return `${drive[1].toUpperCase()}:${(drive[2] ?? "\\").replace(/\//g, "\\")}`;
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(text) ? text.replace(/\//g, "\\") : undefined;
}

/** "4 s", "2 min 5 s" */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 1) return `${Math.max(1, Math.round(ms))} ms`;
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

export function describeResult(c: TerminalCommand): string {
  const time = c.started && c.ended ? duration(c.ended - c.started) : "";
  if (!c.end) return "Still running";
  if (c.code === undefined) return "Finished";
  return c.code ? `Failed with exit code ${c.code}${time && ` after ${time}`}` : `Finished${time && ` in ${time}`}`;
}

/** A command and its output as text for an agent. Long output keeps its end, where errors are. */
export function commandForChat(command: Pick<TerminalCommand, "text" | "folder" | "code">, output: string, limit = 200): string {
  const lines = output.split("\n"), kept = lines.slice(-limit);
  while (kept.length > 1 && kept.join("\n").length > 20_000) kept.shift();
  const left = lines.length - kept.length;
  const body = kept.join("\n").slice(-20_000);
  // A fence longer than any run of backticks in the output.
  const fence = "`".repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `Terminal, in ${command.folder}${command.code ? `, exit code ${command.code}` : ""}:\n${fence}\n> ${command.text}\n${left ? `(first ${left} lines left out)\n` : ""}${body}\n${fence}\n`;
}

export interface CommandHooks {
  finished: (command: TerminalCommand) => void; ready: () => void;
  /** Clicked the mark beside a command. */
  mark: (command: TerminalCommand, x: number, y: number) => void;
}

export class Commands {
  readonly list: TerminalCommand[] = [];
  folder: string;
  private prompt?: { marker: IMarker; folder: string; x?: number; line?: IMarker };
  private open?: TerminalCommand;
  private at?: TerminalCommand;
  private elements = new Map<TerminalCommand, HTMLElement>();

  constructor(private term: Terminal, folder: string, private hooks: CommandHooks) {
    this.folder = folder;
    term.parser.registerOscHandler(133, (data) => { this.mark(data); return true; });
  }

  get running() { return !!this.open; }
  get last() { return [...this.list].reverse().find((c) => c.end); }

  /** Folder a line of the terminal was printed in. */
  folderAt(line: number) { return [...this.list].reverse().find((c) => c.prompt.line <= line && (!c.end || c.end.line > line))?.folder ?? this.folder; }

  outputOf(c: TerminalCommand): string {
    if (!c.output || c.output.isDisposed) return "";
    const to = c.end && !c.end.isDisposed ? c.end.line : this.term.buffer.normal.baseY + this.term.buffer.normal.cursorY + 1;
    return to > c.output.line ? this.read(c.output.line, to - 1).trimEnd() : "";
  }

  /** Scrolls to the previous (-1) or next (1) command. */
  jump(by: number): boolean {
    if (!this.list.length || this.term.buffer.active.type !== "normal") return false;
    const from = this.at ? this.list.indexOf(this.at) : this.list.length, next = this.list[Math.max(0, from + by)];
    this.point(next);
    if (next) this.term.scrollToLine(next.prompt.line); else this.term.scrollToBottom();
    return true;
  }
  /** Typing goes back to the prompt, so the next jump starts there too. */
  point(command?: TerminalCommand) {
    if (this.at) this.elements.get(this.at)?.removeAttribute("data-current");
    this.at = command;
    if (command) this.elements.get(command)?.setAttribute("data-current", "");
  }

  private read(from: number, to: number) { return terminalText(this.term, undefined, [from, to]).map((l) => l.text.trimEnd()).join("\n"); }

  private mark(data: string) {
    const [kind, ...rest] = data.split(";"), term = this.term;
    if (term.buffer.active.type !== "normal") return;
    if (kind === "A") {
      // Command Prompt marks only its prompts: what was typed at the last one is a command that has ended.
      const typed = this.prompt?.line && !this.prompt.line.isDisposed ? this.read(this.prompt.line.line, this.prompt.line.line).slice(this.prompt.x).trim() : "";
      if (this.open) this.finish(undefined);
      else if (typed) {
        const back = this.prompt!.line!.line + 1 - (term.buffer.normal.baseY + term.buffer.normal.cursorY);
        this.start(typed, term.registerMarker(Math.min(0, back)));
        this.finish(undefined);
      }
      this.prompt?.marker.dispose();
      this.prompt = { marker: term.registerMarker(0), folder: this.folder };
    } else if (kind === "B" && this.prompt) {
      this.prompt.line = term.registerMarker(0); this.prompt.x = term.buffer.active.cursorX;
      this.hooks.ready();
    } else if (kind === "C" && this.prompt) {
      const sent = rest.find((part) => part.startsWith("cmdline_url="))?.slice(12);
      let text = "";
      try { text = decodeURIComponent(sent ?? ""); } catch { /* Read from the screen instead. */ }
      const line = this.prompt.line?.line ?? -1, here = term.buffer.normal.baseY + term.buffer.normal.cursorY;
      if (!text && line >= 0) text = this.read(line, Math.max(line, here - 1)).slice(this.prompt.x).trim();
      this.start(text, term.registerMarker(0));
    } else if (kind === "D") this.finish(/^-?\d+$/.test(rest[0] ?? "") ? Number(rest[0]) : undefined);
  }

  private start(text: string, output: IMarker) {
    const from = this.prompt!;
    this.prompt = undefined;
    from.line?.dispose();
    const command: TerminalCommand = { text, folder: from.folder, prompt: from.marker, output, started: Date.now() };
    this.open = command;
    this.list.push(command);
    // Lines that leave the scrollback, or are cleared, take their command with them.
    from.marker.onDispose(() => {
      const i = this.list.indexOf(command);
      if (i >= 0) this.list.splice(i, 1);
      if (this.at === command) this.at = undefined;
      this.elements.delete(command);
    });
  }

  private finish(code?: number) {
    const command = this.open;
    if (!command) return;
    this.open = undefined;
    command.code = code; command.ended = Date.now();
    command.end = this.term.registerMarker(this.term.buffer.active.cursorX > 0 ? 1 : 0);
    if (command.prompt.isDisposed) return;
    this.decorate(command, this.term.registerDecoration({ marker: command.prompt, width: 1, height: 1, layer: "top" }));
    this.hooks.finished(command);
  }

  private decorate(command: TerminalCommand, decoration?: IDecoration) {
    decoration?.onRender((host) => {
      if (host.firstElementChild) return;
      const mark = document.createElement("button");
      mark.className = "command-mark";
      mark.tabIndex = -1;
      mark.title = mark.ariaLabel = `${command.text}\n${describeResult(command)}`;
      if (command.code) mark.dataset.failed = "";
      if (this.at === command) mark.dataset.current = "";
      mark.addEventListener("mousedown", (e) => e.stopPropagation());
      mark.addEventListener("click", (e) => { e.stopPropagation(); this.hooks.mark(command, e.clientX, e.clientY); });
      host.append(mark);
      this.elements.set(command, mark);
    });
  }
}
