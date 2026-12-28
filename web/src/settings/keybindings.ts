import { useSyncExternalStore } from "react";
export interface Binding { id: string; action: string; keys: string[]; where: "Anywhere" | "Workspace" }
export const BINDINGS: Binding[] = [
  { id: "palette", action: "Command palette", keys: ["Ctrl+K", "Ctrl+Shift+P", "F1"], where: "Anywhere" },
  { id: "open", action: "Open folder", keys: ["Ctrl+O"], where: "Anywhere" },
  { id: "settings", action: "Open settings", keys: ["Ctrl+,"], where: "Anywhere" },
  { id: "zoom-in", action: "Text bigger", keys: ["Ctrl+=", "Ctrl+Shift+="], where: "Anywhere" },
  { id: "zoom-out", action: "Text smaller", keys: ["Ctrl+-", "Ctrl+Shift+-"], where: "Anywhere" },
  { id: "zoom-reset", action: "Reset text size", keys: ["Ctrl+0"], where: "Anywhere" },
  { id: "fullscreen", action: "Full screen", keys: ["F11"], where: "Anywhere" },
  { id: "rail", action: "Toggle workspaces", keys: ["Ctrl+B"], where: "Anywhere" },
  { id: "area", action: "Toggle work area", keys: ["Ctrl+Alt+B"], where: "Workspace" },
  { id: "newfolder", action: "New folder", keys: ["Ctrl+Shift+N"], where: "Anywhere" },
  { id: "unread", action: "Jump to what needs you", keys: ["Ctrl+Shift+U"], where: "Anywhere" },
  { id: "workspace-1", action: "Switch workspace 1", keys: ["Ctrl+1"], where: "Anywhere" },
  { id: "workspace-2", action: "Switch workspace 2", keys: ["Ctrl+2"], where: "Anywhere" },
  { id: "workspace-3", action: "Switch workspace 3", keys: ["Ctrl+3"], where: "Anywhere" },
  { id: "workspace-4", action: "Switch workspace 4", keys: ["Ctrl+4"], where: "Anywhere" },
  { id: "workspace-5", action: "Switch workspace 5", keys: ["Ctrl+5"], where: "Anywhere" },
  { id: "workspace-6", action: "Switch workspace 6", keys: ["Ctrl+6"], where: "Anywhere" },
  { id: "workspace-7", action: "Switch workspace 7", keys: ["Ctrl+7"], where: "Anywhere" },
  { id: "workspace-8", action: "Switch workspace 8", keys: ["Ctrl+8"], where: "Anywhere" },
  { id: "workspace-9", action: "Switch workspace 9", keys: ["Ctrl+9"], where: "Anywhere" },
  { id: "goto", action: "Go to file", keys: ["Ctrl+P", "Ctrl+E"], where: "Workspace" },
  { id: "goto-symbol", action: "Go to symbol in folder", keys: ["Ctrl+Alt+O"], where: "Workspace" },
  { id: "nav-back", action: "Go back", keys: ["Alt+ArrowLeft"], where: "Workspace" },
  { id: "nav-forward", action: "Go forward", keys: ["Alt+ArrowRight"], where: "Workspace" },
  { id: "copy-path", action: "Copy path", keys: ["Shift+Alt+C"], where: "Workspace" },
  { id: "reveal-path", action: "Reveal in File Explorer", keys: ["Shift+Alt+R"], where: "Workspace" },
  { id: "terminal", action: "Toggle terminal panel", keys: ["Ctrl+`", "Ctrl+J"], where: "Workspace" },
  { id: "terminal-new", action: "New terminal in panel", keys: ["Ctrl+Shift+`"], where: "Workspace" },
  { id: "terminal-window", action: "New terminal window", keys: ["Ctrl+Shift+Alt+`"], where: "Workspace" },
  { id: "terminal-split", action: "Split terminal", keys: ["Ctrl+Shift+5"], where: "Workspace" },
  { id: "view-files", action: "Files", keys: ["Ctrl+Shift+E"], where: "Workspace" },
  { id: "view-changes", action: "Changes", keys: ["Ctrl+Shift+G"], where: "Workspace" },
  { id: "view-search", action: "Search", keys: ["Ctrl+Shift+F"], where: "Workspace" },
  { id: "view-browser", action: "Browser", keys: ["Ctrl+Shift+B"], where: "Workspace" },
  { id: "split-right", action: "Split right", keys: ["Ctrl+D"], where: "Workspace" },
  { id: "split-down", action: "Split down", keys: ["Ctrl+Shift+D"], where: "Workspace" },
  { id: "new", action: "New task tab", keys: ["Ctrl+T", "Ctrl+N"], where: "Workspace" },
  { id: "tab-next", action: "Next tab", keys: ["Ctrl+Tab"], where: "Workspace" },
  { id: "tab-previous", action: "Previous tab", keys: ["Ctrl+Shift+Tab"], where: "Workspace" },
  { id: "close", action: "Close tab", keys: ["Ctrl+W"], where: "Workspace" },
  { id: "reopen", action: "Reopen closed editor (terminals restart)", keys: ["Ctrl+Shift+T"], where: "Workspace" },
  { id: "zoom", action: "Zoom pane", keys: ["Ctrl+Shift+Enter"], where: "Workspace" },
  { id: "focus-next", action: "Focus next pane", keys: ["Ctrl+Alt+ArrowRight", "Ctrl+Alt+ArrowDown"], where: "Workspace" },
  { id: "focus-previous", action: "Focus previous pane", keys: ["Ctrl+Alt+ArrowLeft", "Ctrl+Alt+ArrowUp"], where: "Workspace" },
];
const KEY = "wmux.keybindings";
type Overrides = Record<string, string[]>;
let overrides: Overrides | undefined;
const listeners = new Set<() => void>();
function read(): Overrides {
  if (overrides) return overrides;
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    overrides = value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([id, keys]) => BINDINGS.some((b) => b.id === id) && Array.isArray(keys) && keys.every((key) => typeof key === "string" && validStroke(key)))) as Overrides : {};
  } catch { overrides = {}; }
  return overrides;
}
function validStroke(stroke: string): boolean {
  return /^(?:(?:Ctrl|Shift|Alt)\+)*(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Left|Right|Up|Down)|Enter|Escape|Tab|Space|Backspace|Delete|Home|End|PageUp|PageDown|[`,=;./\[\]\\-])$/.test(stroke);
}
export function bindingKeys(id: string): string[] { return read()[id] ?? BINDINGS.find((b) => b.id === id)?.keys ?? []; }
export function keyStroke(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): string {
  let key = e.key;
  if (/^(Key[A-Z]|Digit[0-9])$/.test(e.code)) key = e.code.replace(/^(Key|Digit)/, "");
  else key = ({ Comma: ",", Period: ".", Semicolon: ";", Slash: "/", Backslash: "\\", BracketLeft: "[", BracketRight: "]", Backquote: "`", Equal: "=", Minus: "-", NumpadAdd: "=", NumpadSubtract: "-", Numpad0: "0", Space: "Space" } as Record<string, string>)[e.code] ?? (key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key);
  return [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.shiftKey ? "Shift" : "", e.altKey ? "Alt" : "", key].filter(Boolean).join("+");
}
export function matchesBinding(e: KeyboardEvent, id: string): boolean { return bindingKeys(id).includes(keyStroke(e)); }
export function bindingCommand(e: KeyboardEvent): Binding | undefined { return BINDINGS.find((b) => matchesBinding(e, b.id)); }
/** Commands that also work while a terminal has the keyboard. Plain Ctrl keys belong to the program in it; terminal programs
 *  do not use Ctrl+Shift and Ctrl+Alt, the keys editors keep for themselves too. */
export function terminalPasses(e: KeyboardEvent, id: string): boolean {
  return /^Ctrl\+(Shift|Alt|Tab$)|^F11$/.test(keyStroke(e)) || id.startsWith("zoom-") || id === "terminal";
}
export function bindingConflict(id: string, stroke: string): Binding | undefined { return BINDINGS.find((b) => b.id !== id && bindingKeys(b.id).includes(stroke)); }
export function setBinding(id: string, stroke?: string): string {
  if (!BINDINGS.some((b) => b.id === id)) return "Unknown command.";
  if (stroke !== undefined && !validStroke(stroke)) return "Use a key with optional Ctrl, Shift or Alt.";
  if (stroke && !stroke.includes("Ctrl+") && !stroke.includes("Alt+") && !/^F(?:[1-9]|1[0-2])$/.test(stroke)) return "Use Ctrl or Alt to keep typing and navigation keys available.";
  const conflict = stroke ? bindingConflict(id, stroke) : undefined;
  if (conflict) return `Already used by ${conflict.action} (${conflict.where}).`;
  const next = { ...read() };
  if (stroke === undefined) delete next[id]; else next[id] = [stroke];
  // Reset can conflict with another override too; never install an ambiguous binding.
  if (stroke === undefined) {
    const conflict = BINDINGS.find((b) => b.id !== id && (next[b.id] ?? b.keys).some((key) => BINDINGS.find((b) => b.id === id)?.keys.includes(key)));
    if (conflict) return `Reset conflicts with ${conflict.action}. Reset that command first.`;
  }
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { return "Could not save keybindings. Previous binding kept."; }
  overrides = next; listeners.forEach((listener) => listener()); return "";
}
export function useKeybindings() { return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, read); }
