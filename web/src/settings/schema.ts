// Every Vmux setting in one place. The Settings page, search, defaults and the settings.json files
// all come from this list. Keys are stored flat in settings.json, for example "terminal.fontSize".

export type SettingType =
  | { kind: "switch" }
  | { kind: "select"; options: { value: string; label: string }[] }
  | { kind: "number"; min: number; max: number; step?: number; unit?: string }
  | { kind: "text"; placeholder?: string };

export interface SettingDef {
  key: string;
  page: PageId;
  section: string;
  label: string;
  description: string;
  type: SettingType;
  default: unknown;
  /** User-only settings cannot be overridden per folder (appearance, keybindings and the like). */
  userOnly?: boolean;
}

export type PageId = "appearance" | "workspace" | "terminal" | "editor" | "agents" | "notifications" | "git" | "keybindings" | "advanced";

export const PAGES: { id: PageId; label: string; description: string }[] = [
  { id: "appearance", label: "Appearance", description: "Theme, light or dark, motion and transparency." },
  { id: "workspace", label: "Workspace and panes", description: "How workspaces open, restore and close." },
  { id: "terminal", label: "Terminal", description: "Shell, font, cursor and scrollback for terminal tabs and the terminal panel." },
  { id: "editor", label: "Editor", description: "Font, indentation, formatting, git marks and language servers for files." },
  { id: "agents", label: "Agents", description: "Agent CLIs found on this PC, custom agents, defaults and MCP servers." },
  { id: "notifications", label: "Notifications", description: "When Vmux tells you that something needs you." },
  { id: "git", label: "Source control", description: "Changes panel and commit messages." },
  { id: "keybindings", label: "Keybindings", description: "Every keyboard shortcut." },
  { id: "advanced", label: "Advanced", description: "Settings files and resets." },
];

const yes = { kind: "switch" } as const;

/** One-click looks for the Liquid glass settings. Keys missing from a preset keep their value. */
export const GLASS_PRESETS: { name: string; description: string; values: Record<string, unknown> }[] = [
  { name: "Subtle", description: "Mostly solid, tinted by the wallpaper. Easiest to read.",
    values: { "glass.material": "mica", "glass.windowOpacity": 85, "glass.paneOpacity": 88 } },
  { name: "Frosted", description: "Desktop blurred behind light panes, like Zed.",
    values: { "glass.material": "acrylic", "glass.windowOpacity": 55, "glass.paneOpacity": 75 } },
  { name: "Crystal", description: "Strong desktop blur, thin panes.",
    values: { "glass.material": "acrylic", "glass.windowOpacity": 30, "glass.paneOpacity": 45 } },
  { name: "See-through", description: "Desktop shows through the whole window.",
    values: { "glass.material": "none", "glass.windowOpacity": 0, "glass.paneOpacity": 30 } },
];

export const SETTINGS: SettingDef[] = [
  // Appearance
  { key: "theme", page: "appearance", section: "Theme", label: "Theme", description: "Liquid glass, Minimalism or Terminal.", userOnly: true,
    type: { kind: "select", options: [{ value: "glass", label: "Liquid glass" }, { value: "minimal", label: "Minimalism" }, { value: "ai", label: "Terminal" }] }, default: "glass" },
  { key: "mode", page: "appearance", section: "Theme", label: "Appearance", description: "Follow Windows, or always light or dark.", userOnly: true,
    type: { kind: "select", options: [{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }] }, default: "system" },
  { key: "glass.material", page: "appearance", section: "Liquid glass", label: "Window material", description: "What shows behind the window. Acrylic blurs the desktop, Mica tints it with the wallpaper, Clear shows it as is. Windows draws it, so it costs no app CPU.", userOnly: true,
    type: { kind: "select", options: [{ value: "acrylic", label: "Acrylic" }, { value: "mica", label: "Mica" }, { value: "none", label: "Clear" }] }, default: "acrylic" },
  { key: "glass.windowOpacity", page: "appearance", section: "Liquid glass", label: "Window opacity", description: "Tint over the window background. 0 is fully see-through.", userOnly: true,
    type: { kind: "number", min: 0, max: 100, step: 5, unit: "%" }, default: 72 },
  { key: "glass.paneOpacity", page: "appearance", section: "Liquid glass", label: "Pane opacity", description: "Tint of panes, menus and dialogs.", userOnly: true,
    type: { kind: "number", min: 0, max: 100, step: 5, unit: "%" }, default: 74 },
  { key: "appearance.contentZoom", page: "appearance", section: "Size", label: "Text size", description: "Size of chats, code, diffs and Markdown, in percent. Ctrl+=, Ctrl+- and Ctrl+wheel change it, Ctrl+0 resets. In a terminal they change the terminal font.", userOnly: true,
    type: { kind: "number", min: 50, max: 250, step: 10, unit: "%" }, default: 100 },
  { key: "appearance.zoom", page: "appearance", section: "Size", label: "Zoom", description: "Size of the whole app, in percent. Changes only here.", userOnly: true,
    type: { kind: "number", min: 50, max: 200, step: 10, unit: "%" }, default: 100 },
  { key: "appearance.reduceMotion", page: "appearance", section: "Accessibility", label: "Reduce motion", description: "Turn off transitions and animations. Windows' own setting is also respected.", userOnly: true, type: yes, default: false },
  { key: "appearance.reduceTransparency", page: "appearance", section: "Accessibility", label: "Reduce transparency", description: "Use solid panes instead of glass.", userOnly: true, type: yes, default: false },

  // Workspace and panes
  { key: "workspace.restore", page: "workspace", section: "Startup", label: "Restore workspaces", description: "Reopen the folders, splits and tabs you had open last time.", userOnly: true, type: yes, default: true },
  { key: "workspace.confirmCloseRunning", page: "workspace", section: "Panes", label: "Confirm before closing a running task", description: "Ask before closing a tab whose agent is still working.", type: yes, default: true },

  { key: "files.openEditors", page: "workspace", section: "Files", label: "Open editors list", description: "Lists the open files above the tree. The tabs show them too.", type: yes, default: false },
  { key: "files.autoReveal", page: "workspace", section: "Files", label: "Show the open file in the tree", description: "The Files view opens to the file you switch to.", type: yes, default: true },

  // Terminal
  { key: "terminal.shell", page: "terminal", section: "Shell", label: "Shell", description: "Program each new terminal runs. Empty uses PowerShell 7 if installed, else Windows PowerShell.",
    type: { kind: "text", placeholder: "pwsh.exe, powershell.exe, cmd.exe or a full path" }, default: "" },
  { key: "terminal.fontFamily", page: "terminal", section: "Font", label: "Font family", description: "Monospace font for terminals.", type: { kind: "text", placeholder: "Cascadia Mono" }, default: "Cascadia Mono" },
  { key: "terminal.fontSize", page: "terminal", section: "Font", label: "Font size", description: "In pixels.", type: { kind: "number", min: 6, max: 40, unit: "px" }, default: 14 },
  { key: "terminal.lineHeight", page: "terminal", section: "Font", label: "Line height", description: "Multiple of the font size.", type: { kind: "number", min: 1, max: 2, step: 0.05 }, default: 1.2 },
  { key: "terminal.cursorStyle", page: "terminal", section: "Cursor", label: "Cursor style", description: "Shape of the terminal cursor.",
    type: { kind: "select", options: [{ value: "bar", label: "Bar" }, { value: "block", label: "Block" }, { value: "underline", label: "Underline" }] }, default: "bar" },
  { key: "terminal.cursorBlink", page: "terminal", section: "Cursor", label: "Blinking cursor", description: "", type: yes, default: true },
  { key: "terminal.scrollback", page: "terminal", section: "Behavior", label: "Scrollback lines", description: "Lines kept above the screen.", type: { kind: "number", min: 1000, max: 100000, step: 1000 }, default: 10000 },
  { key: "terminal.shellIntegration", page: "terminal", section: "Commands", label: "Command marks", description: "Marks each command with its result, so you can jump between commands and send output to an agent. PowerShell, Git Bash and Command Prompt; new terminals only.", type: yes, default: true },
  { key: "terminal.notifyAfter", page: "terminal", section: "Commands", label: "Tell me about long commands", description: "Alert when a command that ran at least this long ends while you are elsewhere. 0 turns it off.", type: { kind: "number", min: 0, max: 3600, step: 5, unit: "s" }, default: 15 },
  { key: "terminal.copyOnSelect", page: "terminal", section: "Behavior", label: "Copy on select", description: "Selecting text copies it to the clipboard.", type: yes, default: true },
  { key: "terminal.panelPosition", page: "terminal", section: "Panel", label: "Panel position", description: "Where the terminal panel opens, like VS Code's panel. The buttons in the panel change it too.",
    type: { kind: "select", options: [{ value: "bottom", label: "Bottom" }, { value: "right", label: "Right" }, { value: "left", label: "Left" }] }, default: "bottom" },
  { key: "terminal.panelHeight", page: "terminal", section: "Panel", label: "Panel height", description: "Height of the bottom terminal panel. Dragging its edge overrides this until you change it here.", type: { kind: "number", min: 120, max: 800, step: 10, unit: "px" }, default: 280 },

  // Editor
  { key: "editor.markdownView", page: "editor", section: "Markdown", label: "Default view", description: "How Markdown files open.",
    type: { kind: "select", options: [{ value: "split", label: "Source and preview" }, { value: "edit", label: "Source" }, { value: "preview", label: "Preview" }] }, default: "edit" },
  { key: "editor.fontFamily", page: "editor", section: "Text", label: "Font family", description: "Monospace font for files. Empty uses Consolas.", type: { kind: "text", placeholder: "Cascadia Code" }, default: "" },
  { key: "editor.fontSize", page: "editor", section: "Text", label: "Font size", description: "In pixels, before the text size of the app.", type: { kind: "number", min: 8, max: 32, unit: "px" }, default: 14 },
  { key: "editor.wordWrap", page: "editor", section: "Text", label: "Word wrap", description: "Wrap long lines.", type: yes, default: true },
  { key: "editor.lineNumbers", page: "editor", section: "Text", label: "Line numbers", description: "Relative counts from the line with the cursor.",
    type: { kind: "select", options: [{ value: "on", label: "On" }, { value: "relative", label: "Relative" }, { value: "off", label: "Off" }] }, default: "on" },
  { key: "editor.minimap", page: "editor", section: "Text", label: "Minimap", description: "The whole file drawn small on the right.", type: yes, default: true },
  { key: "editor.indentGuides", page: "editor", section: "Text", label: "Indentation guides", description: "Thin lines that show how deep the code is nested.", type: yes, default: true },
  { key: "editor.stickyScroll", page: "editor", section: "Text", label: "Sticky scroll", description: "Keeps the function, class or heading you are in at the top while scrolling.", type: yes, default: true },
  { key: "editor.whitespace", page: "editor", section: "Text", label: "Show spaces and tabs", description: "Marks them in the text.",
    type: { kind: "select", options: [{ value: "none", label: "Off" }, { value: "trailing", label: "At line ends" }, { value: "all", label: "Everywhere" }] }, default: "none" },
  { key: "editor.vim", page: "editor", section: "Text", label: "Vim keys", description: "Normal, insert and visual modes. :w saves.", userOnly: true, type: yes, default: false },
  { key: "editor.tabSize", page: "editor", section: "Indentation", label: "Indent size", description: "For new files. Existing files keep their own, and .editorconfig comes first.", type: { kind: "number", min: 1, max: 8 }, default: 2 },
  { key: "editor.indentWith", page: "editor", section: "Indentation", label: "Indent with", description: "For new files, like the size.", type: { kind: "select", options: [{ value: "spaces", label: "Spaces" }, { value: "tabs", label: "Tabs" }] }, default: "spaces" },
  { key: "editor.autosave", page: "editor", section: "Saving", label: "Autosave", description: "Save a second after you stop typing. Formatting waits for Ctrl+S.", type: yes, default: false },
  { key: "editor.formatOnSave", page: "editor", section: "Saving", label: "Format on save", description: "Uses the project's Prettier options, the formatter of the language, or its language server.", type: yes, default: false },
  { key: "editor.trimWhitespace", page: "editor", section: "Saving", label: "Trim spaces at line ends", description: "Not in Markdown, where they mean a line break.", type: yes, default: false },
  { key: "editor.finalNewline", page: "editor", section: "Saving", label: "End files with a new line", description: "", type: yes, default: false },
  { key: "editor.languageServers", page: "editor", section: "Code", label: "Language servers", description: "Programs such as rust-analyzer that add suggestions, errors and go to definition. They can run a project's build scripts, so Vmux asks once per folder. TypeScript works without one.",
    type: { kind: "select", options: [{ value: "ask", label: "Ask per folder" }, { value: "always", label: "Always start" }, { value: "never", label: "Never" }] }, userOnly: true, default: "ask" },
  { key: "editor.inlayHints", page: "editor", section: "Code", label: "Hints in the text", description: "Small names and types that the language knows, between the code. They are not saved in the file.",
    type: { kind: "select", options: [{ value: "off", label: "Off" }, { value: "parameters", label: "Parameter names" }, { value: "all", label: "Parameter names and types" }] }, default: "all" },
  { key: "editor.blame", page: "editor", section: "Code", label: "Show who changed the line", description: "Author, time and commit after the line with the cursor.", type: yes, default: true },

  // Agents (defaults; the agent list and MCP servers are custom sections on the page)
  { key: "agents.defaultModel", page: "agents", section: "Defaults", label: "Default model", description: "Model for new tasks. /model in a chat changes it too.", type: { kind: "text", placeholder: "Opus 5.6" }, default: "Opus 5.6" },
  { key: "agents.defaultPermission", page: "agents", section: "Defaults", label: "Default permission", description: "Permission mode for new tasks.", type: { kind: "select", options: ["Ask for approval", "Read only", "Edit mode", "Auto mode", "God mode"].map((value) => ({ value, label: value })) }, default: "Ask for approval" },
  { key: "agents.ownInstructions", page: "agents", section: "Instructions", label: "Use my instruction files", description: "Vmux agents also follow ~/.claude/CLAUDE.md and ~/.codex/AGENTS.md, the files your terminal Claude Code and Codex use.", userOnly: true, type: yes, default: false },
  { key: "showAgents", page: "agents", section: "Delegation", label: "Open delegated agents as panes", description: "Each agent opens as a split beside its task. Each task can override this.", type: yes, default: true },
  { key: "simulateLimit", page: "agents", section: "Testing", label: "Simulate usage limit", description: "New tasks pause after their first turn and ask where to continue.", userOnly: true, type: yes, default: false },

  // Notifications
  { key: "updates.check", page: "advanced", section: "Updates", label: "Check for updates", description: "At start and once a day, from GitHub Releases. Vmux asks before it installs. Command palette: Check for updates.", userOnly: true, type: yes, default: true },
  { key: "notify.approval", page: "notifications", section: "Desktop notifications", label: "Approval requested", description: "When an agent asks for permission.", type: yes, default: true },
  { key: "notify.done", page: "notifications", section: "Desktop notifications", label: "Turn completed", description: "When a task finishes its turn.", type: yes, default: true },
  { key: "notify.error", page: "notifications", section: "Desktop notifications", label: "Turn stopped or paused", description: "Errors and usage-limit pauses.", type: yes, default: true },
  { key: "notify.terminal", page: "notifications", section: "Desktop notifications", label: "Terminal alerts", description: "OSC 9, 99, 777 and the bell from programs in terminals.", type: yes, default: true },
  { key: "notify.flash", page: "notifications", section: "Taskbar", label: "Flash taskbar button", description: "Only while Vmux is not focused.", type: yes, default: true },

  // Source control
  { key: "git.diffView", page: "git", section: "Changes", label: "Diff layout", description: "How file changes open. The toggle in the diff view changes this too.",
    type: { kind: "select", options: [{ value: "split", label: "Side by side" }, { value: "inline", label: "Inline" }] }, default: "split" },
  { key: "git.pollSeconds", page: "git", section: "Changes", label: "Refresh every", description: "How often the Changes panel checks git.", type: { kind: "number", min: 2, max: 60, unit: "s" }, default: 5 },
];

export const DEFAULTS: Record<string, unknown> = Object.fromEntries(SETTINGS.map((s) => [s.key, s.default]));

export interface CustomAgent { id: string; name: string; command: string; args: string; env: string }

export interface Shortcut { keys: string; action: string; where: string }
export const SHORTCUTS: Shortcut[] = [
  { keys: "Ctrl+K", action: "Command palette", where: "Anywhere" },
  { keys: "Ctrl+= / Ctrl+- / Ctrl+0", action: "Text bigger, smaller, reset", where: "Anywhere" },
  { keys: "Ctrl+= / Ctrl+- / Ctrl+0", action: "Terminal font bigger, smaller, reset", where: "Terminal" },
  { keys: "Ctrl+,", action: "Open settings", where: "Anywhere" },
  { keys: "Ctrl+O", action: "Open folder", where: "Anywhere" },
  { keys: "Ctrl+Shift+N", action: "New folder", where: "Anywhere" },
  { keys: "Ctrl+1 to Ctrl+9", action: "Switch workspace", where: "Anywhere" },
  { keys: "Ctrl+B / Ctrl+Alt+B", action: "Show or hide workspaces / work area", where: "Anywhere" },
  { keys: "Ctrl+J", action: "Show or hide the terminal panel", where: "Workspace" },
  { keys: "Ctrl+Shift+E, G, F, B", action: "Files, Changes, Search, Browser", where: "Workspace" },
  { keys: "F11", action: "Full screen", where: "Anywhere" },
  { keys: "Ctrl+Shift+U", action: "Jump to what needs you", where: "Anywhere" },
  { keys: "Ctrl+E or Ctrl+P", action: "Go to file", where: "Workspace" },
  { keys: "Alt+Left / Alt+Right", action: "Go back, go forward between places in files", where: "Workspace" },
  { keys: "Ctrl+Shift+O or Ctrl+G", action: "Go to symbol or line", where: "File editor" },
  { keys: "F12 or Ctrl+click / Shift+F12", action: "Go to definition / find references", where: "File editor" },
  { keys: "F2 / Ctrl+.", action: "Rename symbol / quick fix", where: "File editor" },
  { keys: "F8 / Shift+F8", action: "Next, previous problem", where: "File editor" },
  { keys: "Ctrl+Shift+M", action: "Problems in this file", where: "File editor" },
  { keys: "Alt+F5 / Shift+Alt+F5", action: "Next, previous git change", where: "File editor" },
  { keys: "Shift+Alt+F", action: "Format the file", where: "File editor" },
  { keys: "Ctrl+L", action: "Add the selection to the chat", where: "File editor" },
  { keys: "Alt+I or Ctrl+I", action: "Edit the selection with AI", where: "File editor" },
  { keys: "Ctrl+D / Ctrl+Shift+L", action: "Select the next match / every match", where: "File editor" },
  { keys: "Shift+Alt+Right / Left", action: "Grow or shrink the selection", where: "File editor" },
  { keys: "Ctrl+Alt+O", action: "Go to a symbol in the folder", where: "Workspace" },
  { keys: "Ctrl+F / Ctrl+H", action: "Find, find and replace", where: "File editor" },
  { keys: "Alt+click, Ctrl+Alt+Up / Down", action: "More cursors", where: "File editor" },
  { keys: "Alt+Up / Alt+Down, Shift+Alt+Up / Down", action: "Move or copy lines", where: "File editor" },
  { keys: "Ctrl+/ , Ctrl+Shift+K", action: "Comment lines, delete lines", where: "File editor" },
  { keys: "Ctrl+T, Ctrl+N", action: "New tab", where: "Workspace" },
  { keys: "Shift+Alt+C", action: "Copy path of the open file", where: "Workspace" },
  { keys: "Shift+Alt+R", action: "Reveal the open file in File Explorer", where: "Workspace" },
  { keys: "Ctrl+W", action: "Close tab", where: "Workspace" },
  { keys: "Ctrl+D", action: "Split right", where: "Workspace" },
  { keys: "Ctrl+Shift+D", action: "Split down", where: "Workspace" },
  { keys: "Ctrl+Alt+Arrows", action: "Move focus between panes", where: "Workspace" },
  { keys: "Ctrl+Shift+Enter", action: "Zoom pane", where: "Workspace" },
  { keys: "Ctrl+`", action: "Toggle terminal panel", where: "Workspace" },
  { keys: "Ctrl+Shift+`", action: "New terminal in the panel", where: "Workspace" },
  { keys: "Ctrl+Shift+5", action: "Split terminal", where: "Workspace" },
  { keys: "Ctrl+Shift+Alt+`", action: "New terminal window", where: "Workspace" },
  { keys: "Ctrl+Up / Ctrl+Down", action: "Previous, next command", where: "Terminal" },
  { keys: "Ctrl+F", action: "Find in terminal", where: "Terminal" },
  { keys: "@ / /", action: "Pick a file, pick a skill or command", where: "Composer" },
  { keys: "Enter / Shift+Enter", action: "Send / new line", where: "Composer" },
  { keys: "Ctrl+S, Ctrl+B, Ctrl+I", action: "Save, bold, italic", where: "Markdown editor" },
];
