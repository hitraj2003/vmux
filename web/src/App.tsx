import { keep } from "./storage";
import { resizeStep, tokenSize, useResizeDrag } from "./components/drag";
import "./index.css";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { Bell, Bookmark, CheckCircle2, ChevronDown, ChevronRight, Columns2, FileCode2, FileSearch, Folder, FolderOpen, FolderPlus, GitBranch, House, Maximize2, MessagesSquare, Moon, Palette, PanelBottom, PanelLeft, PanelRight, Plus, Rows2, Settings, SquareTerminal, Sun, X } from "lucide-react";
import { flushSync } from "react-dom";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import AITextLoading from "./components/kokonutui/ai-text-loading";
import AIToolApproval from "./components/kokonutui/ai-tool-approval";
import { ask, inTauri, launchFolder, pickFolder as nativePickFolder, send, subscribe, type EngineEvent } from "./engine";
import { cn } from "./lib/utils";
import { textSize, useSettings, type Theme } from "./settings/appearance";
import { realModel, type Queued, followUp, nativeResume, providerOf, loadState, newTask, reducer, saveState, statusLabel, type Action, type Message, type State, type Task } from "./store";
import { Button, Collapse, Dialog, IconButton, Panel, small, spring, StatusDot } from "./ui";
import { ActivityGroup } from "./components/activity";
import { askFirst } from "./components/ask-first";
import { FolderSymbols } from "./components/folder-symbols";
import { attachedPaths, carryEffort, composers, EFFORT, mention, PromptInput, SentFiles, splitAttachments } from "./components/prompt-input";
import AIToolCalls from "./components/kokonutui/ai-tool-calls";
import AIDiffReview, { type FileDecision } from "./components/kokonutui/ai-diff-review";
import { setLimits, StatusLine } from "./components/status-line";
import { HandoffCard, RunLanes } from "./components/run-cards";
import { BranchControls, EditMessage, Thought } from "./components/message-branches";
import { GoBackDialog, GoBackList, restoreFiles, WentBack, type Went } from "./components/go-back";
import { QueueList } from "./components/kokonutui/ai-message-queue";
import AIContextMeter from "./components/kokonutui/ai-context-meter";
import { CommandPalette, type Command } from "./components/command-palette";
import { fullPath, isDirty, jumpTo, movePlace, useDirtyFiles } from "./components/file-state";
import { startDrag, takesBack } from "./components/drag";
import { FileMenuContext, MenuHost, openMenu, openNextMenu, type MenuItem } from "./components/context-menu";
import { Dropdown } from "./components/dropdown";
import { ModelPicker, PermissionPicker, SandboxToggle } from "./components/pickers";
import { NotificationHistory, ToastProvider, useNotifications, useToast } from "./components/toast";
import { FolderSessions, folderName, Home, type Recent, type Session } from "./components/home";
import { ProviderIcon } from "./components/provider-icon";
import { SignIn, SignInNotices } from "./components/sign-in";
import { checkAuth, onAuthEvent, PROVIDERS, recheckAuth, signIn, signOut, useAuth, type AuthEvent } from "./auth";
import { ChangedFiles, SideRail, useGitFolders, VIEWS, type ViewTab } from "./components/side-panel";
import type { RevealTarget } from "./components/file-tree";
import { FilesView } from "./components/work-area";
import { SearchView, type SearchRequest } from "./components/search-view";
import { settleUnsaved } from "./components/file-close-guard";
import { documentsOf } from "./components/file-document";
import { isInside, watchRoots } from "./components/file-watch";
import { agentHost, forgetTab, serveAgents, started } from "./browser-agent";
import { CustomizeLayout, VIEW_DEFAULTS, type LayoutOption, type ViewPrefs } from "./components/customize-layout";
import { defaultViewer, DiffViewer, FileViewer, GoToFile, NewFolderDialog, ReferencesDialog, type References } from "./components/viewers";
import { browserClose, browserKeys, onShortcut, editorProjects, gitChangesDiff, openExternal, reveal, checkUpdate, installUpdate, type EditorProject } from "./api";
import { openFileWindow } from "./file-window";
import { desktopNotify } from "./notify";
import { SettingsProvider, useVmuxSettings } from "./settings/store";
import { BINDINGS, bindingCommand, bindingKeys, terminalPasses, useKeybindings } from "./settings/keybindings";
import type { AgentsInfo } from "./settings/page";
import type { CustomAgent, PageId } from "./settings/schema";
import { ensureTasksFile } from "./components/tasks";
import type { PanelRequest, TerminalAlert } from "./components/terminal";
import { SURFACE_ICON as SURFACE_ICONS, PaneTree, canSplit, type PaneHandlers, type SurfaceInfo } from "./components/panes";
import { Popover } from "./components/floating";
import { BranchPicker, History as CommitHistory, Menu, SourceControl } from "./components/scm";
import { Titlebar } from "./components/titlebar";
import { ChatMarkdown, WorkerView, type Worker } from "./components/worker-view";
import { ConversationTools } from "./components/markdown/conversation-tools";
import { SkillsContext, type Skill } from "./components/skill-menu";
import {
  addSurface, closeSurface, reopenSurface, dropSurfaces, fixArea, openArea, placeArea, loadSaved, storeSaved, moveSurface, findPane, findSurface, loadLayouts, neighborPane, newPane, newSurface, newWorkspace, panes,
  replaceSurface, saveLayouts, setSizes, splitPane, togglePin, updatePane, type Layouts, type Pane, type Surface, type WorkspaceState,
  addFolder, removeFolder, hasFolder, workspaceFolder, fileFolder, surfaceFolder,
} from "./layout";

// Loaded on first use to keep the startup bundle small.
const LazySettingsPage = lazy(() => import("./settings/page").then((m) => ({ default: m.SettingsPage })));
const LazyBrowserView = lazy(() => import("./components/browser-view").then((m) => ({ default: m.BrowserView })));
const SettingsPage = (props: React.ComponentProps<typeof LazySettingsPage>) => <Suspense fallback={null}><LazySettingsPage {...props} /></Suspense>;
const BrowserView = (props: React.ComponentProps<typeof LazyBrowserView>) => <Suspense fallback={null}><LazyBrowserView {...props} /></Suspense>;
const TerminalPanel = lazy(() => import("./components/terminal").then((m) => ({ default: m.TerminalPanel })));
const TerminalSurface = lazy(() => import("./components/terminal").then((m) => ({ default: m.TerminalSurface })));

type Model = { name: string; provider: string; efforts?: string[] };
const THEMES: { value: Theme; label: string }[] = [
  { value: "glass", label: "Liquid glass" }, { value: "minimal", label: "Minimalism" }, { value: "ai", label: "Terminal" },
];

let counter = 0;
const uid = (prefix: string) => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

/** State lives in a ref as well, so engine callbacks can run side effects on the newest state. */
function useStore() {
  const [state, setState] = useState<State>(loadState);
  const ref = useRef(state);
  /** The chats no longer fit in the storage of the app, so changes since the last save are only in memory. */
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setUnsaved(!saveState(state)), 500);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    const flush = () => saveState(ref.current);
    window.addEventListener("pagehide", flush);
    window.addEventListener("vmux-closing", flush);
    return () => { window.removeEventListener("pagehide", flush); window.removeEventListener("vmux-closing", flush); };
  }, []);
  const dispatch = useCallback((action: Action) => {
    ref.current = reducer(ref.current, action);
    setState(ref.current);
    return ref.current;
  }, []);
  return { state, ref, dispatch, unsaved };
}

/** Reads a JSON preference. Bad data is copied to `<key>.bad` and the fallback is used, so startup never fails. */
function readPref<T>(key: string, fallback: T, ok: (v: unknown) => boolean): T {
  const raw = localStorage.getItem(key);
  if (raw == null) return fallback;
  try { const v = JSON.parse(raw); if (ok(v)) return v as T; } catch { /* kept below */ }
  try { localStorage.setItem(key + ".bad", raw); } catch { /* storage full */ }
  return fallback;
}
const isObj = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
const isRecentList = (v: unknown) => Array.isArray(v) && v.every((r) => r && typeof r.path === "string" && typeof r.opened === "number");
const isStrList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Commands of the file editor in the palette; code-editor.tsx runs them. */
const EDITOR_COMMANDS = [
  ["symbols", "Go to symbol or line…", "Ctrl+Shift+O"], ["definitions", "Go to definition", "F12"], ["references", "Find references", "Shift+F12"], ["rename", "Rename symbol…", "F2"],
  ["actions", "Quick fix…", "Ctrl+."], ["problems", "Problems", "Ctrl+Shift+M"], ["format", "Format file", "Shift+Alt+F"], ["find", "Find in file", "Ctrl+F"], ["replace", "Replace in file", "Ctrl+H"],
  ["expand-selection", "Grow selection", "Shift+Alt+Right"], ["shrink-selection", "Shrink selection", "Shift+Alt+Left"], ["bracket", "Go to matching bracket", "Ctrl+Shift+\\"], ["comment", "Comment or uncomment lines", "Ctrl+/"], ["block-comment", "Block comment", "Shift+Alt+A"],
  ["fold-all", "Fold all", "Ctrl+Alt+["], ["unfold-all", "Unfold all", "Ctrl+Alt+]"], ["sort-lines", "Sort lines A to Z", ""], ["sort-lines-down", "Sort lines Z to A", ""], ["unique-lines", "Remove repeated lines", ""], ["join-lines", "Join lines", ""], ["trim-lines", "Remove spaces at line ends", ""], ["uppercase", "Change to uppercase", ""], ["lowercase", "Change to lowercase", ""],
  
  ["ai", "Edit the selection with AI", "Alt+I"], ["chat", "Add selection to chat", "Ctrl+L"], ["next-change", "Next git change in file", "Alt+F5"], ["previous-change", "Previous git change in file", "Shift+Alt+F5"], ["language", "Change language of file…", ""], ["restart", "Restart language support", ""],
] as const;

export default function App() {
  // One motion feel for every component, library ones included: same ease-out, same reduced-motion rule.
  return (
    <SettingsProvider>
      <Motion><ToastProvider><Workspace /></ToastProvider></Motion>
    </SettingsProvider>
  );
}

function Workspace() {
  const toast = useToast();
  const notificationHistory = useNotifications();
  const keybindings = useKeybindings();
  // A page in a browser tab has the keyboard to itself, so Vmux takes its shortcuts before the page does.
  useEffect(() => { browserKeys([...BINDINGS.flatMap((b) => bindingKeys(b.id)), "Ctrl+L", "Ctrl+H", "Ctrl+F"]).catch(() => {}); }, [keybindings]);
  const pickFolder = useCallback(async (retry?: () => void): Promise<string | null> => {
    try { return await nativePickFolder(); }
    catch (error) { toast({ title: "Could not open folder chooser", body: String(error), tone: "error", action: retry ? { label: "Retry", run: retry } : undefined }); return null; }
  }, [toast]);
  const prefs = useVmuxSettings();
  useDirtyFiles();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [savedModel, setDraftModel] = useState(() => prefs.get<string>("agents.defaultModel"));
  // Settings load after the first render and may hold a name of an older version.
  const draftModel = realModel(savedModel ?? "Opus 5.6");
  /** The model of new tasks, kept for the next ones too. */
  const setDefaultModel = (model: string) => { setDraftModel(model); prefs.set("agents.defaultModel", model, "user"); };
  const [draftEffort, setDraftEffort] = useState<string | undefined>(() => localStorage.getItem("wmux.effort") || undefined);
  useEffect(() => keep("wmux.effort", draftEffort ?? ""), [draftEffort]);
  const [draftSandbox, setDraftSandbox] = useState(() => localStorage.getItem("wmux.sandbox") === "1");
  useEffect(() => keep("wmux.sandbox", draftSandbox ? "1" : "0"), [draftSandbox]);
  const [draftPermission, setDraftPermission] = useState(() => prefs.get<string>("agents.defaultPermission"));
  useEffect(() => { setDraftModel(prefs.get<string>("agents.defaultModel")); }, [prefs.values["agents.defaultModel"]]);
  const checkUpdates = prefs.get<boolean>("updates.check");
  /** Asks GitHub Releases for a newer Vmux. `quiet` skips the toast when there is none or the check fails. */
  const updateCheck = useCallback((quiet: boolean) => {
    checkUpdate().then((u) => {
      if (u) toast({ title: `Vmux ${u.version} is available`, body: "Vmux restarts to install it. Running agents stop.", tone: "attention",
        action: { label: "Update and restart", run: () => { installUpdate().catch((e) => toast({ title: "Update failed", body: String(e), tone: "error" })); } } });
      else if (!quiet) toast({ title: "Vmux is up to date", body: "" });
    }, (e) => { if (!quiet) toast({ title: "Could not check for updates", body: String(e), tone: "error" }); });
  }, []);
  useEffect(() => {
    if (!checkUpdates) return;
    const first = setTimeout(() => updateCheck(true), 10000);
    const daily = setInterval(() => updateCheck(true), 24 * 3600 * 1000);
    return () => { clearTimeout(first); clearInterval(daily); };
  }, [checkUpdates, updateCheck]);
  const ownInstructions = prefs.get<boolean>("agents.ownInstructions");
  useEffect(() => { send({ op: "instructions", use: !!ownInstructions }).catch(() => {}); }, [ownInstructions]);
  useEffect(() => { setDraftPermission(prefs.get<string>("agents.defaultPermission")); }, [prefs.values["agents.defaultPermission"]]);
  // Desktop notifications follow the Notifications settings.
  const notify = (kind: "approval" | "done" | "error" | "terminal", title: string, body: string) => {
    if (prefsRef.current.get<boolean>(`notify.${kind}`)) desktopNotify(title, body, prefsRef.current.get<boolean>("notify.flash"));
  };
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const [settings, setSettings] = useSettings();
  const { state, ref, dispatch, unsaved } = useStore();
  useEffect(() => { if (unsaved) toast({ title: "Chats can't be saved", body: "The storage for chats is full. Delete old tasks to make room; until then new messages are lost when Vmux closes.", tone: "error" }); }, [unsaved]);
  const [meta, setMeta] = useState<{ models: Model[]; permissions: string[] }>({ models: [], permissions: [] });
  const [recent, setRecent] = useState<Recent[]>(() => readPref<Recent[]>("wmux.recent", [], isRecentList));
  const [sessions, setSessions] = useState<Record<string, Session[]>>({});
  const [view, setView] = useState<ViewPrefs>(() => ({ ...VIEW_DEFAULTS, ...Object.fromEntries(Object.entries(readPref<Record<string, unknown>>("wmux.view", {}, isObj)).filter(([k, v]) => typeof v === typeof (VIEW_DEFAULTS as unknown as Record<string, unknown>)[k])), zen: false }));
  useEffect(() => keep("wmux.view", JSON.stringify(view)), [view]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [revealTarget, setRevealTarget] = useState<RevealTarget>();
  const [refs, setRefs] = useState<References | null>(null);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [searchRequest, setSearchRequest] = useState<SearchRequest>();
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const commitWaiters = useRef(new Map<string, (event: { text: string; error?: string }) => void>());
  useEffect(() => keep("wmux.recent", JSON.stringify(recent)), [recent]);
  // Folders from other editors join the recent ones. They are read at start and not saved here.
  const [editorRecent, setEditorRecent] = useState<EditorProject[]>([]);
  useEffect(() => { editorProjects().then((list) => setEditorRecent(list ?? [])).catch(() => {}); }, []);
  const projects = useMemo<Recent[]>(() => [...recent, ...editorRecent.filter((p) => !recent.some((r) => samePath(r.path, p.path)))]
    .sort((a, b) => b.opened - a.opened), [recent, editorRecent]);

  // Each workspace has folders and its own split layout. All stay mounted so terminals keep running.
  const [layouts, setLayouts] = useState<Layouts>(() => {
    const restored = prefs.get<boolean>("workspace.restore") === false ? { workspaces: [], active: null } : loadLayouts();
    const last = restored.workspaces.find((w) => w.id === restored.active);
    if (last && !localStorage.getItem("wmux.lastFolder")) keep("wmux.lastFolder", workspaceFolder(last));
    // Keep every saved tab and split, but wait for a click before mounting an editor.
    return { ...restored, active: null, workspaces: restored.workspaces.map((w) => ({ ...w, root: panes(w.root).reduce((root, pane) => {
      const active = pane.surfaces.find((s) => s.id === pane.active);
      if (active?.kind !== "file" && active?.kind !== "diff") return root;
      const start = pane.surfaces.find((s) => s.kind === "start") ?? newSurface.start();
      return updatePane(root, pane.id, (p) => ({ ...p, active: start.id, surfaces: p.surfaces.includes(start) ? p.surfaces : [...p.surfaces, start] }));
    }, w.root) })) };
  });
  const layoutsRef = useRef(layouts);
  const setL = useCallback((change: (l: Layouts) => Layouts) => {
    layoutsRef.current = change(layoutsRef.current);
    setLayouts(layoutsRef.current);
  }, []);
  // Saved workspaces, with the tabs they had when last open.
  const [saved, setSaved] = useState<WorkspaceState[]>(loadSaved);
  const [workspaceHistory, setWorkspaceHistory] = useState<WorkspaceState[]>(() => {
    try { const list = JSON.parse(localStorage.getItem("wmux.recentWorkspaces") ?? "[]"); return Array.isArray(list) ? list : []; }
    catch { return []; }
  });
  const homeWorkspaces = [...workspaceHistory.map((o) => layouts.workspaces.find((w) => w.id === o.id) ?? o), ...layouts.workspaces, ...saved]
    .filter((w, i, list) => list.findIndex((x) => x.id === w.id) === i);
  const [homeFolder, setHomeFolder] = useState(() => localStorage.getItem("wmux.lastFolder") || recent[0]?.path || (layouts.workspaces[0] ? workspaceFolder(layouts.workspaces[0]) : ""));
  const selectHomeFolder = (path: string) => { setHomeFolder(path); keep("wmux.lastFolder", path); };
  useEffect(() => {
    setWorkspaceHistory((old) => {
      const active = layouts.workspaces.find((w) => w.id === layouts.active);
      const list = [...(active ? [active] : []), ...old.map((o) => layouts.workspaces.find((w) => w.id === o.id) ?? o), ...layouts.workspaces]
        .filter((w, i, all) => all.findIndex((x) => x.id === w.id) === i);
      keep("wmux.recentWorkspaces", JSON.stringify(list));
      return list;
    });
  }, [layouts]);
  const savedRef = useRef(saved);
  const keepSaved = useCallback((change: (list: WorkspaceState[]) => WorkspaceState[]) => {
    savedRef.current = change(savedRef.current);
    setSaved(savedRef.current);
    try { storeSaved(savedRef.current); } catch { /* Storage full: kept for this window. */ }
  }, []);
  const remember = useCallback((open: WorkspaceState[]) => {
    const list = open.filter((w) => w.saved);
    if (list.length) keepSaved((old) => [...old.map((o) => list.find((w) => w.id === o.id) ?? o), ...list.filter((w) => !old.some((o) => o.id === w.id))]);
  }, [keepSaved]);
  useEffect(() => {
    const timer = setTimeout(() => { try { saveLayouts(layouts); } catch { /* Storage full: the last saved layout stays. */ } remember(layouts.workspaces); }, 300);
    return () => clearTimeout(timer);
  }, [layouts]);
  const ws = layouts.workspaces.find((w) => w.id === layouts.active);
  const folder = ws ? workspaceFolder(ws) : "";
  useEffect(() => { if (folder) selectHomeFolder(folder); }, [folder]);
  const updateWs = useCallback((change: (w: WorkspaceState) => WorkspaceState, id?: string) => {
    setL((l) => ({ ...l, workspaces: l.workspaces.map((w) => (w.id === (id ?? l.active) ? fixArea(change(w)) : w)) }));
  }, [setL]);
  useEffect(() => {
    const stop = onShortcut(async ({ id, key }) => {
      (await import("./components/browser-view")).markBrowserUsed(id);
      // The tab's pane is the one in use, though the click landed in the page.
      flushSync(() => updateWs((w) => { const at = findSurface(w.root, (s) => s.id === id); return at ? { ...w, focused: at.pane.id } : w; }));
      (document.activeElement as HTMLElement | null)?.blur();
      const held = key.split("+"), name = held.pop()!;
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name === "Space" ? " " : name, code: /^[A-Z]$/.test(name) ? `Key${name}` : /^\d$/.test(name) ? `Digit${name}` : "",
        ctrlKey: held.includes("Ctrl"), shiftKey: held.includes("Shift"), altKey: held.includes("Alt"), bubbles: true, cancelable: true }));
    });
    return () => { stop.then((off) => off()); };
  }, [updateWs]);
  const updateFolderWs = useCallback((path: string, change: (w: WorkspaceState) => WorkspaceState, owner?: string) => {
    setL((l) => {
      const owns = (w: WorkspaceState) => !!owner && !!findSurface(w.root, (s) => s.id === owner || (s.kind === "task" && s.taskId === owner));
      const matches = (w: WorkspaceState) => hasFolder(w, path) || !!findSurface(w.root, (s) => s.kind === "task" && samePath(ref.current.tasks[s.taskId]?.folder ?? "", path));
      const target = l.workspaces.find((w) => w.id === l.active && owns(w)) ?? l.workspaces.find(owns)
        ?? l.workspaces.find((w) => w.id === l.active && matches(w)) ?? l.workspaces.find(matches);
      return { ...l, workspaces: l.workspaces.map((w) => w === target ? fixArea(change(w)) : w) };
    });
  }, [setL, ref]);

  const openFolder = useCallback((path: string) => {
    setL((l) => {
      const found = l.workspaces.find((w) => w.id === l.active && hasFolder(w, path)) ?? l.workspaces.find((w) => hasFolder(w, path));
      if (found) return { ...l, active: found.id, workspaces: l.workspaces.map((w) => w === found ? { ...w, lastFolder: path } : w) };
      const created = savedRef.current.find((w) => hasFolder(w, path)) ?? newWorkspace(path, viewRef.current.areaLeft);
      return { ...l, workspaces: [...l.workspaces, { ...created, lastFolder: path }], active: created.id };
    });
    setRecent((list) => [{ path, opened: Date.now() }, ...list.filter((r) => !samePath(r.path, path))].slice(0, 20));
    const opened = layoutsRef.current.workspaces.find((w) => w.id === layoutsRef.current.active);
    for (const folder of opened?.folders ?? [path]) send({ op: "sessions", folder });
  }, [setL]);
  const goHome = useCallback(() => setL((l) => ({ ...l, active: null })), [setL]);
  const closeWorkspace = async (id: string) => {
    let w = layoutsRef.current.workspaces.find((x) => x.id === id);
    if (!w) return;
    if (!await settleUnsaved(unsavedIn(w, panes(w.root).flatMap((p) => p.surfaces)))) return;
    w = layoutsRef.current.workspaces.find((x) => x.id === id);
    if (!w) return;
    remember([w]);
    setL((l) => {
      const workspaces = l.workspaces.filter((x) => x.id !== id);
      return { workspaces, active: l.active === id ? (workspaces[workspaces.length - 1]?.id ?? null) : l.active };
    });
  };
  const toggleSaved = (w: WorkspaceState) => {
    updateWs((x) => ({ ...x, saved: !w.saved }), w.id);
    if (w.saved) keepSaved((list) => list.filter((o) => o.id !== w.id));
    else remember([{ ...w, saved: true }]);
  };
  const chooseFolder = useCallback(async () => {
    const path = await pickFolder(() => { void chooseFolder(); });
    if (path) openFolder(path);
  }, [openFolder, pickFolder]);
  const openRecentWorkspace = (w: WorkspaceState) => {
    setL((l) => ({ ...l, active: w.id, workspaces: l.workspaces.some((x) => x.id === w.id) ? l.workspaces : [...l.workspaces, w] }));
    for (const path of w.folders) send({ op: "sessions", folder: path });
    const path = workspaceFolder(w);
    if (path) {
      selectHomeFolder(path);
      setRecent((list) => [{ path, opened: Date.now() }, ...list.filter((r) => !samePath(r.path, path))].slice(0, 20));
    }
  };
  const newHomeWorkspace = async () => {
    const path = await pickFolder(() => { void newHomeWorkspace(); });
    if (!path) return;
    openRecentWorkspace(newWorkspace(path, viewRef.current.areaLeft));
  };
  const addHomeFolder = chooseFolder;
  const addWorkspaceFolder = async (id: string) => {
    const path = await pickFolder(() => { void addWorkspaceFolder(id); });
    if (!path) return;
    updateWs((w) => addFolder(w, path), id);
    send({ op: "sessions", folder: path });
    send({ op: "skills", folder: path });
  };
  const removeWorkspaceFolder = (id: string, path: string) => updateWs((w) => removeFolder(w, path), id);
  const chooseWorkspaceFolder = (w: WorkspaceState, select: (folder: string) => void) => {
    if (w.folders.length === 1) { select(w.folders[0]); return; }
    openNextMenu(w.folders.map((folder) => ({ label: folderName(folder), hint: folder,
      run: () => { updateWs((x) => ({ ...x, lastFolder: folder }), w.id); select(folder); } })));
  };

  /** Focuses a tab that matches, or opens a new one in the focused pane (or in a new split). */
  const show = useCallback((match: (s: Surface) => boolean, make: () => Surface, split?: "row" | "col") => {
    updateWs((w) => {
      const hit = findSurface(w.root, match);
      if (hit) return { ...w, root: updatePane(w.root, hit.pane.id, (p) => ({ ...p, active: hit.surface.id })), focused: hit.pane.id,
        ...(w.area?.pane === hit.pane.id ? { area: { ...w.area, open: true } } : {}), ...(w.zoomed && w.zoomed !== hit.pane.id ? { zoomed: undefined } : {}) };
      const made = make();
      const surface = made.folder ? made : made.kind === "file" || made.kind === "diff" ? { ...made, folder: fileFolder(w, made.path) }
        : made.kind === "terminal" || made.kind === "browser" ? { ...made, folder: workspaceFolder(w) } : made;
      // Chats belong beside the work area, not in it.
      if (w.focused === w.area?.pane && (surface.kind === "task" || surface.kind === "start")) w = { ...w, zoomed: undefined, focused: panes(w.root).find((p) => p.id !== w.area?.pane)?.id ?? w.focused };
      if (split) {
        const pane = newPane(surface);
        return { ...w, root: splitPane(w.root, w.focused, split, pane), focused: pane.id };
      }
      return { ...w, root: addSurface(w.root, w.focused, surface) };
    });
  }, [updateWs]);

  useEffect(() => {
    const open = (event: Event) => {
      const { url, folder } = (event as CustomEvent<{ url: string; folder: string }>).detail;
      show(() => false, () => ({ ...newSurface.browser(), url, folder }));
    };
    window.addEventListener("wmux:open-browser", open);
    return () => window.removeEventListener("wmux:open-browser", open);
  }, [show]);

  const selectTask = useCallback((id: string) => {
    const task = ref.current.tasks[id];
    if (!task) return;
    const owns = (w: WorkspaceState) => !!findSurface(w.root, (s) => s.kind === "task" && s.taskId === id);
    const owner = layoutsRef.current.workspaces.find((w) => w.id === layoutsRef.current.active && owns(w)) ?? layoutsRef.current.workspaces.find(owns);
    if (owner) setL((l) => ({ ...l, active: owner.id }));
    else if (!layoutsRef.current.workspaces.some((w) => w.id === layoutsRef.current.active && hasFolder(w, task.folder))) openFolder(task.folder);
    updateWs((w) => hasFolder(w, task.folder) ? { ...w, lastFolder: task.folder } : w);
    show((s) => s.kind === "task" && s.taskId === id, () => newSurface.task(id));
    dispatch({ type: "select", id });
  }, [dispatch, ref, show, openFolder, setL, updateWs]);

  const [panel, setPanel] = useState<"notifications" | null>(null);
  // Bottom terminal panel per workspace, like VS Code and Zed. Once opened it stays mounted so shells keep running.
  const [dock, setDock] = useState<Record<string, { open: boolean; height?: number; width?: number }>>(() => readPref("wmux.dock", {}, isObj));
  // Panel sizes are shared by every workspace, so they stay as the user set them when switching, closing and reopening.
  // Until the first resize: the active workspace's size from before sizes were shared, else the default.
  const [panelSize, setPanelSize] = useState<{ height?: number; setting?: number; width?: number; agents?: number }>(() => readPref("wmux.panelSize", (() => {
    const id = layouts.active ?? "", old = readPref<Record<string, { width?: number }>>("wmux.agentSide", {}, isObj)[id];
    return { height: dock[id]?.height, width: dock[id]?.width, agents: old?.width };
  })(), isObj));
  useEffect(() => keep("wmux.panelSize", JSON.stringify(panelSize)), [panelSize]);
  useEffect(() => keep("wmux.dock", JSON.stringify(dock)), [dock]);
  // A panel is mounted (and its shells started) only once it has been open in this run: a closed panel costs nothing.
  const [dockUsed, setDockUsed] = useState<Record<string, true>>({});
  useEffect(() => {
    const opened = Object.keys(dock).filter((k) => dock[k]?.open && !dockUsed[k]);
    if (opened.length) setDockUsed((d) => ({ ...d, ...Object.fromEntries(opened.map((k) => [k, true as const])) }));
  }, [dock, dockUsed]);
  // Terminal last moved from the editor area into each workspace's panel.
  const [adopted, setAdopted] = useState<Record<string, { key: string; name?: string; shell?: string; folder?: string }[]>>({});
  const [panelRequest, setPanelRequest] = useState<Record<string, PanelRequest>>({});
  const [dockMax, setDockMax] = useState<Record<string, boolean>>({});
  /** New or split terminal in the panel, from the keyboard. Opens the panel when hidden. */
  const askPanel = (wsId: string, kind: PanelRequest["kind"]) => {
    setPanelRequest((r) => ({ ...r, [wsId]: { kind, n: (r[wsId]?.n ?? 0) + 1 } }));
    setDock((d) => ({ ...d, [wsId]: { ...d[wsId], open: true } }));
  };
  const terminalWindow = (root: string) => {
    openFileWindow({ folder: root, path: "", kind: "terminal" }).catch((error) => toast({ title: "Could not open a window", body: String(error), tone: "error" }));
  };
  const forgetAdopted = (wsId: string, list: { key: string }[]) =>
    setAdopted((a) => ({ ...a, [wsId]: (a[wsId] ?? []).filter((t) => !list.some((x) => x.key === t.key)) }));
  /** Moves terminal tabs from the panes into the terminal panel; their shells keep running. */
  const terminalsToPanel = (wsId: string, paneId: string, list: Surface[]) => {
    const w = layoutsRef.current.workspaces.find((x) => x.id === wsId);
    const entries = list.flatMap((s) => (s.kind === "terminal" ? [{ key: s.session ?? s.id, name: s.title, shell: s.shell, folder: w ? surfaceFolder(w, s) : s.folder }] : []));
    setAdopted((a) => ({ ...a, [wsId]: [...(a[wsId] ?? []), ...entries] }));
    setDock((d) => ({ ...d, [wsId]: { ...d[wsId], open: true } }));
    updateWs((x) => ({ ...list.reduce((y, s) => closeSurface(y, paneId, s.id), x), closed: x.closed }), wsId);
  };
  const openTerminalTab = (wsId: string, moved?: { key: string; name?: string; shell?: string; folder?: string }, paneId?: string) => {
    const w = layoutsRef.current.workspaces.find((x) => x.id === wsId);
    if (!w) return;
    const open = (folder: string) => updateWs((x) => ({ ...x, focused: paneId ?? x.focused, root: addSurface(x.root, paneId ?? x.focused, newSurface.terminal(undefined, moved?.name, moved?.key, moved?.shell, folder)) }), wsId);
    if (moved) open(moved.folder ?? workspaceFolder(w));
    else chooseWorkspaceFolder(w, open);
    // A later move back must count as a new one.
    if (moved) forgetAdopted(wsId, [moved]);
  };
  const dockPos = (prefs.get<string>("terminal.panelPosition") || "bottom") as "bottom" | "left" | "right";
  const defaultHeight = prefs.get<number>("terminal.panelHeight");
  // A drag holds until the height in Settings is changed, which is also a choice by the user.
  const dockHeight = panelSize.height && (panelSize.setting ?? defaultHeight) === defaultHeight ? panelSize.height : defaultHeight;
  const toggleDock = (id?: string) => {
    const target = id ?? layoutsRef.current.active;
    if (!target) return;
    setDockMax((m) => ({ ...m, [target]: false }));
    setDock((d) => ({ ...d, [target]: { open: !d[target]?.open } }));
  };
  // Alerts printed by programs in a terminal (OSC 9/99/777 or bell), keyed by terminal tab, cleared when you look at it.
  const [termAlerts, setTermAlerts] = useState<Record<string, TerminalAlert & { folder: string; at: number }>>({});
  const clearAlert = (surfaceId: string) => setTermAlerts((a) => {
    if (!a[surfaceId]) return a;
    const { [surfaceId]: _, ...rest } = a;
    return rest;
  });
  const [approvalFor, setApprovalFor] = useState<string | null>(null);
  // Agents page: detection results and running actions (install, add or remove MCP server).
  const [agentsInfo, setAgentsInfo] = useState<AgentsInfo | null>(null);
  const [agentPending, setAgentPending] = useState<Record<string, string>>({});
  const agentRequests = useRef(new Map<string, Record<string, unknown>>());
  const onAgentAction = (id: string, payload: Record<string, unknown>) => {
    agentRequests.current.set(id, payload);
    setAgentPending((p) => ({ ...p, [id]: `${payload.agent}:${payload.key}` }));
    send({ op: "agent_action", id, ...payload });
  };
  const [homeSettings, setHomeSettings] = useState<PageId | null>(null);
  const [workers, setWorkers] = useState<Record<string, Worker>>({});
  // Right sidebar per workspace, full height like an editor's secondary sidebar: delegated workers as tabs.
  const [agentSide, setAgentSide] = useState<Record<string, { ids: string[]; active: string; open: boolean; width: number }>>(() => readPref("wmux.agentSide", {}, isObj));
  useEffect(() => keep("wmux.agentSide", JSON.stringify(agentSide)), [agentSide]);
  const openWorker = (id: string) => {
    const wsId = layoutsRef.current.active;
    if (!wsId) return;
    const w = layoutsRef.current.workspaces.find((x) => x.id === wsId);
    if (w && findSurface(w.root, (s) => s.kind === "worker" && s.workerId === id)) {
      show((s) => s.kind === "worker" && s.workerId === id, () => newSurface.worker(id));
      return;
    }
    setAgentSide((all) => {
      const cur = all[wsId] ?? { ids: [], active: "", open: true, width: 440 };
      return { ...all, [wsId]: { ...cur, ids: cur.ids.includes(id) ? cur.ids : [...cur.ids, id], active: id, open: true } };
    });
  };
  const [skillsByFolder, setSkillsByFolder] = useState<Record<string, Skill[]>>({});
  const [claudeCommands, setClaudeCommands] = useState<string[]>(() => readPref<string[]>("wmux.claudeCommands", [], isStrList));
  useEffect(() => keep("wmux.claudeCommands", JSON.stringify(claudeCommands)), [claudeCommands]);
  // Extra folders for the next thread, per main folder.
  const [draftDirs, setDraftDirs] = useState<Record<string, string[]>>({});

  const run = useCallback((task: Task, prompt: string, extra: Record<string, unknown> = {}, speaker?: string) => {
    const to = providerOf(task.model, meta.models);
    // The model was switched to the other provider, which knows nothing about this chat yet.
    if (task.provider && task.provider !== to && (extra.handoff || task.conversation.length) && !task.simulateLimit) {
      const turns = Math.ceil(task.conversation.length / 2);
      dispatch({ type: "handoff", id: task.id, handoff: { from: task.provider, to, model: task.model, shared: [
        ...(turns ? [`${turns} earlier ${turns === 1 ? "exchange" : "exchanges"} of this chat`] : []),
        ...(extra.handoff ? ["Your request", ...(task.turn.trim() ? [`What ${task.provider} wrote so far`] : []), "Git status"] : []),
        `The folder with its ${task.files.length ? `${task.files.length} changed ${task.files.length === 1 ? "file" : "files"}` : "files"}`] } });
      speaker = undefined;
    }
    dispatch({ type: "turn", id: task.id, prompt, speaker, quiet: task.simulateLimit });
    // Skills: Claude Code takes "/name", Codex takes "$name".
    if (providerOf(task.model, meta.models) === "Codex") {
      prompt = prompt.replace(/(^|\n)\/([\w:.-]+)/g, (all, lead, name) => { const k = skillsRef.current(task.folder).find((x) => x.name === name); return k ? `${lead}$${k.codexName ?? name}` : all; });
    }
    send({
      op: "run", id: task.id, title: task.title, ...(task.parentId ? { parent: task.parentId } : {}), model: task.model, permission: task.permission, sandbox: !!task.sandbox, folder: task.folder,
      effort: carryEffort(task.effort, meta.models.find((m) => m.name === task.model)?.efforts ?? []) ?? "",
      prompt, browser: true, delegation: !task.parentId, ...(task.dirs?.length ? { dirs: task.dirs } : {}),
      ...(task.resume && !task.conversation.length ? { resume: task.resume } : {}),
      ...(!extra.handoff && nativeResume(task, to) ? { resume: nativeResume(task, to) } : {}), ...extra,
    })?.catch((e) => dispatch({ type: "events", events: [{ id: task.id, kind: "done", error: `Could not reach the Vmux engine: ${e instanceof Error ? e.message : String(e)}` } as EngineEvent] }));
    if (task.resume) dispatch({ type: "patch", id: task.id, patch: { resume: undefined } });
  }, [dispatch, meta.models]);

  /** Tasks stopped to send their first queued message. */
  const sendNow = useRef(new Set<string>());
  const sendQueued = useCallback((id: string) => {
    const [next, ...rest] = ref.current.tasks[id]?.queued ?? [];
    if (!next) return;
    dispatch({ type: "patch", id, patch: { queued: rest } });
    const prompt = followUp(ref.current.tasks[id], next.text, skillsRef.current(ref.current.tasks[id].folder), providerOf(ref.current.tasks[id].model, meta.models));
    dispatch({ type: "user", id, text: next.text });
    run(ref.current.tasks[id], prompt);
  }, [dispatch, ref, run, meta.models]);
  /** Stops the running turn, and the agents it started. */
  const stopTask = useCallback((id: string) => {
    const task = ref.current.tasks[id];
    if (!task || (task.status !== "running" && task.status !== "attention")) return;
    for (const child of task.agentIds) stopTask(child);
    send({ op: "cancel", id });
  }, [ref]);

  const onEvents = useCallback((events: EngineEvent[]) => {
    for (const event of events) {
      if (event.kind === "meta") setMeta({ models: event.models, permissions: event.permissions });
      if (event.kind === "limits") setLimits(event);
      if (event.kind === "sessions") setSessions((all) => ({ ...all, [event.folder]: event.sessions }));
      const loose = event as unknown as { kind: string; id: string; ok?: boolean; text?: string } & AgentsInfo;
      if (loose.kind === "references" || loose.kind === "error") {
        window.dispatchEvent(new CustomEvent("wmux:found", { detail: loose }));
        const ev = loose as unknown as Partial<References> & { text?: string };
        setRefs((r) => r && r.id === loose.id ? { ...r, hits: ev.hits, total: ev.total, error: loose.kind === "error" ? `${ev.text}. Restart Vmux to load the search.` : ev.error } : r);
      }
      if (["auth", "login", "login_link", "login_problem", "logout"].includes(String(loose.kind))) onAuthEvent(loose as unknown as AuthEvent);
      if (loose.kind === "asked") window.dispatchEvent(new CustomEvent("wmux:asked", { detail: loose }));
      if (loose.kind === "restored") window.dispatchEvent(new CustomEvent("wmux:restored", { detail: loose }));
      if (loose.kind === "attached") window.dispatchEvent(new CustomEvent("wmux:attached", { detail: loose }));
      if (loose.kind === "agents") setAgentsInfo({ agents: loose.agents, npm: loose.npm });
      // Claude reports its real skill and command names when a turn starts; add any the folder scan missed.
      if (loose.kind === "claude_commands") {
        const names = (loose as unknown as { commands: string[] }).commands;
        setClaudeCommands(names);
      }
      // Delegated workers started through the Rust worker command open as a split pane in the matching folder's workspace.
      if (loose.kind === "worker") {
        const ev = loose as unknown as { worker: string; meta: Worker["meta"]; prompt: string; restored?: boolean };
        setWorkers((all) => ({ ...all, [ev.worker]: { id: ev.worker, meta: ev.meta, prompt: ev.prompt, log: "" } }));
        const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
        const cwd = norm(ev.meta.cwd);
        const target = layoutsRef.current.workspaces
          .flatMap((w) => w.folders.map((folder) => ({ w, folder })))
          .filter(({ folder }) => cwd === norm(folder) || cwd.startsWith(norm(folder) + "\\"))
          .sort((a, b) => b.folder.length - a.folder.length)[0]?.w;
        const wsId = (target ?? layoutsRef.current.workspaces.find((w) => w.id === layoutsRef.current.active))?.id;
        // Workers from before a restart keep the tabs the saved sidebar has; only new ones open it.
        if (wsId && !ev.restored) setAgentSide((all) => {
          const cur = all[wsId] ?? { ids: [], active: "", open: true, width: 440 };
          return { ...all, [wsId]: { ...cur, ids: cur.ids.includes(ev.worker) ? cur.ids : [...cur.ids, ev.worker], active: ev.worker, open: true } };
        });
      }
      if (loose.kind === "worker_log") {
        const ev = loose as unknown as { worker: string; text: string };
        setWorkers((all) => all[ev.worker] ? { ...all, [ev.worker]: { ...all[ev.worker], log: (all[ev.worker].log + ev.text).slice(-400000) } } : all);
      }
      if (loose.kind === "worker_resume") {
        const ev = loose as unknown as { worker: string };
        setWorkers((all) => all[ev.worker] ? { ...all, [ev.worker]: { ...all[ev.worker], status: undefined } } : all);
      }
      if (loose.kind === "worker_done") {
        const ev = loose as unknown as { worker: string; status: Worker["status"] };
        setWorkers((all) => all[ev.worker] ? { ...all, [ev.worker]: { ...all[ev.worker], status: ev.status } } : all);
      }
      if (loose.kind === "skills") { const ev = loose as unknown as { folder: string; skills: Skill[] }; setSkillsByFolder((all) => ({ ...all, [ev.folder]: ev.skills })); }
      if (loose.kind === "agent_action") {
        setAgentPending((p) => { const { [loose.id]: _, ...rest } = p; return rest; });
        const payload = agentRequests.current.get(loose.id);
        agentRequests.current.delete(loose.id);
        if (!loose.ok) toast({ title: "Agent setting failed", source: "Agent settings", body: loose.text || "No details.", tone: "error", action: payload ? { label: "Retry", run: () => onAgentAction(uid("retry"), payload) } : undefined });
      }
      if (event.kind === "commit_message") {
        commitWaiters.current.get(event.id)?.(event);
        commitWaiters.current.delete(event.id);
      }
    }
    const before = ref.current;
    const after = dispatch({ type: "events", events });
    for (const event of events) {
      const task = after.tasks[event.id];
      if (!task) continue;
      if (event.kind === "delegate") {
        // The parent asked for a delegated agent: create it, open it as a split beside the parent, start it.
        const model = meta.models.some((m) => m.name === event.model) ? event.model : task.model;
        const agent = newTask({
          id: uid("a"), title: event.assignment.split("\n")[0].slice(0, 96), folder: task.folder, model,
          permission: task.permission, sandbox: task.sandbox, effort: task.effort, showAgents: true, parentId: task.id, dirs: task.dirs,
          delegation: { parentId: task.id, request: event.request },
        });
        dispatch({ type: "add", task: agent });
        dispatch({ type: "user", id: agent.id, text: event.assignment });
        if (task.showAgents) updateFolderWs(task.folder, (w) => placeAgent(w, task.id, agent.id, ref.current), task.id);
        run(agent, event.assignment);
      }
      const away = ref.current.selected !== task.id;
      const open = { label: "Open", run: () => selectTask(task.id) };
      if (event.kind === "approval") notifyRef.current("approval", "Approval requested", task.title);
      if (event.kind === "done" && task.status === "paused") notifyRef.current("error", "Choose where to continue", task.title);
      if (event.kind === "done" && task.status === "error") notifyRef.current("error", "Turn stopped", task.title);
      if (event.kind === "done" && !event.stopped && task.status === "done" && !task.queued.length && !task.parentId) notifyRef.current("done", "Turn completed", task.title);
      if (event.kind === "approval" && away) toast({ title: "Approval requested", body: task.title, tone: "attention", action: open });
      if (event.kind === "done" && away && !event.stopped) {
        if (task.status === "paused") toast({ title: "Choose where to continue", body: task.title, tone: "attention", action: open });
        else if (task.status === "error") toast({ title: "Turn stopped", body: task.title, tone: "error", action: open });
        else if (task.status === "done" && !task.queued.length) toast({ title: "Turn completed", body: task.title, tone: "success", action: open });
      }
      if (event.kind === "done" && before.tasks[event.id]?.status !== task.status) {
        if (task.delegation && task.status !== "paused") {
          send({ op: "delegate_result", id: task.delegation.parentId, request: task.delegation.request,
            result: event.error || task.turn || "The agent completed without a text reply.", failed: !!event.error });
          dispatch({ type: "patch", id: task.id, patch: { delegation: undefined } });
        }
        // After Stop the queue waits, except for a message the user chose to send now.
        if (task.status === "done" && task.queued.length && (!event.stopped || sendNow.current.delete(task.id))) sendQueued(task.id);
      }
    }
  }, [dispatch, ref, run, sendQueued, meta.models, toast, updateFolderWs, selectTask]);

  useEffect(() => subscribe(onEvents), [onEvents]);
  useEffect(() => serveAgents(), []);
  const previousAgentTabs = useRef(new Set<string>());
  useEffect(() => {
    const open = new Set(layouts.workspaces.flatMap((w) => panes(w.root).flatMap((pane) =>
      pane.surfaces.flatMap((tab) => tab.kind === "browser" && tab.agent ? [tab.id] : []))));
    for (const id of previousAgentTabs.current) {
      if (!open.has(id)) {
        started.delete(id);
        forgetTab(id);
        void browserClose(id).catch(console.error);
      }
    }
    previousAgentTabs.current = open;
  }, [layouts]);

  agentHost.current = {
    task: (id) => ref.current.tasks[id],
    tabs: () => layoutsRef.current.workspaces.flatMap((w) => panes(w.root).flatMap((p) => p.surfaces.flatMap((s) => (s.kind === "browser" ? [{ tab: s, folder: s.agent ? ref.current.tasks[s.agent]?.folder ?? surfaceFolder(w, s) : surfaceFolder(w, s) }] : [])))),
    updateTab: (id, patch) => {
      const owner = layoutsRef.current.workspaces.find((w) => findSurface(w.root, (s) => s.id === id));
      if (owner) updateWs((w) => {
        const tab = findSurface(w.root, (s) => s.id === id)?.surface;
        if (tab?.kind !== "browser" || (tab.title === patch.title && tab.url === patch.url)) return w;
        return { ...w, root: replaceSurface(w.root, id, { ...tab, ...patch }) };
      }, owner.id);
    },
    addTab: (task, tab) => {
      const w = layoutsRef.current.workspaces.find((x) => findSurface(x.root, (s) => s.kind === "task" && s.taskId === task.id))
        ?? layoutsRef.current.workspaces.find((x) => x.id === layoutsRef.current.active && hasFolder(x, task.folder))
        ?? layoutsRef.current.workspaces.find((x) => hasFolder(x, task.folder));
      if (!w) return false;
      updateWs((x) => {
        const area = x.area && findPane(x.root, x.area.pane);
        const next = openArea(x, { ...tab, folder: task.folder }, viewRef.current.areaLeft, false);
        // Never takes the keyboard, a closed area stays closed, and a view the user works in stays in front.
        return { ...next, focused: x.focused, ...(area ? { area: x.area } : {}),
          ...(area && x.focused === area.id ? { root: updatePane(next.root, area.id, (p) => ({ ...p, active: area.active })) } : {}) };
      }, w.id);
      return true;
    },
  };
  useEffect(() => {
    send({ op: "meta" });
    send({ op: "workers" });
    launchFolder().then((path) => {
      if (!path) return;
      selectHomeFolder(path);
      setRecent((list) => [{ path, opened: Date.now() }, ...list.filter((r) => !samePath(r.path, path))].slice(0, 20));
    });
    for (const w of layoutsRef.current.workspaces) for (const folder of w.folders) {
      send({ op: "sessions", folder }); send({ op: "skills", folder });
    }
  }, [openFolder]);
  const skillsFor = useCallback((folder: string) => {
    const scanned = skillsByFolder[folder] ?? [];
    const known = new Set(scanned.map((k) => k.name));
    const extra: Skill[] = claudeCommands.filter((n) => !known.has(n) && n !== "compact" && n !== "rewind" && n !== "undo")
      .filter((n) => !["login", "logout"].includes(n))
      .map((name) => ({ name, description: "Claude Code command", scope: "user", providers: ["Claude Code"], kind: "command", builtIn: true }));
    const wmux: Skill[] = [{ name: "model", description: "Switch this task's model, for example /model sonnet. Handled by Vmux for both agents.", scope: "user", providers: ["Vmux"], kind: "command", builtIn: true },
      { name: "login", description: "Sign in to Claude or Codex, for example /login codex. Without a name: the provider of this task's model.", scope: "user", providers: ["Vmux"], kind: "command", builtIn: true },
      { name: "logout", description: "Sign Vmux out of Claude or Codex. Your terminal login stays.", scope: "user", providers: ["Vmux"], kind: "command", builtIn: true },
      { name: "account", description: "Show and change the signed-in accounts in Settings.", scope: "user", providers: ["Vmux"], kind: "command", submit: true },
      { name: "compact", description: "Replace the earlier conversation with a summary. Handled by Vmux for both agents.", scope: "user", providers: ["Vmux"], kind: "command", submit: true },
      { name: "rewind", description: "Go back to an earlier message, with or without the files. Also Escape twice in an empty message box.", scope: "user", providers: ["Vmux"], kind: "command", submit: true }];
    for (const m of meta.models) wmux.push({ name: `model ${m.name}`, description: "", scope: "user", providers: [m.provider], kind: "command", submit: true, efforts: m.efforts });
    return [...wmux, ...scanned, ...extra];
  }, [skillsByFolder, claudeCommands, meta.models]);
  const skills = useMemo(() => skillsFor(folder), [skillsFor, folder]);
  const skillsRef = useRef(skillsFor);
  skillsRef.current = skillsFor;
  const sessionFolders = JSON.stringify([...new Set([...recent.map((r) => r.path), ...homeWorkspaces.flatMap((w) => w.folders),
    ...Object.values(state.tasks).map((t) => t.folder), ...(homeFolder ? [homeFolder] : [])])]);
  useEffect(() => {
    for (const folder of JSON.parse(sessionFolders) as string[]) send({ op: "sessions", folder });
  }, [sessionFolders]);
  // Projects opened in a terminal from outside the workspace, so their branch shows too.
  const [terminalFolders, setTerminalFolders] = useState<string[]>([]);
  const repos = useGitFolders([...(homeFolder ? [homeFolder] : []), ...layouts.workspaces.flatMap((w) => [...w.folders,
    ...panes(w.root).flatMap((p) => p.surfaces.flatMap((s) => s.kind === "task" && state.tasks[s.taskId] ? [state.tasks[s.taskId].folder] : s.kind === "terminal" && s.folder ? [s.folder] : []))]), ...terminalFolders], ws ? [...ws.folders,
    ...panes(ws.root).flatMap((p) => p.surfaces.flatMap((s) => s.kind === "task" && s.id === p.active && state.tasks[s.taskId] ? [state.tasks[s.taskId].folder] : s.kind === "terminal" && s.id === p.active && s.folder ? [s.folder] : [])), ...terminalFolders]
    : homeFolder ? [homeFolder] : []);
  const gitFor = (folder: string) => ({ status: repos.statuses[folder] ?? null, error: repos.errors[folder], loading: repos.loading[folder], refresh: () => repos.refresh(folder) });
  /** Folder button of a terminal: opens its project and branch, so it is clear where an agent started there works. A running program cannot be
   *  moved to another folder, so choosing a project opens a new terminal there and leaves this one as it is. */
  const terminalWhere = (w: WorkspaceState, folder: string, open: (folder: string) => void) => {
    const git = gitFor(folder);
    const start = (path: string, close: () => void) => {
      close();
      if (hasFolder(w, path)) updateWs((x) => ({ ...x, lastFolder: path }), w.id);
      else setTerminalFolders((list) => (list.some((f) => samePath(f, path)) ? list : [...list, path]));
      open(path);
    };
    const item = (close: () => void) => (path: string) => ({ label: folderName(path), hint: path, run: () => start(path, close) });
    const others = projects.filter((p) => !hasFolder(w, p.path)).slice(0, 10);
    return (
      <Popover label={`Project and branch: ${folderName(folder)}${git.status?.repo ? `, ${git.status.branch || "no branch"}` : ""}`} trigger={<Folder className="size-3.5" />}
        className="interactive shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">{(close) => (
      <div role="group" aria-label="Terminal location" className="flex flex-col items-start gap-1 text-small text-muted-foreground">
        <Menu label={`Open a terminal in another project. This one started in ${folder}`} align="start" className="min-w-0 gap-2 px-2" trigger={<>
          <Folder className="size-4 shrink-0" /><span className="truncate">{folderName(folder)}</span><ChevronDown className="size-3 shrink-0" /></>}
          items={[...w.folders.map(item(close)), ...(others.length ? ["-" as const, ...others.map((p) => item(close)(p.path))] : []), "-",
            { label: "Choose folder…", run: () => { pickFolder().then((path) => path && start(path, close)); } }]} />
        {git.status?.repo && <BranchPicker folder={folder} branch={git.status.branch} onChanged={git.refresh} compact />}
      </div>)}</Popover>
    );
  };
  const generateCommit = async (folder: string) => {
    const diff = await gitChangesDiff(folder);
    if (!diff.trim()) throw new Error("No text changes to describe.");
    const id = uid("c");
    const result = new Promise<{ text: string; error?: string }>((resolve) => commitWaiters.current.set(id, resolve));
    await send({ op: "commit_message", id, folder, diff });
    const event = await result;
    if (event.error || !event.text) throw new Error(event.error || "No message returned.");
    return event.text;
  };
  useEffect(() => {
    document.title = ws ? `${wsName(ws)} - Vmux` : "Vmux";
    prefs.setFolder(folder);
    send({ op: "skills", folder });
  }, [ws?.id, ws?.name, folder]);

  const notices = useMemo(() => Object.values(state.tasks)
    .filter((t) => t.status === "attention" || t.status === "paused" || t.status === "error" || (t.status === "done" && t.unread))
    .sort((a, b) => b.updated - a.updated), [state.tasks]);
  const attention = notices.filter((t) => t.status !== "done").length;

  const openSession = (path: string, session: Session, surfaceId: string) => {
    // Already a task: go to it instead of adding another.
    const existing = Object.values(ref.current.tasks).find((t) => t.session?.id === session.id && t.session.provider === session.provider);
    if (existing) {
      const open = layoutsRef.current.workspaces.some((w) => hasFolder(w, path) && findSurface(w.root, (s) => s.kind === "task" && s.taskId === existing.id));
      if (!open) updateFolderWs(path, (w) => ({ ...w, root: replaceSurface(w.root, surfaceId, newSurface.task(existing.id)) }), surfaceId);
      selectTask(existing.id);
      return;
    }
    const model = providerOf(draftModel, meta.models) === session.provider ? draftModel : session.provider === "Codex" ? "Sol 6.2" : "Opus 5.6";
    const task = newTask({
      id: uid("t"), title: session.title, folder: path, model, permission: draftPermission, sandbox: draftSandbox, effort: draftEffort,
      showAgents: settings.showAgents, resume: { provider: session.provider, id: session.id },
      session: { provider: session.provider, id: session.id },
    });
    dispatch({ type: "add", task, select: true });
    dispatch({ type: "patch", id: task.id, patch: { messages: [{ id: Date.now(), role: "system",
      text: `Continuing ${session.provider} session "${session.title}". Send a message to pick it up. Choose another model to carry it over to that provider.` }] } });
    send({ op: "history", id: task.id, provider: session.provider, session: session.id, folder: path });
    updateFolderWs(path, (w) => ({ ...w, lastFolder: path, root: replaceSurface(w.root, surfaceId, newSurface.task(task.id)) }), surfaceId);
  };

  /** Vmux handles "/model [name]" itself, for both agents. Null when the text is something else. */
  const modelCommand = (text: string) => {
    const match = /^\/model(?:\s+(.+))?$/.exec(text.trim());
    if (!match) return null;
    // A last word that is an effort level, from the /model list.
    const words = match[1]?.trim().split(/\s+/) ?? [];
    const effortWord = words.length > 1 && /^(low|medium|high|xhigh|max|ultra)$/i.test(words[words.length - 1]) ? words.pop()!.toLowerCase() : null;
    if (effortWord) match[1] = words.join(" ");
    const names = meta.models.map((m) => m.name);
    const want = match[1]?.trim().toLowerCase();
    const model = want ? names.find((n) => n.toLowerCase() === want) ?? names.find((n) => n.toLowerCase().includes(want))
      // Any other model ID the provider knows.
      ?? (/^(claude|gpt|codex)-[\w.[\]-]+$/.test(want) ? want : undefined) : undefined;
    const effort = effortWord === null ? null : carryEffort(effortWord, meta.models.find((m) => m.name === model)?.efforts ?? []);
    return { model, effort, note: model ? `Model set to ${model}${effort ? `, ${EFFORT[effort]?.[0] ?? effort}` : ""}, also for new tasks` : `${want ? `No model matches "${match[1]}". ` : ""}Type /model and a name: ${names.join(", ")}` };
  };

  /** "/login", "/logout" and "/account", for either provider. Null when the text is something else. */
  const accountCommand = (text: string, model: string) => {
    const match = /^\/(login|logout|account)(?:\s+(\S+))?\s*$/i.exec(text.trim());
    if (!match) return null;
    const verb = match[1].toLowerCase();
    if (verb === "account") { recheckAuth(); openSettings("agents"); return "Accounts are in Settings > Agents."; }
    const want = match[2]?.toLowerCase();
    const provider = !want ? providerOf(model, meta.models) : PROVIDERS.find((p) => p.toLowerCase().includes(want) || (want === "claude" && p === "Claude Code"));
    if (!provider || !PROVIDERS.includes(provider)) return `Type /${verb} claude or /${verb} codex.`;
    if (verb === "logout") { signOut(provider); return `Signing Vmux out of ${provider}. Your terminal login stays.`; }
    signIn(provider); openSettings("agents");
    return `Signing in to ${provider}. Finish in Settings > Agents. To use another account, sign out first or choose Switch account there.`;
  };

  const startTask = (path: string, text: string, surfaceId: string) => {
    const account = accountCommand(text, draftModel);
    if (account) { toast({ title: "Accounts", body: account, tone: "attention" }); return; }
    const command = modelCommand(text);
    if (command) {
      if (command.model) setDefaultModel(command.model);
      if (command.model && command.effort !== null) setDraftEffort(command.effort);
      else toast({ title: "Pick a model", body: command.note, tone: "attention" });
      return;
    }
    const task = newTask({
      id: uid("t"), title: text.split("\n")[0].slice(0, 96), folder: path, model: draftModel, permission: draftPermission, sandbox: draftSandbox, effort: draftEffort,
      showAgents: settings.showAgents, simulateLimit: settings.simulateLimit, dirs: draftDirs[path],
    });
    setDraftDirs((d) => ({ ...d, [path]: [] }));
    dispatch({ type: "add", task, select: true });
    dispatch({ type: "user", id: task.id, text });
    updateFolderWs(path, (w) => ({ ...w, lastFolder: path, root: replaceSurface(w.root, surfaceId, newSurface.task(task.id)) }), surfaceId);
    run(task, text);
  };

  const homeStartSurface = (path: string) => {
    openFolder(path);
    const start = newSurface.start();
    updateWs((w) => {
      const pane = w.focused === w.area?.pane ? panes(w.root).find((p) => p.id !== w.area?.pane) : findPane(w.root, w.focused);
      const target = pane ?? panes(w.root)[0];
      return { ...w, focused: target.id, zoomed: undefined, root: addSurface(w.root, target.id, start) };
    });
    return start.id;
  };
  const homeSession = (path: string, session: Session) => {
    const existing = Object.values(ref.current.tasks).find((t) => [t.session, t.native, t.resume].some((s) => s?.id === session.id && s.provider === session.provider));
    if (existing) selectTask(existing.id);
    else openSession(path, session, homeStartSurface(path));
  };
  const startHomeTask = (text: string) => {
    if (homeFolder) startTask(homeFolder, text, homeStartSurface(homeFolder));
  };

  /** Follow-ups send the whole conversation again, so a summary makes each of them smaller. */
  const compacting = useRef(new Set<string>());
  const compact = async (task: Task) => {
    if (compacting.current.has(task.id)) return;
    const from = task.conversation;
    if (!from.length) { dispatch({ type: "note", id: task.id, text: "Nothing to compact yet." }); return; }
    compacting.current.add(task.id);
    dispatch({ type: "note", id: task.id, text: "Compacting the conversation…" });
    try {
      const summary = await ask(`Summarize this conversation between a user and a coding agent, so that the agent can continue from the summary alone. Keep: what the user wants and any rules they gave, decisions and their reasons, files changed and how, commands and results that matter, what is unfinished. Plain text, complete but brief. Reply with the summary only.\n\n<conversation>\n${from.map(([who, text]) => `${who}: ${text}`).join("\n\n")}\n</conversation>`, task.model, task.folder);
      dispatch({ type: "compacted", id: task.id, from, summary: summary.trim() });
    } catch (e) {
      dispatch({ type: "note", id: task.id, text: `Not compacted: ${e instanceof Error ? e.message : e}` });
    }
    compacting.current.delete(task.id);
  };

  const editMessage = (task: Task, message: number, text: string) => {
    const before = ref.current.tasks[task.id];
    if (before.status === "running" || before.status === "attention") return;
    dispatch({ type: "edit", id: task.id, message, text });
    const now = ref.current.tasks[task.id];
    if (now !== before) run(now, followUp(now, text, skillsRef.current(now.folder), providerOf(now.model, meta.models)));
  };

  const sendMessage = (task: Task, text: string) => {
    if (text.trim() === "/compact") { compact(task); return; }
    const account = accountCommand(text, task.model);
    if (account) { dispatch({ type: "note", id: task.id, text: account }); return; }
    if (text.trim() === "/clear") {
      if (task.status === "running" || task.status === "attention") { dispatch({ type: "note", id: task.id, text: "Stop the agent before clearing the chat." }); return; }
      void askFirst({ title: "Clear this chat?", body: "The conversation will be removed.", action: "Clear chat", danger: true }).then((yes) => {
        if (!yes) return;
        send({ op: "close", id: task.id });
        dispatch({ type: "cleared", id: task.id });
      });
      return;
    }
    const command = modelCommand(text);
    if (command) {
      if (command.model) { dispatch({ type: "patch", id: task.id, patch: { model: command.model, ...(command.effort !== null ? { effort: command.effort } : {}) } }); setDefaultModel(command.model); if (command.effort !== null) setDraftEffort(command.effort); }
      dispatch({ type: "note", id: task.id, text: command.note });
      return;
    }
    if (task.status === "running" || task.status === "attention") {
      dispatch({ type: "patch", id: task.id, patch: { queued: [...task.queued, { id: uid("q"), text }] } });
      return;
    }
    dispatch({ type: "user", id: task.id, text });
    run(task, followUp(task, text, skillsRef.current(task.folder), providerOf(task.model, meta.models)));
  };

  const continueWith = (task: Task, model: string) => {
    // Never start a turn without a model: metadata may still be loading.
    if (!model.trim()) { toast({ title: "Choose a model first", body: "Models are still loading.", tone: "attention" }); return; }
    const previous = { task: task.prompt, source: task.provider, history: task.turn };
    dispatch({ type: "patch", id: task.id, patch: { model, simulateLimit: false } });
    const updated = ref.current.tasks[task.id];
    run(updated, task.prompt, { prompt: "", handoff: previous }, `Continued with ${model}`);
  };

  const decide = (task: Task, allow: boolean) => {
    if (!task.approval) return;
    send({ op: "approve", id: task.id, request: task.approval.request, allow });
    dispatch({ type: "patch", id: task.id, patch: { approval: undefined, status: "running" } });
    setApprovalFor(null);
  };

  const toggleAgents = (task: Task) => {
    const showing = !task.showAgents;
    dispatch({ type: "patch", id: task.id, patch: { showAgents: showing } });
    updateFolderWs(task.folder, (w) => {
      let next = w;
      for (const agentId of task.agentIds) {
        const hit = findSurface(next.root, (s) => s.kind === "task" && s.taskId === agentId);
        if (showing && !hit) next = placeAgent(next, task.id, agentId, ref.current);
        if (!showing && hit) next = closeSurface(next, hit.pane.id, hit.surface.id);
      }
      return next;
    }, task.id);
  };

  // Pane actions on the focused pane of the active workspace.
  /** Splitting stops before panes get too small to use; the user is told why nothing happened. */
  const roomToSplit = (paneId: string, dir: "row" | "col") => {
    if (canSplit(paneId, dir)) return true;
    toast({ title: "Not enough room to split", body: `Close a pane or make this one ${dir === "row" ? "wider" : "taller"} first.`, tone: "attention" });
    return false;
  };
  const split = (dir: "row" | "col", surface: Surface = newSurface.start()) => roomToSplit(layoutsRef.current.workspaces.find((x) => x.id === layoutsRef.current.active)?.focused ?? "", dir) && updateWs((w) => {
    const pane = newPane(surface);
    return { ...w, root: splitPane(w.root, w.focused, dir, pane), focused: pane.id };
  });
  /** Pinned tabs close only when asked for directly (force), not by Ctrl+W, middle click or Close All. */
  /** Unsaved files that only these tabs show. */
  const unsavedIn = (w: WorkspaceState, closing: Surface[]) => {
    const shown = (x: WorkspaceState, s: Surface) => (s.kind === "file" ? fullPath(s.path, surfaceFolder(x, s)).toLowerCase() : "");
    const kept = new Set(layoutsRef.current.workspaces.flatMap((x) => panes(x.root).flatMap((p) => p.surfaces.filter((s) => !closing.includes(s)).map((s) => shown(x, s)))));
    return closing.flatMap((s) => { const path = shown(w, s); return path && !kept.has(path) ? documentsOf(path).filter((doc) => doc.dirty) : []; });
  };
  const closeTab = (paneId: string, surfaceId: string, id?: string, force = false) => { void closeTabs(paneId, [surfaceId], id, force); };
  const closeTabs = async (paneId: string, ids: string[], id?: string, force = false) => {
    const w = layoutsRef.current.workspaces.find((x) => x.id === (id ?? layoutsRef.current.active));
    const list = w ? (findPane(w.root, paneId)?.surfaces ?? []).filter((x) => ids.includes(x.id) && (force || !x.pinned)) : [];
    if (!w || !list.length) return;
    const unsaved = unsavedIn(w, list);
    // No wait without unsaved files, so the tab closes at once.
    if (unsaved.length && !await settleUnsaved(unsaved)) return;
    for (const s of list) await closeOne(paneId, s, w.id);
  };
  const closeOne = async (paneId: string, s: Surface, id: string) => {
    const surfaceId = s.id;
    const read = () => (s.kind === "task" ? ref.current.tasks[s.taskId] : undefined);
    const asked = read();
    if (asked?.status === "running" && prefs.get<boolean>("workspace.confirmCloseRunning")
      && !await askFirst({ title: "Close this tab?", body: `"${asked.title}" is still running. The agent keeps working after its tab closes.`, action: "Close tab" })) return;
    // It may have finished while the question was open.
    const task = read();
    updateWs((x) => closeSurface(x, paneId, surfaceId), id);
    // A closed chat ends its live provider process; the engine lets a running one finish its turn first.
    if (task) send({ op: "close", id: task.id });
  };
  /** Finds a work area view wherever it is now. */
  const isView = (tab: ViewTab) => (s: Surface) => (tab === "browser" ? s.kind === "browser" : s.kind === "side" && s.tab === tab);
  const openView = (tab: ViewTab) => {
    setView((v) => (v.zen ? { ...v, zen: false } : v));
    updateWs((w) => {
      const area = w.area && findPane(w.root, w.area.pane);
      const matchesView = (s: Surface) => isView(tab)(s) && (s.kind !== "browser" || !s.agent);
      const here = area?.surfaces.find((s) => s.id === area.active && matchesView(s)) ?? area?.surfaces.find(matchesView);
      const hit = area && here ? { pane: area, surface: here } : findSurface(w.root, matchesView);
      const next = hit
        ? { ...w, root: updatePane(w.root, hit.pane.id, (q) => ({ ...q, active: hit.surface.id })), focused: hit.pane.id, ...(w.area?.pane === hit.pane.id ? { area: { ...w.area, open: true } } : {}) }
        : openArea(w, tab === "browser" ? { ...newSurface.browser(), folder: workspaceFolder(w) } : newSurface.side(tab), viewRef.current.areaLeft);
      return next.zoomed && next.zoomed !== next.focused ? { ...next, zoomed: undefined } : next;
    });
  };
  const closeArea = (id?: string) => updateWs((w) => (w.area ? { ...w, area: { ...w.area, open: false } } : w), id);
  const toggleArea = () => {
    const w = layoutsRef.current.workspaces.find((x) => x.id === layoutsRef.current.active);
    if (!w) return;
    if (!w.area) openView("files");
    else if (viewRef.current.zen) setView((v) => ({ ...v, zen: false }));
    else updateWs((x) => ({ ...x, area: x.area && { ...x.area, open: !x.area.open } }));
  };
  /** The view the open work area shows now, for the icon bar. */
  const shownView = (() => {
    const pane = ws?.area?.open && !view.zen ? findPane(ws.root, ws.area.pane) : undefined;
    const s = pane?.surfaces.find((x) => x.id === pane.active);
    return s && VIEWS.find((v) => isView(v.id)(s))?.id;
  })();
  const moveArea = (left: boolean) => {
    setView((v) => ({ ...v, areaLeft: left }));
    setL((l) => ({ ...l, workspaces: l.workspaces.map((w) => placeArea(w, left)) }));
  };
  const toggleFullscreen = async () => {
    if (!inTauri) return;
    try {
      const w = (await import("@tauri-apps/api/window")).getCurrentWindow();
      const next = !(await w.isFullscreen());
      await w.setFullscreen(next);
      setFullscreen(next);
    } catch (error) { toast({ title: "Could not change full screen", body: String(error), tone: "error", action: { label: "Retry", run: () => { void toggleFullscreen(); } } }); }
  };
  /** Puts a file reference in the chat box last used; opens a chat first when none is on screen. */
  const addToChat = (text: string) => {
    if (insertInComposer(text)) return;
    show((s) => s.kind === "task" || s.kind === "start", newSurface.start);
    setTimeout(() => insertInComposer(text), 100);
  };
  const fileMenu = (path: string, root: string, isFolder?: boolean): MenuItem[] => {
    const full = fullPath(path, root);
    const base = root.replace(/\//g, "\\").replace(/\\+$/, "") + "\\";
    const relative = full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : full;
    const reference = ws && ws.folders.length > 1 ? full : relative;
    const copy = (text: string) => navigator.clipboard.writeText(text).catch((e) => toast({ title: "Could not copy", body: String(e), tone: "error" }));
    return [
      ...(isFolder ? [] : [
        { label: "Open File", run: () => show((s) => s.kind === "file" && samePath(fullPath(s.path, s.folder ?? root), full), () => ({ ...newSurface.file(full), folder: root })) },
        { label: "Open to the Side", run: () => updateWs((x) => {
          const added = newPane({ ...newSurface.file(full), folder: root });
          return { ...x, root: splitPane(x.root, x.focused, "row", added), focused: added.id };
        }) },
        "-" as const,
      ]),
      ...(!isFolder && /\.(md|markdown|mdx)$/i.test(path) ? [
        { label: "Open Preview", run: () => { show((s) => s.kind === "file" && samePath(fullPath(s.path, s.folder ?? root), full), () => ({ ...newSurface.file(full), folder: root })); jumpTo(full, { preview: true }); } },
        "-" as const,
      ] : []),
      { label: "Copy Path", hint: isFolder ? undefined : bindingKeys("copy-path").join(" / "), run: () => copy(full) },
      { label: "Copy Relative Path", run: () => copy(relative) },
      "-",
      { label: isFolder ? "Add Folder to Chat" : "Add File to Chat", run: () => addToChat(/\s/.test(reference) ? `@"${reference}"` : `@${reference}`) },
      { label: "Reveal in File Explorer", hint: isFolder ? undefined : bindingKeys("reveal-path").join(" / "), run: () => { reveal(full).catch((e) => toast({ title: "Could not open File Explorer", body: String(e), tone: "error" })); } },
      ...(isFolder ? [
        { label: "Find in Folder…", run: () => { openView("search"); setSearchRequest({ n: Date.now(), include: relative === full ? "" : relative.replace(/\\/g, "/") }); } },
      ] : [
        { label: "Reveal in Files", run: () => {
          openView("files");
          setRevealTarget({ path: full, n: Date.now() });
        } },
        "-" as const,
        { label: "Find File References", run: () => {
          const id = uid("r"), name = full.split("\\").pop() ?? full;
          setRefs({ id, name, folder: root });
          send({ op: "references", id, folder: root, name });
        } },
      ]),
    ];
  };
  // Trees, open files, git and language services hear about changes in every open folder.
  const watched = JSON.stringify(layouts.workspaces.flatMap((w) => w.folders));
  useEffect(() => watchRoots(JSON.parse(watched)), [watched]);
  // Files renamed, moved or deleted in the tree take their tabs with them.
  useEffect(() => {
    const change = (fix: (s: Surface, full: string) => Surface | null) => setL((l) => ({ ...l, workspaces: l.workspaces.map((w) => {
      let next = w;
      for (const pane of panes(w.root)) for (const s of pane.surfaces) {
        if (s.kind !== "file" && !(s.kind === "diff" && !s.revision)) continue;
        const made = fix(s, fullPath(s.path, surfaceFolder(w, s)));
        if (made === s) continue;
        next = made ? { ...next, root: replaceSurface(next.root, s.id, made) } : { ...closeSurface(next, pane.id, s.id), closed: next.closed };
      }
      return next === w ? w : fixArea(next);
    }) }));
    const moved = (e: Event) => {
      const { from, to, root } = (e as CustomEvent<{ from: string; to: string; root: string }>).detail;
      change((s, full) => s.kind === "file" && isInside(full, from) ? { ...s, path: to + full.slice(from.length), folder: root } : s);
    };
    const deleted = (e: Event) => {
      const { path } = (e as CustomEvent<{ path: string }>).detail;
      change((s, full) => isInside(full, path) && !isDirty(full) ? null : s);
    };
    window.addEventListener("wmux:file-moved", moved);
    window.addEventListener("wmux:file-deleted", deleted);
    return () => { window.removeEventListener("wmux:file-moved", moved); window.removeEventListener("wmux:file-deleted", deleted); };
  }, [setL]);
  // Ctrl+click on a file link in the editor.
  useEffect(() => {
    const open = (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      show((s) => s.kind === "file" && s.path.toLowerCase() === path.toLowerCase(), () => newSurface.file(path));
    };
    window.addEventListener("wmux:open-file", open);
    return () => window.removeEventListener("wmux:open-file", open);
  }, [show]);
  // Requests from the file editor: text for the chat, a search, a command for a terminal.
  const fromEditor = useRef({ chat: (_: { path: string; folder: string; after: string } | { text: string }) => {}, search: (_: { text: string }) => {}, terminal: (_: { command: string; name: string; folder: string }) => {} });
  fromEditor.current = {
    chat: (from) => {
      if ("text" in from) { addToChat(from.text); return; }
      const { path, folder, after } = from;
      const base = folder.replace(/\//g, "\\").replace(/\\+$/, "") + "\\", full = fullPath(path, folder);
      const inside = ws?.folders.length === 1 && full.toLowerCase().startsWith(base.toLowerCase());
      addToChat(`${mention(inside ? full.slice(base.length) : full)}${after ? ` ${after}` : ""}`);
    },
    search: ({ text }) => { openView("search"); setSearchRequest({ n: Date.now(), text }); },
    terminal: ({ command, name, folder }) => updateWs((x) => ({ ...x, root: addSurface(x.root, x.focused, newSurface.terminal(command, name, undefined, undefined, folder)) })),
  };
  useEffect(() => {
    const on = { "wmux:add-to-chat": (e: Event) => fromEditor.current.chat((e as CustomEvent).detail), "wmux:search": (e: Event) => fromEditor.current.search((e as CustomEvent).detail), "wmux:run-in-terminal": (e: Event) => fromEditor.current.terminal((e as CustomEvent).detail) };
    for (const [name, run] of Object.entries(on)) window.addEventListener(name, run);
    return () => { for (const [name, run] of Object.entries(on)) window.removeEventListener(name, run); };
  }, []);
  /** Opens a file of the workspace, or shows its tab, at a line. */
  const openAt = (path: string, folder: string, line?: number, column?: number) => {
    show((s) => s.kind === "file" && samePath(fullPath(s.path, s.folder ?? folder), path), () => ({ ...newSurface.file(path), folder }));
    jumpTo(path, line ? { line, column } : { focus: true });
  };
  /** Settings open as a tab in the focused pane, or over the home page when no folder is open. */
  const openSettings = (page?: PageId) => {
    if (!layoutsRef.current.active) { setHomeSettings(page ?? "appearance"); return; }
    updateWs((w) => {
      const hit = findSurface(w.root, (s) => s.kind === "settings");
      if (hit) return { ...w, focused: hit.pane.id, root: replaceSurface(w.root, hit.surface.id, newSurface.settings(page)) };
      return { ...w, root: addSurface(w.root, w.focused, newSurface.settings(page)) };
    });
  };
  /** Starts a custom agent in a new terminal tab: environment lines first, then the command. */
  const runCustomAgent = (agent: CustomAgent) => {
    if (agent.env.split(/\r?\n/).some((line) => line.trim() && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(line.trim()))) { toast({ title: "Invalid environment", body: "Use one NAME=value per line.", tone: "error" }); return; }
    const env = agent.env.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes("="))
      .map((l) => { const i = l.indexOf("="); return `$env:${l.slice(0, i).trim()}='${l.slice(i + 1).replace(/'/g, "''")}'`; });
    const startup = [...env, [agent.command, agent.args].filter(Boolean).join(" ")].join("; ");
    if (!layoutsRef.current.active) { toast({ title: "Open a folder first", body: "Custom agents run in a terminal in the open folder.", tone: "attention" }); return; }
    setHomeSettings(null);
    const w = layoutsRef.current.workspaces.find((x) => x.id === layoutsRef.current.active);
    if (w) chooseWorkspaceFolder(w, (folder) => updateWs((x) => ({ ...x, root: addSurface(x.root, x.focused, newSurface.terminal(startup, agent.name, undefined, "powershell.exe", folder)) }), w.id));
  };
  const focusPane = (paneId: string, id?: string) => {
    updateWs((w) => ({ ...w, focused: paneId }), id);
    const w = layoutsRef.current.workspaces.find((x) => x.id === (id ?? layoutsRef.current.active));
    const pane = w && findPane(w.root, paneId);
    const active = pane?.surfaces.find((s) => s.id === pane.active);
    if (active) clearAlert(active.id);
    if (active?.kind === "task") dispatch({ type: "select", id: active.taskId });
    const root = active?.kind === "task" ? ref.current.tasks[active.taskId]?.folder : active && w ? surfaceFolder(w, active) : undefined;
    if (root && w && active?.kind !== "start" && active?.kind !== "side" && active?.kind !== "settings" && hasFolder(w, root)) updateWs((x) => ({ ...x, lastFolder: root }), w.id);
  };
  const toggleTerminal = () => {
    const w = layoutsRef.current.workspaces.find((x) => x.id === layoutsRef.current.active);
    if (w) chooseWorkspaceFolder(w, (folder) => show((s) => s.kind === "terminal" && samePath(surfaceFolder(w, s), folder), () => newSurface.terminal(undefined, undefined, undefined, undefined, folder), "col"));
  };
  const jumpToAttention = () => {
    const alert = Object.entries(termAlerts).sort((a, b) => b[1].at - a[1].at)[0];
    if (alert) {
      for (const w of layoutsRef.current.workspaces) {
        const hit = findSurface(w.root, (s) => s.id === alert[0]);
        if (hit) { setL((l) => ({ ...l, active: w.id })); handlers(w).onSelect(hit.pane.id, hit.surface.id); return; }
      }
    }
    const next = notices.find((t) => t.status === "attention" || t.status === "paused") ?? notices[0];
    if (next) selectTask(next.id);
  };

  const reopenTab = (id?: string) => {
    const w = layoutsRef.current.workspaces.find((x) => x.id === (id ?? layoutsRef.current.active));
    const entry = w?.closed?.at(-1);
    if (!w || !entry) return;
    updateWs((x) => {
      const next = reopenSurface(x);
      return entry.area ? placeArea(next, viewRef.current.areaLeft) : next;
    }, w.id);
    if (entry.surface.kind === "terminal") toast({ title: "Terminal restarted", body: "Reopened terminal starts a new shell. The closed process is not restored.", source: "Reopen closed editor" });
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.defaultPrevented || (e.target as HTMLElement | null)?.closest?.("[data-shortcut-recorder]")) return;
    const command = bindingCommand(e);
    if (!command || command.id === "palette") return;
    const id = command.id;
    const zoomKey = id.startsWith("zoom-");
    // Terminal typing stays local.
    if ((e.target as HTMLElement | null)?.closest?.(".terminal-host") && !terminalPasses(e, id)) return;
    if (document.querySelector('[aria-modal="true"]:not([data-exiting])') && !zoomKey) return;
    if (command.where === "Workspace" && !ws) return;
    e.preventDefault();
    if (id === "open") chooseFolder();
    else if (id === "settings") openSettings();
    else if (zoomKey) {
      const at = document.activeElement as HTMLElement | null;
      const pane = ws && findPane(ws.root, ws.focused);
      const terminalTab = pane?.surfaces.find((s) => s.id === pane.active)?.kind === "terminal";
      const [key, base, min, max, step] = textSize(!!at?.closest(".terminal-host") || (terminalTab && !at?.matches("input, textarea")));
      const now = Number(prefsRef.current.values[key]) || base;
      prefsRef.current.set(key, id === "zoom-reset" ? base : Math.min(max, Math.max(min, now + (id === "zoom-out" ? -step : step))), "user");
    }
    else if (id === "fullscreen") toggleFullscreen();
    else if (id === "rail") setView((v) => (v.zen ? { ...v, zen: false } : { ...v, rail: !v.rail }));
    else if (id === "newfolder") setNewFolderOpen(true);
    else if (id === "unread") jumpToAttention();
    else if (id.startsWith("workspace-")) {
      const target = layoutsRef.current.workspaces[Number(id.slice(10)) - 1];
      if (target) setL((l) => ({ ...l, active: target.id }));
    }
    else if (!ws) return;
    else if (id === "area") toggleArea();
    else if (id === "goto") setGotoOpen(true);
    else if (id === "goto-symbol") setSymbolsOpen(true);
    else if (id === "nav-back" || id === "nav-forward") {
      const place = movePlace(id === "nav-back" ? -1 : 1);
      if (place) openAt(place.path, place.folder, place.line, place.column);
    }
    else if (id === "view-search") {
      // The selected word or line is what to look for.
      const picked = window.getSelection()?.toString().trim() ?? "";
      openView("search");
      if (picked && picked.length <= 200 && !picked.includes("\n")) setSearchRequest({ n: Date.now(), text: picked });
    }
    else if (id === "copy-path" || id === "reveal-path") {
      const pane = findPane(ws.root, ws.focused);
      const surface = pane?.surfaces.find((x) => x.id === pane.active);
      if (surface?.kind === "file" || surface?.kind === "diff") for (const item of fileMenu(surface.path, surfaceFolder(ws, surface))) {
        if (item !== "-" && item.label === (id === "copy-path" ? "Copy Path" : "Reveal in File Explorer")) item.run();
      }
    }
    else if (id === "terminal") toggleDock();
    else if (id === "terminal-new") askPanel(ws.id, "new");
    else if (id === "terminal-window") chooseWorkspaceFolder(ws, terminalWindow);
    else if (id === "terminal-split") askPanel(ws.id, "split");
    else if (id.startsWith("view-")) openView(id.slice(5) as ViewTab);
    else if (id === "split-right" || id === "split-down") split(id === "split-right" ? "row" : "col");
    else if (id === "new") updateWs((w) => ({ ...w, root: addSurface(w.root, w.focused, newSurface.start()) }));
    else if (id === "tab-next" || id === "tab-previous") {
      if ((e.target as HTMLElement | null)?.closest?.("[data-terminal-panel]")) { askPanel(ws.id, id === "tab-next" ? "next" : "previous"); return; }
      updateWs((w) => ({ ...w, root: updatePane(w.root, w.focused, (p) => {
        const at = p.surfaces.findIndex((s) => s.id === p.active), count = p.surfaces.length;
        return { ...p, active: p.surfaces[(at + (id === "tab-next" ? 1 : -1) + count) % count].id };
      }) }));
    }
    else if (id === "close") { const pane = findPane(ws.root, ws.focused); if (pane) closeTab(pane.id, pane.active); }
    else if (id === "reopen") reopenTab();
    else if (id === "zoom") updateWs((w) => ({ ...w, zoomed: w.zoomed ? undefined : w.focused }));
    else if (id === "focus-next" || id === "focus-previous") focusPane(neighborPane(ws.root, ws.focused, id === "focus-next" ? 1 : -1));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("[data-shortcut-recorder]") || bindingCommand(e)?.id === "palette") return;
      keys.current(e);
      // Browser shortcuts an app should not have: a reload would close every terminal, print makes no sense.
      if ((e.target as HTMLElement | null)?.closest?.(".terminal-host")) { if (e.key === "F5") e.preventDefault(); return; }
      if (e.key === "F5" || (e.ctrlKey && !e.altKey && !e.shiftKey && ["r", "p", "j"].includes(e.key.toLowerCase()))) e.preventDefault();
    };
    // The browser's right-click menu never shows. Text fields, the terminal and selected text get the
    // app's own menu with Cut, Copy, Paste and Select all; menus opened by components stop the event first.
    const onMenu = (e: MouseEvent) => {
      e.preventDefault();
      const at = e.target as HTMLElement | null;
      const field = at?.closest<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
      const term = at?.closest<HTMLElement>(".terminal-host");
      const picked = window.getSelection()?.toString() ?? "";
      const selected = field ? (field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)) : picked;
      if (!field && !term && !picked) return;
      const editable = !!field && !field.readOnly && !field.disabled;
      const copy = () => { if (selected) navigator.clipboard.writeText(selected).catch(() => {}); };
      const paste = async () => {
        const text = await navigator.clipboard.readText().catch(() => "");
        if (!text) return;
        if (field) { field.focus(); document.execCommand("insertText", false, text); return; }
        // xterm reads pastes from its hidden textarea's paste event.
        const input = term?.querySelector<HTMLTextAreaElement>("textarea");
        if (!input) return;
        const data = new DataTransfer(); data.setData("text/plain", text);
        input.focus(); input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      };
      const items: MenuItem[] = [
        ...(editable ? [{ label: "Cut", hint: "Ctrl+X", disabled: !selected, run: () => { copy(); field!.focus(); document.execCommand("delete"); } }] : []),
        { label: "Copy", hint: "Ctrl+C", disabled: !selected, run: copy },
        ...(editable || term ? [{ label: "Paste", hint: "Ctrl+V", run: () => { paste(); } }] : []),
        ...(field ? ["-" as const, { label: "Select all", hint: "Ctrl+A", run: () => { field.focus(); field.select(); } }] : []),
      ];
      openMenu(e as unknown as Parameters<typeof openMenu>[0], items);
    };
    window.addEventListener("contextmenu", onMenu);
    // Caught before the terminal, which would otherwise swallow them.
    const onZoom = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("[data-shortcut-recorder]")) return;
      const id = bindingCommand(e)?.id;
      const terminal = !!(e.target as HTMLElement | null)?.closest?.(".terminal-host");
      if (id && (terminal ? terminalPasses(e, id) : id.startsWith("zoom-") || id.startsWith("terminal") || id.startsWith("view-") || id.startsWith("tab-") || id.startsWith("nav-"))) {
        e.stopImmediatePropagation(); keys.current(e);
      }
    };
    // Ctrl + mouse wheel zooms too: terminal font over a terminal, the text of chats, code and diffs elsewhere. Image viewer zooms the image itself.
    let wheelAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || (e.target as HTMLElement | null)?.closest(".image-stage")) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const now = performance.now();
      if (now - wheelAt < 60) return; // one step per wheel notch on high-resolution wheels
      wheelAt = now;
      const inTerminal = !!(e.target as HTMLElement | null)?.closest(".terminal-host");
      const [key, base, min, max, step] = textSize(inTerminal);
      const current = Number(prefsRef.current.values[key]) || base;
      prefsRef.current.set(key, Math.min(max, Math.max(min, current + (e.deltaY < 0 ? step : -step))), "user");
    };
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("keydown", onZoom, true);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("contextmenu", onMenu); window.removeEventListener("wheel", onWheel, true); window.removeEventListener("keydown", onZoom, true); window.removeEventListener("keydown", onKey); };
  }, []);

  const models = meta.models;
  const permissions = meta.permissions;

  const surfaceInfo = (s: Surface, w: WorkspaceState): SurfaceInfo => {
    if (s.kind === "task") {
      const t = state.tasks[s.taskId];
      if (!t) return { title: "Removed task" };
      return { title: t.title, icon: <StatusDot outcome={t.outcome} status={t.status} />, attention: t.status === "attention" || t.status === "paused" };
    }
    if (s.kind === "start") return { title: "New task" };
    if (s.kind === "terminal") return { title: (s.title ?? "Terminal") + (termAlerts[s.id]?.body ? `: ${termAlerts[s.id].body}` : ""), attention: !!termAlerts[s.id] };
    if (s.kind === "settings") return { title: "Settings", icon: <Settings className="size-3" /> };
    if (s.kind === "worker") {
      const wk = workers[s.workerId];
      return { title: wk ? `${wk.meta.provider === "codex" ? "Codex" : "Claude"} worker, ${wk.meta.model}` : "Worker", icon: <StatusDot status={!wk?.status ? "running" : wk.status.status === "done" ? "done" : "error"} /> };
    }
    if (s.kind === "side") return { title: VIEWS.find((v) => v.id === s.tab)?.label ?? "View", icon: <span className="flex [&>svg]:size-3">{VIEWS.find((v) => v.id === s.tab)?.icon}</span>, badge: s.tab === "changes" ? w.folders.reduce((n, root) => n + (gitFor(root).status?.changes.length ?? 0), 0) : undefined };
    if (s.kind === "browser") return { title: s.title || s.url || "Browser" };
    return { title: folderName(s.path) + (s.kind !== "diff" ? "" : s.revision ? ` (${s.revision.after.slice(0, 8)})` : " (changes)") };
  };

  const handlers = (w: WorkspaceState): PaneHandlers => ({
    focused: w.focused,
    zoomed: w.zoomed,
    hidden: (id) => (w.zoomed && findPane(w.root, w.zoomed) ? id !== w.zoomed : !!w.area && id === w.area.pane && (!w.area.open || view.zen)),
    area: w.area?.pane,
    tools: (pane) => {
      const s = pane.surfaces.find((x) => x.id === pane.active);
      return s?.kind === "terminal" && terminalWhere(w, surfaceFolder(w, s), (folder) => openTerminalTab(w.id, { key: uid("t"), folder }, pane.id));
    },
    areaMenu: () => VIEWS.map((v) => ({ label: v.label, hint: v.keys, run: () => openView(v.id) })),
    onAreaClose: () => closeArea(w.id),
    onZoom: (paneId) => updateWs((x) => ({ ...x, focused: paneId, zoomed: x.zoomed === paneId ? undefined : paneId }), w.id),
    info: (s) => (s.kind === "file" ? { ...surfaceInfo(s, w), dirty: isDirty(fullPath(s.path, surfaceFolder(w, s))) } : surfaceInfo(s, w)),
    onFocus: (paneId) => focusPane(paneId, w.id),
    onSelect: (paneId, surfaceId) => {
      updateWs((x) => ({ ...x, focused: paneId, root: updatePane(x.root, paneId, (p) => ({ ...p, active: surfaceId })), ...(x.area?.pane === paneId ? { area: { ...x.area, open: true } } : {}), ...(x.zoomed && x.zoomed !== paneId ? { zoomed: undefined } : {}) }), w.id);
      clearAlert(surfaceId);
      const pane = findPane(w.root, paneId);
      const s = pane?.surfaces.find((x) => x.id === surfaceId);
      if (s?.kind === "task") dispatch({ type: "select", id: s.taskId });
      const root = s?.kind === "task" ? ref.current.tasks[s.taskId]?.folder : s ? surfaceFolder(w, s) : undefined;
      if (root && s?.kind !== "start" && s?.kind !== "side" && s?.kind !== "settings" && hasFolder(w, root)) updateWs((x) => ({ ...x, lastFolder: root }), w.id);
    },
    onClose: (paneId, surfaceId) => closeTab(paneId, surfaceId, w.id),
    menu: (pane, s) => {
      const at = pane.surfaces.findIndex((x) => x.id === s.id);
      const close = (list: Surface[], force = false) => { void closeTabs(pane.id, list.map((x) => x.id), w.id, force); };
      const saved = pane.surfaces.filter((x) => !x.pinned && (x.kind === "diff" || (x.kind === "file" && !isDirty(fullPath(x.path, surfaceFolder(w, x))))));
      // A file or diff opens a second copy in the new pane; other tabs hold live state, so they move.
      const copy = s.kind === "file" ? () => ({ ...newSurface.file(s.path), folder: surfaceFolder(w, s) }) : s.kind === "diff" ? () => ({ ...newSurface.diff(s.path, s.staged), folder: surfaceFolder(w, s), ...(s.revision ? { revision: s.revision } : {}) } as Surface) : null;
      const split = (dir: "row" | "col") => roomToSplit(pane.id, dir) && updateWs((x) => {
        if (!copy) return moveSurface(x, pane.id, s.id, pane.id, dir === "row" ? "right" : "bottom");
        const added = newPane(copy());
        return { ...x, root: splitPane(x.root, pane.id, dir, added), focused: added.id };
      }, w.id);
      const toWindow = async (move: boolean) => {
        if (s.kind !== "file" && s.kind !== "diff") return;
        if (move && s.kind === "file" && isDirty(fullPath(s.path, surfaceFolder(w, s)))) {
          toast({ title: "Save the file first", body: "A new window opens the saved file.", tone: "attention" });
          return;
        }
        try {
          await openFileWindow({ folder: surfaceFolder(w, s), path: s.path, kind: s.kind, ...(s.kind === "diff" ? { staged: s.staged, revision: s.revision } : { viewer: s.viewer }) });
          if (move) closeTab(pane.id, s.id, w.id, true);
        } catch (error) { toast({ title: "Could not open a window", body: String(error), tone: "error" }); }
      };
      const reopenWith = () => {
        if (s.kind !== "file") return;
        const full = fullPath(s.path, surfaceFolder(w, s)), now = s.viewer ?? defaultViewer(s.path);
        const use = (viewer: "text" | "edit" | "image") => {
          if (viewer === now) return;
          updateWs((x) => ({ ...x, root: replaceSurface(x.root, s.id, { ...s, viewer }) }), w.id);
        };
        const item = (viewer: "text" | "edit" | "image", label: string) => ({ label, hint: viewer === now ? "Current" : undefined, run: () => use(viewer) });
        openNextMenu([
          item("text", "Code Viewer (read only)"),
          item("edit", /\.(md|markdown|mdx)$/i.test(s.path) ? "Markdown Editor" : "Text Editor"),
          ...(defaultViewer(s.path) === "image" ? [item("image", "Image Viewer")] : []),
          "-",
          { label: "Default Windows App", run: async () => {
            if (/\.(exe|com|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|msi|msc|scr|pif|lnk|url|reg|hta|jar|py|pyw|cpl)$/i.test(full) && !await askFirst({ title: "Open this file in Windows?", body: `Windows may run ${full} instead of showing it.`, action: "Open" })) return;
            openExternal(full).catch((error) => toast({ title: "Could not open the file", body: String(error), tone: "error" }));
          } },
        ]);
      };
      const alone = !copy && pane.surfaces.length === 1;
      return [
        { label: "Close", hint: s.id === pane.active ? bindingKeys("close").join(" / ") : undefined, run: () => close([s], true) },
        { label: "Close Others", disabled: pane.surfaces.length < 2, run: () => close(pane.surfaces.filter((x) => x.id !== s.id)) },
        { label: "Close to the Right", disabled: at === pane.surfaces.length - 1, run: () => close(pane.surfaces.slice(at + 1)) },
        { label: "Close Saved", disabled: !saved.length, run: () => close(saved) },
        { label: "Close All", run: () => close(pane.surfaces) },
        { label: "Reopen Closed Editor (terminals restart)", hint: bindingKeys("reopen").join(" / "), disabled: !w.closed?.length, run: () => reopenTab(w.id) },
        "-",
        ...(s.kind === "file" || s.kind === "diff" ? [...fileMenu(s.path, surfaceFolder(w, s)).slice(s.kind === "file" ? 3 : 0), "-" as const] : []),
        { label: s.pinned ? "Unpin" : "Pin", run: () => updateWs((x) => ({ ...x, root: togglePin(x.root, pane.id, s.id) }), w.id) },
        "-",
        { label: copy ? "Split Right" : "Move to New Pane Right", disabled: alone, run: () => split("row") },
        { label: copy ? "Split Down" : "Move to New Pane Below", disabled: alone, run: () => split("col") },
        ...(copy ? ["-" as const,
          { label: "Move into New Window", run: () => { toWindow(true); } },
          { label: "Copy into New Window", run: () => { toWindow(false); } }] : []),
        ...(s.kind === "terminal" ? ["-" as const, { label: "Move Terminal into Panel", run: () => {
          terminalsToPanel(w.id, pane.id, [s]);
        } }] : []),
        ...(s.kind === "file" ? ["-" as const, { label: "Reopen Editor With…", run: reopenWith }] : []),
      ];
    },
    terminalMenu: (pane) => [
      { label: "Open Terminal Panel", hint: "Ctrl+`", run: () => setDock((d) => ({ ...d, [w.id]: { open: true } })) },
      { label: "Open Terminal in Editor Area", run: () => openTerminalTab(w.id, undefined, pane.id) },
    ],
    onPin: (paneId, surfaceId) => updateWs((x) => ({ ...x, root: togglePin(x.root, paneId, surfaceId) }), w.id),
    onSplit: (paneId, dir) => roomToSplit(paneId, dir) && updateWs((x) => {
      const pane = newPane(newSurface.start());
      return { ...x, root: splitPane(x.root, paneId, dir, pane), focused: pane.id };
    }, w.id),
    // The terminal button opens the bottom terminal panel, like VS Code, not a tab.
    onNewTab: (paneId, kind) => kind === "terminal"
      ? setDock((d) => ({ ...d, [w.id]: { open: true } }))
      : updateWs((x) => ({ ...x, focused: paneId, root: addSurface(x.root, paneId, newSurface.start()) }), w.id),
    onDropItem: (item, toPane, zone, index) => {
      updateWs((x) => {
        const next = dropSurfaces(x, item.surfaces, item.pane, toPane, zone, index);
        // The whole work area was dragged to a new place: it stays the work area.
        const moved = x.area && item.pane === x.area.pane && zone !== "center" && !findPane(next.root, x.area.pane);
        return moved ? { ...next, area: { pane: next.focused, open: true } } : next;
      }, w.id);
      item.taken?.();
    },
    onResize: (splitId, sizes) => updateWs((x) => ({ ...x, root: setSizes(x.root, splitId, sizes) }), w.id),
    render: (s, pane, visible) => {
      if (s.kind === "start") {
        return (
          <SkillsContext.Provider value={skillsFor(workspaceFolder(w))}><Welcome
            folder={workspaceFolder(w)} folders={w.folders} onSelectFolder={(folder) => updateWs((x) => ({ ...x, lastFolder: folder }), w.id)}
            onFolder={chooseFolder} models={models} permissions={permissions}
            branch={gitFor(workspaceFolder(w)).status?.branch ?? ""}
            onNewFolder={() => setNewFolderOpen(true)}
            sessions={<FolderSessions
              tasks={state.order.map((id) => state.tasks[id]).filter((t) => t && !t.parentId && samePath(t.folder, workspaceFolder(w)))}
              sessions={sessions[workspaceFolder(w)] ?? []} loading={!sessions[workspaceFolder(w)]}
              onTask={(id) => updateWs((x) => ({ ...x, root: replaceSurface(x.root, s.id, newSurface.task(id)) }), w.id)}
              onSession={(session) => openSession(workspaceFolder(w), session, s.id)} />}
            model={draftModel} permission={draftPermission} onModel={setDefaultModel} onPermission={setDraftPermission} sandbox={draftSandbox} onSandbox={setDraftSandbox} effort={draftEffort} onEffort={setDraftEffort}
            onStart={(text) => startTask(workspaceFolder(w), text, s.id)}
            onBranchChanged={gitFor(workspaceFolder(w)).refresh}
            dirs={<FolderChips main={workspaceFolder(w)} dirs={draftDirs[workspaceFolder(w)] ?? []}
              onChange={(dirs) => setDraftDirs((d) => ({ ...d, [workspaceFolder(w)]: dirs }))} />}
          /></SkillsContext.Provider>
        );
      }
      if (s.kind === "terminal") {
        return (
          <Suspense fallback={<p className="p-4 text-small text-muted-foreground">Starting terminal…</p>}>
            <TerminalSurface shell={s.shell} id={s.session ?? s.id} cwd={surfaceFolder(w, s)} active={visible} startup={s.startup} onExit={() => closeTab(pane.id, s.id, w.id, true)} onAlert={(alert) => {
              const seen = visible && document.hasFocus() && layoutsRef.current.active === w.id && pane.id === w.focused;
              if (seen) return;
              setTermAlerts((a) => ({ ...a, [s.id]: { ...alert, folder: surfaceFolder(w, s), at: Date.now() } }));
              const body = alert.body || wsName(w);
              notify("terminal", alert.title, body);
              toast({ title: alert.title, body, tone: "attention", action: { label: "Open", run: () => {
                setL((l) => ({ ...l, active: w.id }));
                handlers(w).onSelect(pane.id, s.id);
              } } });
            }} />
          </Suspense>
        );
      }
      if (s.kind === "settings") {
        return <SettingsPage page={s.page as PageId | undefined} agentsInfo={agentsInfo} pending={agentPending} onAgentAction={onAgentAction}
          onRunAgent={runCustomAgent}
          onOpenFile={(_dir, file) => show((x) => x.kind === "file" && x.path === file, () => newSurface.file(file))} />;
      }
      if (s.kind === "side" && s.tab === "files") {
        const main = fileTarget(w), shown = main.surfaces.find((y) => y.id === main.active);
        const editors = panes(w.root).flatMap((q) => q.surfaces.flatMap((y) => (y.kind === "file" ? [{
          id: y.id, path: y.path, folder: surfaceFolder(w, y), preview: !!y.tree && !y.keep && !y.pinned, active: y.id === q.active,
          select: () => updateWs((x) => ({ ...x, focused: q.id, root: updatePane(x.root, q.id, (z) => ({ ...z, active: y.id })) }), w.id),
          close: () => closeTab(q.id, y.id, w.id, true),
        }] : [])));
        return <FilesView editors={editors} folder={surfaceFolder(w, s)} folders={w.folders} name={wsName(w)} reveal={w.id === layouts.active ? revealTarget : undefined}
          current={shown?.kind === "file" ? fullPath(shown.path, surfaceFolder(w, shown)) : undefined}
          statuses={repos.statuses} onAddFolder={() => addWorkspaceFolder(w.id)} onRemoveFolder={(folder) => removeWorkspaceFolder(w.id, folder)}
          onOpen={(path, keep) => updateWs((x) => {
            const folder = fileFolder(w, path), full = fullPath(path, folder).toLowerCase();
            const known = findSurface(x.root, (y) => y.kind === "file" && fullPath(y.path, surfaceFolder(x, y)).toLowerCase() === full);
            const pane = known?.pane ?? fileTarget(x);
            const next = { ...newSurface.file(path), folder, tree: true, keep } as Surface;
            // One preview tab per pane: the next file takes its place unless it was kept, pinned or has unsaved text.
            const preview = pane.surfaces.find((y) => y.kind === "file" && y.tree && !y.keep && !y.pinned && !isDirty(fullPath(y.path, surfaceFolder(x, y))));
            const root = known ? updatePane(x.root, pane.id, (q) => ({ ...q, active: known.surface.id, surfaces: keep ? q.surfaces.map((y) => (y.id === known.surface.id ? { ...y, keep: true } as Surface : y)) : q.surfaces }))
              : preview ? updatePane(replaceSurface(x.root, preview.id, { ...next, id: preview.id }), pane.id, (q) => ({ ...q, active: preview.id }))
              : addSurface(x.root, pane.id, next);
            return { ...x, lastFolder: folder, focused: pane.id, root, ...(x.zoomed && x.zoomed !== pane.id ? { zoomed: undefined } : {}) };
          }, w.id)} />;
      }
      if (s.kind === "browser") return <BrowserView id={s.id} agent={s.agent} url={s.url} visible={visible}
        onChange={(patch) => updateWs((x) => {
          const now = findSurface(x.root, (y) => y.id === s.id)?.surface;
          return now?.kind === "browser" ? { ...x, root: replaceSurface(x.root, s.id, { ...now, ...patch }) } : x;
        }, w.id)} />;
      if (s.kind === "file") return <FileViewer key={s.viewer} viewer={s.viewer} folder={surfaceFolder(w, s)} path={s.path} onClose={() => closeTab(pane.id, s.id, w.id, true)} />;
      if (s.kind === "worker") return <WorkerView worker={workers[s.workerId]}
        from={(() => { const id = workers[s.workerId]?.meta.parentTask; const t = id ? state.tasks[id] : undefined; return t ? { title: t.title, open: () => selectTask(t.id) } : undefined; })()}
        onReply={(text) => send({ op: "worker_reply", worker: s.workerId, text })} />;
      if (s.kind === "side") {
        if (s.tab === "search") return <SearchView folders={w.folders} visible={visible} request={w.id === layouts.active ? searchRequest : undefined} onOpen={(path, line, column) => {
          const full = fullPath(path, fileFolder(w, path));
          show((x) => x.kind === "file" && fullPath(x.path, surfaceFolder(w, x)).toLowerCase() === full.toLowerCase(), () => ({ ...newSurface.file(full), folder: fileFolder(w, path) }));
          jumpTo(full, { line, column });
        }} />;
        return (
          <div className="min-h-0 flex-1 overflow-auto">
            {w.folders.map((root) => (w.folders.length === 1 || gitFor(root).status?.repo) && <section key={root} aria-label={`Source control in ${folderName(root)}`}>
              {w.folders.length > 1 && <h2 title={root} className="border-b line px-4 py-2 text-small font-medium">{folderName(root)}</h2>}
              {s.tab === "history" ? <CommitHistory folder={root} refreshKey={gitFor(root).status} onOpenCommitDiff={(path, revision) => show((x) => x.kind === "diff" && x.path === path && x.revision?.after === revision.after && samePath(surfaceFolder(w, x), root),
                  () => ({ ...newSurface.diff(path, false), folder: root, revision } as Surface))} />
                : <SourceControl git={gitFor(root)} folder={root} onGenerate={() => generateCommit(root)}
                    onOpenFile={(path) => { const full = fullPath(path, root); show((x) => x.kind === "file" && samePath(fullPath(x.path, surfaceFolder(w, x)), full), () => ({ ...newSurface.file(full), folder: root })); }}
                    onOpenDiff={(c, staged) => show((x) => x.kind === "diff" && !x.revision && x.path === c.path && samePath(surfaceFolder(w, x), root) && x.staged === staged, () => ({ ...newSurface.diff(c.path, staged), folder: root }))} />}
            </section>)}
            {w.folders.length > 1 && !w.folders.some((root) => gitFor(root).status?.repo) && <p className="p-4 text-small text-muted-foreground">
              {w.folders.some((root) => !gitFor(root).status) ? "Reading repositories…" : "No git repositories in this workspace."}</p>}
          </div>
        );
      }
      if (s.kind === "diff") return <DiffViewer folder={surfaceFolder(w, s)} path={s.path} staged={s.staged} revision={s.revision} onClose={() => closeTab(pane.id, s.id, w.id, true)} />;
      const task = state.tasks[s.taskId];
      if (!task) return <p className="p-6 text-small text-muted-foreground">This task was removed.</p>;
      return (
        <SkillsContext.Provider value={skillsFor(task.folder)}><TaskView
          task={task} parent={task.parentId ? state.tasks[task.parentId] : undefined}
          models={models} permissions={permissions}
          onSend={(text) => sendMessage(task, text)}
          onOpenFile={(path) => {
            const full = fullPath(path, task.folder);
            show((x) => x.kind === "file" && samePath(fullPath(x.path, surfaceFolder(w, x)), full),
              () => ({ ...newSurface.file(full), folder: task.folder }));
          }}
          onOpenDiff={(path) => show(
            (x) => x.kind === "diff" && !x.revision && x.path === path && samePath(surfaceFolder(w, x), task.folder) && x.staged === false,
            () => ({ ...newSurface.diff(path, false), folder: task.folder })
          )}
          branch={gitFor(task.folder).status?.branch ?? ""}
          agents={task.agentIds.flatMap((id) => (state.tasks[id] ? [state.tasks[id]] : []))}
          onReview={(review, path, decision, before) => {
            // Only a rejected file is changed on disk; the engine answers with a reviewed event.
            if (decision === "rejected" || before === "rejected") send({ op: "review", id: task.id, review, path, rejected: decision === "rejected" });
            else dispatch({ type: "keep", id: task.id, review, path, keep: decision === "accepted" });
          }}
          onStop={() => stopTask(task.id)}
          onCompact={() => compact(task)}
          onEdit={(message, text) => editMessage(task, message, text)}
          state={state}
          onBackTo={(went) => { if (ref.current.tasks[task.id]?.status !== "running") dispatch({ type: "back", id: task.id, ...went }); }}
          onProblem={(title) => toast({ title, tone: "error" })}
          onUndoBack={async () => {
            const back = ref.current.tasks[task.id]?.back;
            if (!back) return;
            try {
              const done = await restoreFiles(task.id, back.undo.map((review) => ({ review })));
              const left = done.files.filter((f) => f.state === "changed" || f.state === "failed").map((f) => f.path.split("\\").pop());
              if (left.length || done.missing) toast({ title: "Some files stay as they are", body: left.length ? `Changed since: ${left.join(", ")}` : "Their copies are gone.", tone: "attention" });
              dispatch({ type: "forward", id: task.id });
            } catch (e) { toast({ title: "Could not undo", body: e instanceof Error ? e.message : String(e), tone: "error" }); }
          }}
          onVersion={(message, at) => dispatch({ type: "version", id: task.id, message, at })}
          onSendNow={(queued) => {
            dispatch({ type: "patch", id: task.id, patch: { queued: [queued, ...task.queued.filter((q) => q.id !== queued.id)] } });
            if (task.status === "running" || task.status === "attention") { sendNow.current.add(task.id); stopTask(task.id); } else sendQueued(task.id);
          }}
          onPatch={(patch) => dispatch({ type: "patch", id: task.id, patch })}
          onDecide={(allow) => decide(task, allow)}
          onContinue={(model) => continueWith(task, model)}
          onBack={() => task.parentId && selectTask(task.parentId)}
          dirs={<FolderChips main={task.folder} dirs={task.dirs ?? []} locked={!!task.parentId}
            onChange={(dirs) => dispatch({ type: "patch", id: task.id, patch: { dirs } })} />}
          agentsToggle={<>
            {Object.values(workers).filter((wk) => wk.meta.parentTask === task.id).map((wk) => (
              <button key={wk.id} title={`Delegated worker: ${wk.meta.title}`}
                onClick={() => openWorker(wk.id)}
                className="interactive flex items-center gap-1 rounded-md border line px-2 py-0.5 text-tiny text-muted-foreground hover:bg-accent hover:text-foreground">
                <StatusDot status={!wk.status ? "running" : wk.status.status === "done" ? "done" : "error"} />
                {wk.meta.provider === "codex" ? "Codex" : "Claude"}, {wk.meta.model}
              </button>
            ))}
            {!task.parentId && task.agentIds.length > 0 ? (
            <IconButton label={task.showAgents ? "Hide agent panes" : "Show agent panes"} onClick={() => toggleAgents(task)}
              className={cn(task.showAgents && "text-primary")}>
              <PanelRight className="size-4" />
            </IconButton>
          ) : null}</>}
        /></SkillsContext.Provider>
      );
    },
  });

  const layoutOptions: LayoutOption[] = [
    { group: "Show", label: "Workspaces sidebar", keys: bindingKeys("rail").join(" / "), on: view.rail, run: () => setView((v) => ({ ...v, rail: !v.rail })) },
    { group: "Show", label: "Work area", keys: bindingKeys("area").join(" / "), on: !!ws?.area?.open, disabled: !ws, run: toggleArea },
    { group: "Show", label: "Icon bar", on: view.icons, run: () => setView((v) => ({ ...v, icons: !v.icons })) },
    { group: "Show", label: "Terminal panel", keys: bindingKeys("terminal").join(" / "), on: !!ws && !!dock[ws.id]?.open, disabled: !ws, run: () => toggleDock() },
    { group: "Show", label: "Agents sidebar", on: !!ws && !!agentSide[ws.id]?.open && agentSide[ws.id].ids.length > 0, disabled: !ws || !agentSide[ws.id]?.ids.length,
      run: () => { if (ws) setAgentSide((all) => ({ ...all, [ws.id]: { ...all[ws.id], open: !all[ws.id].open } })); } },
    { group: "Workspaces sidebar position", label: "Top", on: view.railTop, run: () => setView((v) => ({ ...v, railTop: true })) },
    { group: "Workspaces sidebar position", label: "Left", on: !view.railTop && !view.railRight, run: () => setView((v) => ({ ...v, railTop: false, railRight: false })) },
    { group: "Workspaces sidebar position", label: "Right", on: !view.railTop && view.railRight, run: () => setView((v) => ({ ...v, railTop: false, railRight: true })) },
    { group: "Work area and icon bar position", label: "Left", on: view.areaLeft, run: () => moveArea(true) },
    { group: "Work area and icon bar position", label: "Right", on: !view.areaLeft, run: () => moveArea(false) },
    ...(["left", "bottom", "right"] as const).map((pos) => ({ group: "Terminal panel position", label: pos[0].toUpperCase() + pos.slice(1), on: dockPos === pos, run: () => prefs.set("terminal.panelPosition", pos, "user") })),
    { group: "Modes", label: "Zen mode: only chats and terminal", on: view.zen, run: () => setView((v) => ({ ...v, zen: !v.zen })) },
    { group: "Modes", label: "Full screen", keys: bindingKeys("fullscreen").join(" / "), on: fullscreen, run: () => { toggleFullscreen(); } },
  ];
  const focusedPane = ws && findPane(ws.root, ws.focused);
  const activeFile = focusedPane?.surfaces.find((s) => s.id === focusedPane.active)?.kind === "file";
  const commands: Command[] = [
    { id: "open", label: "Open folder…", group: "Actions", hint: "Ctrl+O", icon: <FolderOpen className="size-4" />, run: chooseFolder },
    { id: "newfolder", label: "New folder…", group: "Actions", hint: "Ctrl+Shift+N", icon: <FolderPlus className="size-4" />, run: () => setNewFolderOpen(true) },
    ...(ws ? [
      { id: "new", label: "New task tab", group: "Panes", hint: "Ctrl+T", icon: <Plus className="size-4" />, run: () => updateWs((w) => ({ ...w, root: addSurface(w.root, w.focused, newSurface.start()) })) },
      { id: "reopen", label: "Reopen closed editor (terminals restart)", group: "Panes", hint: bindingKeys("reopen").join(" / "), run: () => reopenTab() },
      { id: "split-right", label: "Split right", group: "Panes", hint: "Ctrl+D", icon: <Columns2 className="size-4" />, run: () => split("row") },
      { id: "split-down", label: "Split down", group: "Panes", hint: "Ctrl+Shift+D", icon: <Rows2 className="size-4" />, run: () => split("col") },
      { id: "zoom", label: "Toggle pane zoom", group: "Panes", hint: "Ctrl+Shift+Enter", icon: <Maximize2 className="size-4" />, run: () => updateWs((w) => ({ ...w, zoomed: w.zoomed ? undefined : w.focused })) },
      { id: "goto", label: "Go to file…", group: "Actions", hint: "Ctrl+E", icon: <FileSearch className="size-4" />, run: () => setGotoOpen(true) },
      { id: "goto-symbol", label: "Go to symbol in folder…", group: "Actions", hint: "Ctrl+Alt+O", icon: <FileSearch className="size-4" />, run: () => setSymbolsOpen(true) },
      { id: "terminal", label: "Toggle terminal panel", group: "Actions", hint: "Ctrl+`", icon: <SquareTerminal className="size-4" />, run: () => toggleDock() },
      { id: "terminal-editor", label: "Open terminal in editor area", group: "Panes", icon: <SquareTerminal className="size-4" />, run: () => { if (ws) openTerminalTab(ws.id); } },
      { id: "terminal-tab", label: "Open terminal in a split", group: "Panes", icon: <SquareTerminal className="size-4" />, run: toggleTerminal },
      { id: "nav-back", label: "Go back", group: "Actions", run: () => { const place = movePlace(-1); if (place) openAt(place.path, place.folder, place.line, place.column); } },
      { id: "nav-forward", label: "Go forward", group: "Actions", run: () => { const place = movePlace(1); if (place) openAt(place.path, place.folder, place.line, place.column); } },
      ...(activeFile ? EDITOR_COMMANDS.map(([command, label, hint]) => ({ id: `editor-${command}`, label, group: "File editor", hint, run: () => { window.dispatchEvent(new CustomEvent("wmux:editor-command", { detail: { command } })); } })) : []),
      ...["Add Last Output to Chat", "Copy Last Output", "Run Last Command Again"].map((label) => ({ id: `terminal-${label}`, label: label.charAt(0) + label.slice(1).toLowerCase(), group: "Terminal", run: () => { window.dispatchEvent(new CustomEvent("wmux:terminal-command", { detail: label })); } })),
      { id: "terminal-selection", label: "Add selected terminal text to chat", group: "Terminal", run: () => { window.dispatchEvent(new CustomEvent("wmux:terminal-command", { detail: "selection" })); } },
      { id: "commit", label: "Source control", group: "Source control", icon: <GitBranch className="size-4" />, run: () => openView("changes") },
      { id: "history", label: "Commit history", group: "Source control", icon: <GitBranch className="size-4" />, run: () => openView("history") },
    ] : []),
    { id: "unread", label: "Jump to task that needs you", group: "Actions", hint: "Ctrl+Shift+U", icon: <Bell className="size-4" />, run: jumpToAttention },
    { id: "layout", label: "Customize layout…", group: "Appearance", icon: <PanelLeft className="size-4" />, run: () => setLayoutOpen(true) },
    { id: "zen", label: "Toggle zen mode", group: "Appearance", icon: <Maximize2 className="size-4" />, run: () => setView((v) => ({ ...v, zen: !v.zen })) },
    ...(ws ? VIEWS.filter((v) => v.id === "files" || v.id === "search" || v.id === "browser").map((v) => ({ id: `view-${v.id}`, label: v.label, group: "Work area", hint: v.keys, icon: v.icon, run: () => openView(v.id) })) : []),
    { id: "home", label: "Go to home page", group: "Actions", icon: <House className="size-4" />, run: goHome },
    ...layouts.workspaces.map((w, i) => ({ id: `ws-${w.id}`, label: wsName(w), hint: i < 9 ? `Ctrl+${i + 1}` : workspaceFolder(w), group: "Workspaces", icon: <FolderOpen className="size-4" />, run: () => setL((l) => ({ ...l, active: w.id })) })),
    ...recent.filter((r) => !layouts.workspaces.some((w) => hasFolder(w, r.path))).map((r) => ({ id: `recent-${r.path}`, label: folderName(r.path), hint: r.path, group: "Recent folders", icon: <FolderOpen className="size-4" />, run: () => openFolder(r.path) })),
    { id: "notify", label: "Toggle notifications", group: "Actions", icon: <Bell className="size-4" />, run: () => setPanel((p) => (p === "notifications" ? null : "notifications")) },
    { id: "settings", label: "Open settings", group: "Settings", hint: "Ctrl+,", icon: <Settings className="size-4" />, run: () => openSettings() },
    { id: "settings-agents", label: "Configure agents", group: "Settings", icon: <Settings className="size-4" />, run: () => openSettings("agents") },
    { id: "settings-terminal", label: "Terminal settings", group: "Settings", icon: <SquareTerminal className="size-4" />, run: () => openSettings("terminal") },
    { id: "check-updates", label: "Check for updates", group: "Settings", icon: <Settings className="size-4" />, run: () => updateCheck(false) },
    { id: "settings-keys", label: "Keyboard shortcuts", group: "Settings", icon: <Settings className="size-4" />, run: () => openSettings("keybindings") },
    ...THEMES.map((t) => ({ id: `theme-${t.value}`, label: `Theme: ${t.label}`, group: "Appearance", icon: <Palette className="size-4" />, run: () => setSettings({ theme: t.value }) })),
    { id: "light", label: "Light appearance", group: "Appearance", icon: <Sun className="size-4" />, run: () => setSettings({ mode: "light" }) },
    { id: "dark", label: "Dark appearance", group: "Appearance", icon: <Moon className="size-4" />, run: () => setSettings({ mode: "dark" }) },
    ...Object.values(state.tasks).filter((t) => ws && hasFolder(ws, t.folder)).sort((a, b) => b.updated - a.updated).map((t) => ({
      id: t.id, label: t.title, group: t.parentId ? "Agents" : "Tasks", hint: statusLabel(t),
      icon: <StatusDot outcome={t.outcome} status={t.status} />, run: () => selectTask(t.id),
    })),
  ];
  const approvalTask = approvalFor ? state.tasks[approvalFor] : undefined;

  const rail = <Rail top={view.railTop} order={view.railRight ? 2 : -2}
        models={models} state={state} attention={attention + Object.keys(termAlerts).length + notificationHistory.notices.filter((n) => n.tone === "error").length} termAlerts={termAlerts} workspaces={layouts.workspaces} active={layouts.active}
        onHome={goHome} onOpenFolder={chooseFolder}
        onWorkspace={(id) => setL((l) => ({ ...l, active: id }))} onCloseWorkspace={closeWorkspace}
        saved={saved.filter((o) => !layouts.workspaces.some((w) => w.id === o.id))} onOpenSaved={openRecentWorkspace}
        onForgetSaved={(w) => keepSaved((list) => list.filter((o) => o.id !== w.id))} onToggleSaved={toggleSaved}
        onRename={(id, name) => updateWs((x) => ({ ...x, name: name.trim() || undefined }), id)}
        onAddFolder={addWorkspaceFolder}
        info={(w, x) => (x.kind === "file" ? { ...surfaceInfo(x, w), dirty: isDirty(fullPath(x.path, surfaceFolder(w, x))) } : surfaceInfo(x, w))}
        onTab={(w, paneId, surfaceId) => { setL((l) => ({ ...l, active: w.id })); handlers(w).onSelect(paneId, surfaceId); }}
        onCloseTab={(w, paneId, surfaceId) => closeTab(paneId, surfaceId, w.id, true)}
        onSelect={selectTask}
        onNotifications={() => setPanel(panel === "notifications" ? null : "notifications")}
        onSettings={() => openSettings()}
      />;
  return (
    <SkillsContext.Provider value={skills}>
    <FileMenuContext.Provider value={fileMenu}>
    <div className="flex h-full flex-col text-foreground">
    <Titlebar title={ws ? `${wsName(ws)} — Vmux` : "Vmux"} onLayout={() => setLayoutOpen(true)}>{view.rail && !view.zen && view.railTop ? rail : undefined}</Titlebar>
    <div className="app-shell flex min-h-0 flex-1">
      {view.rail && !view.zen && !view.railTop && rail}

      <div className="app-col flex min-w-0 flex-1 flex-col">
        {!ws && homeSettings && (
          <main className="surface view-enter flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl">
            <div className="flex h-9 shrink-0 items-center gap-2 border-b line px-3 text-tiny">
              <Settings className="size-3" /><span className="flex-1">Settings</span>
              <IconButton label="Close settings" onClick={() => setHomeSettings(null)}><X className="size-3.5" /></IconButton>
            </div>
            <SettingsPage page={homeSettings} agentsInfo={agentsInfo} pending={agentPending} onAgentAction={onAgentAction}
              onRunAgent={runCustomAgent} onOpenFile={() => toast({ title: "Open a folder first", body: "settings.json opens in the editor of a workspace.", tone: "attention" })} />
          </main>
        )}
        {!ws && !homeSettings && (
          <main className="surface view-enter flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl">
            <Home
              recent={projects} workspaces={homeWorkspaces} tasks={Object.values(state.tasks)} sessions={sessions}
              loading={(JSON.parse(sessionFolders) as string[]).some((folder) => !sessions[folder])}
              onOpen={openFolder} onWorkspace={openRecentWorkspace} onTask={selectTask} onSession={homeSession}
              onForget={(path) => setRecent((list) => list.filter((r) => r.path !== path))}
              onNewWorkspace={newHomeWorkspace} onAddFolder={addHomeFolder}
              onNewSession={async () => { if (!homeFolder) { const path = await pickFolder(); if (path) selectHomeFolder(path); } }}
            >
              <SkillsContext.Provider value={skillsFor(homeFolder)}><Welcome home
                folder={homeFolder} folders={[...new Set([homeFolder, ...recent.map((r) => r.path), ...homeWorkspaces.flatMap((w) => w.folders)].filter(Boolean))]}
                onSelectFolder={selectHomeFolder} onFolder={() => { pickFolder().then((path) => path && selectHomeFolder(path)); }}
                models={models} permissions={permissions} model={draftModel} permission={draftPermission}
                onModel={setDefaultModel} onPermission={setDraftPermission} sandbox={draftSandbox} onSandbox={setDraftSandbox}
                effort={draftEffort} onEffort={setDraftEffort} onStart={startHomeTask} sessions={null}
                branch={gitFor(homeFolder).status?.branch ?? ""} onBranchChanged={gitFor(homeFolder).refresh}
                dirs={<FolderChips main={homeFolder} dirs={draftDirs[homeFolder] ?? []}
                  onChange={(dirs) => setDraftDirs((d) => ({ ...d, [homeFolder]: dirs }))} />}
              /></SkillsContext.Provider>
            </Home>
          </main>
        )}
        {layouts.workspaces.map((w) => {
          return (
            <div key={w.id} className={cn("app-col min-h-0 min-w-0 flex-1 flex-row", w.id === layouts.active ? "flex" : "hidden")}>
            <div className={cn("app-col flex min-h-0 min-w-0 flex-1", dockPos === "bottom" ? "flex-col" : dockPos === "right" ? "flex-row" : "flex-row-reverse")}>
              <div className={cn("min-h-0 min-w-0 flex-1", dockMax[w.id] && dock[w.id]?.open ? "hidden" : "flex")}><PaneTree node={w.root} h={handlers(w)} /></div>
              {dock[w.id] && (dock[w.id].open || dockUsed[w.id]) && (
                <>
                  {dock[w.id].open && !dockMax[w.id] && (dockPos === "bottom"
                    ? <DockDivider value={dockHeight} min={tokenSize(40) * 3} max={Math.max(tokenSize(40) * 3, window.innerHeight - tokenSize(40) * 5)} onDrag={(dy) => setPanelSize((p) => ({ ...p, setting: defaultHeight, height: Math.min(Math.max((p.setting === defaultHeight && p.height ? p.height : dockHeight) - dy, tokenSize(40) * 3), window.innerHeight - tokenSize(40) * 5) }))} />
                    : <SideDivider label="Resize terminal panel" value={panelSize.width ?? tokenSize(20) * 21} min={tokenSize(48) * 5} max={Math.max(tokenSize(48) * 5, window.innerWidth - tokenSize(40) * 10)} direction={dockPos === "right" ? -1 : 1} onDrag={(dx) => setPanelSize((p) => ({ ...p, width: Math.min(Math.max((p.width ?? tokenSize(20) * 21) + (dockPos === "right" ? -dx : dx), tokenSize(48) * 5), window.innerWidth - tokenSize(40) * 10) }))} />)}
                  <section data-terminal-panel {...takesBack("terminal", (item) => terminalsToPanel(w.id, item.pane!, item.surfaces))} className={cn("surface overflow-hidden rounded-xl", dockMax[w.id] ? "min-h-0 min-w-0 flex-1" : "shrink-0", !dock[w.id].open && "hidden")}
                    style={dockMax[w.id] ? undefined : dockPos === "bottom" ? { height: dockHeight } : { width: panelSize.width ?? 420 }}>
                    <Suspense fallback={<p className="p-4 text-small text-muted-foreground">Starting terminal…</p>}>
                      <TerminalPanel cwd={workspaceFolder(w)} active={dock[w.id].open && w.id === layouts.active} onClose={() => toggleDock(w.id)}
                        adopt={adopted[w.id]} onToEditor={(entry) => openTerminalTab(w.id, entry)}
                        onDragged={(list) => forgetAdopted(w.id, list)} request={panelRequest[w.id]} maximized={!!dockMax[w.id]} onMaximize={() => setDockMax((m) => ({ ...m, [w.id]: !m[w.id] }))}
                        onWindow={() => chooseWorkspaceFolder(w, terminalWindow)} onSettings={() => openSettings("terminal")}
                        onError={(text) => toast({ title: "Tasks", body: text, tone: "error" })}
                        onConfigureTasks={() => {
                          setDockMax((m) => ({ ...m, [w.id]: false }));
                          ensureTasksFile(workspaceFolder(w)).then((path) => updateWs((x) => ({ ...x, root: addSurface(x.root, x.focused, { ...newSurface.file(path), viewer: "edit" } as Surface) }), w.id))
                            .catch((error) => toast({ title: "Could not open tasks.json", body: String(error), tone: "error" }));
                        }}
                        where={(folder, open) => terminalWhere(w, folder, open)}
                        actions={<>
                        <div className="segmented" role="group" aria-label="Panel position">
                          {([["left", PanelLeft, "Move panel left"], ["bottom", PanelBottom, "Move panel to bottom"], ["right", PanelRight, "Move panel right"]] as const).map(([pos, Icon, label]) => (
                            <button key={pos} title={label} aria-label={label} aria-pressed={dockPos === pos}
                              onClick={() => prefs.set("terminal.panelPosition", pos, "user")}
                              className={cn("interactive", dockPos !== pos && "text-muted-foreground hover:text-foreground")}><Icon className="size-3.5" /></button>
                          ))}
                        </div></>}
                        onAlert={(alert) => {
                          if (dock[w.id]?.open && document.hasFocus() && layoutsRef.current.active === w.id) return;
                          notify("terminal", alert.title, alert.body || wsName(w));
                          toast({ title: alert.title, body: alert.body || wsName(w), tone: "attention", action: { label: "Open", run: () => {
                            setL((l) => ({ ...l, active: w.id }));
                            setDock((d) => ({ ...d, [w.id]: { ...d[w.id], open: true } }));
                          } } });
                        }} />
                    </Suspense>
                  </section>
                </>
              )}
            </div>
            {!view.zen && agentSide[w.id]?.open && agentSide[w.id].ids.length > 0 && (() => {
              const side = agentSide[w.id];
              const setSide = (change: Partial<typeof side>) => setAgentSide((all) => ({ ...all, [w.id]: { ...all[w.id], ...change } }));
              const current = workers[side.active];
              const openAgent = (id: string) => setAgentSide((all) => {
                const cur = all[w.id];
                return { ...all, [w.id]: { ...cur, ids: cur.ids.includes(id) ? cur.ids : [...cur.ids, id], active: id, open: true } };
              });
              const dragAgents = (e: React.DragEvent, ids: string[]) => startDrag(e, {
                surfaces: ids.map((id) => newSurface.worker(id)),
                taken: () => setAgentSide((all) => {
                  const rest = all[w.id].ids.filter((x) => !ids.includes(x));
                  return { ...all, [w.id]: { ...all[w.id], ids: rest, active: rest.includes(all[w.id].active) ? all[w.id].active : rest[0] ?? "" } };
                }),
              });
              return (
                <>
                  <SideDivider value={panelSize.agents ?? side.width} min={tokenSize(20) * 15} max={Math.max(tokenSize(20) * 15, window.innerWidth - tokenSize(20) * 25)} onDrag={(dx) => setPanelSize((p) => ({ ...p, agents: Math.min(Math.max((p.agents ?? side.width) - dx, tokenSize(20) * 15), window.innerWidth - tokenSize(20) * 25) }))} />
                  {/* The task beside it keeps at least 8 × --space-64 when the window narrows; the sidebar never drops under
                      4 × --space-64 (or half the space), so neither becomes a strip. */}
                  <aside className="surface flex shrink-0 flex-col overflow-hidden rounded-xl" aria-label="Delegated agents"
                    style={{ width: `clamp(min(calc(var(--space-64) * 4), 50%), ${panelSize.agents ?? side.width}px, calc(100% - var(--space-64) * 8))` }}
                    {...takesBack("worker", (item) => {
                      item.surfaces.forEach((s) => s.kind === "worker" && openAgent(s.workerId));
                      updateWs((x) => ({ ...item.surfaces.reduce((y, s) => closeSurface(y, item.pane!, s.id), x), closed: x.closed }), w.id);
                    })}>
                    <div className="tab-strip flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b line px-1" role="tablist" draggable onDragStart={(e) => dragAgents(e, side.ids)}>
                      {side.ids.map((id) => {
                        const wk = workers[id];
                        const label = wk ? `${wk.meta.provider === "codex" ? "Codex" : "Claude"}: ${wk.meta.title}` : "Worker";
                        return (
                          <div key={id} role="tab" aria-selected={id === side.active} draggable onDragStart={(e) => dragAgents(e, [id])}
                            onAuxClick={(e) => { if (e.button === 1) setSide({ ids: side.ids.filter((x) => x !== id), active: side.active === id ? side.ids.find((x) => x !== id) ?? "" : side.active }); }}
                            className={cn("tab-fit group flex h-7 items-center gap-1 rounded-md pl-2 pr-1 text-tiny", id === side.active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
                            <button onClick={() => setSide({ active: id })} className="flex min-w-0 flex-1 items-center gap-1.5" title={label}>
                              <StatusDot status={!wk?.status ? "running" : wk.status.status === "done" ? "done" : "error"} />
                              <span className="truncate">{label}</span>
                            </button>
                            <button aria-label={`Close ${label}`} onClick={() => setSide({ ids: side.ids.filter((x) => x !== id), active: side.active === id ? side.ids.find((x) => x !== id) ?? "" : side.active })}
                              className="interactive shrink-0 rounded-sm p-0.5 hover:bg-muted"><X className="size-3" /></button>
                          </div>
                        );
                      })}
                      <span className="ml-auto" />
                      <IconButton label="Hide agents sidebar" onClick={() => setSide({ open: false })}><PanelRight className="size-4" /></IconButton>
                    </div>
                    {current ? (
                      <WorkerView worker={current}
                        from={(() => { const id = current.meta.parentTask; const t = id ? state.tasks[id] : undefined; return t ? { title: t.title, open: () => selectTask(t.id) } : undefined; })()}
                        onReply={(text) => send({ op: "worker_reply", worker: current.id, text })} />
                    ) : <p className="p-4 text-small text-muted-foreground">Pick a worker tab.</p>}
                  </aside>
                </>
              );
            })()}
            </div>
          );
        })}
      </div>

      {ws && (
        <>
          {view.icons && !view.zen && <SideRail style={{ order: view.areaLeft ? -1 : 1 }} tab={shownView} terminal={!!dock[ws.id]?.open} changes={ws.folders.reduce((n, root) => n + (gitFor(root).status?.changes.length ?? 0), 0)}
            onTab={(t) => { if (shownView === t) closeArea(); else openView(t); }} onTerminal={() => toggleDock()} />}
        </>
      )}

      <Panel open={panel === "notifications"} className="order-3 surface flex w-80 shrink-0 flex-col overflow-hidden rounded-xl">
        <Notifications
          notices={notices} tasks={state.tasks} onClose={() => setPanel(null)}
          onOpen={(task) => {
            selectTask(task.id);
            if (task.status === "attention") setApprovalFor(task.id);
          }}
        />
      </Panel>

      <Dialog
        open={!!approvalTask?.approval} onClose={() => approvalTask && decide(approvalTask, false)}
        title={`${approvalTask?.provider || "Agent"} requests permission`}
        footer={approvalTask && (
          <>
            <Button autoFocus onClick={() => decide(approvalTask, false)}>Deny</Button>
            <Button variant="primary" onClick={() => decide(approvalTask, true)}>Allow once</Button>
          </>
        )}
      >
        <p className="mb-2 text-small text-muted-foreground">{approvalTask?.title}</p>
        <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-small whitespace-pre-wrap">{approvalTask?.approval?.description}</pre>
      </Dialog>

      <CustomizeLayout view={view} dockPosition={dockPos} onApply={(preset) => {
        if (preset.view.areaLeft !== view.areaLeft) moveArea(preset.view.areaLeft);
        setView(preset.view); prefs.set("terminal.panelPosition", preset.dockPosition, "user");
      }} open={layoutOpen} options={layoutOptions} onClose={() => setLayoutOpen(false)}
        onReset={() => { setView(VIEW_DEFAULTS); if (view.areaLeft) moveArea(false); prefs.set("terminal.panelPosition", "bottom", "user"); }} />
      <CommandPalette commands={commands.map((c) => ({ ...c, ...(bindingKeys(c.id).length ? { hint: bindingKeys(c.id).join(" / ") } : {}), aliases: c.id.startsWith("theme-") ? ["theme", "appearance", "color scheme"] : undefined }))} />
      <GoToFile folders={ws?.folders ?? []} open={gotoOpen} onClose={() => setGotoOpen(false)}
        onOpen={(path, at) => openAt(path, ws ? fileFolder(ws, path) : folder, at?.line, at?.column)} />
      <FolderSymbols folders={ws?.folders ?? []} open={symbolsOpen} onClose={() => setSymbolsOpen(false)} onOpen={(path, line, column) => openAt(path, ws ? fileFolder(ws, path) : folder, line, column)} />
      <ReferencesDialog refs={refs} onClose={() => setRefs(null)} onOpen={(path, line) => {
        setRefs(null);
        const root = refs?.folder ?? (ws ? fileFolder(ws, path) : folder);
        const full = fullPath(path, root);
        show((s) => s.kind === "file" && fullPath(s.path, s.folder ?? root).toLowerCase() === full.toLowerCase(), () => ({ ...newSurface.file(full), folder: root }));
        jumpTo(full, { line });
      }} />
      <NewFolderDialog open={newFolderOpen} onClose={() => setNewFolderOpen(false)} onCreated={openFolder}
        parent={folder ? folder.replace(/[\\/][^\\/]+$/, "") : recent[0]?.path.replace(/[\\/][^\\/]+$/, "") ?? ""} />
    </div>
    </div>
    <MenuHost />
    </FileMenuContext.Provider>
    </SkillsContext.Provider>
  );
}

/** Where a file picked in the tree opens: the pane in use beside the work area, so the tree keeps its space. */
function fileTarget(w: WorkspaceState): Pane {
  const beside = panes(w.root).filter((p) => p.id !== w.area?.pane);
  return beside.find((p) => p.id === w.focused) ?? beside.find((p) => p.surfaces.some((s) => s.kind === "file")) ?? beside[0] ?? panes(w.root)[0];
}

const samePath = (a: string, b: string) => a.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === b.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** Opens a delegated agent as a pane: the first beside its parent (right), later ones stacked under the previous agent. */
function placeAgent(w: WorkspaceState, parentId: string, agentId: string, state: State): WorkspaceState {
  if (findSurface(w.root, (s) => s.kind === "task" && s.taskId === agentId)) return w;
  const pane = newPane(newSurface.task(agentId));
  const sibling = findSurface(w.root, (s) => s.kind === "task" && s.taskId !== agentId && state.tasks[s.taskId]?.parentId === parentId);
  if (sibling) return { ...w, root: splitPane(w.root, sibling.pane.id, "col", pane) };
  const parent = findSurface(w.root, (s) => s.kind === "task" && s.taskId === parentId);
  if (!parent) return w;
  return { ...w, root: splitPane(w.root, parent.pane.id, "row", pane) };
}

/** Left sidebar, like cmux's vertical tabs: one row per open workspace with its live status, then the active workspace's tasks. */
/** A workspace's own name, or its folder's. */
const wsName = (w: WorkspaceState) => w.name || folderName(w.folders[0] ?? "");

function Rail({ top, order, models, state, attention, termAlerts, workspaces, active, saved, info, onHome, onOpenFolder, onWorkspace, onCloseWorkspace, onOpenSaved, onForgetSaved, onToggleSaved, onRename, onAddFolder, onTab, onCloseTab, onSelect, onNotifications, onSettings }: {
  /** In the title bar as one row of workspace tabs, instead of a column with their tabs below them. */
  top: boolean; order: number; models: { name: string; provider: string }[]; state: State; attention: number; termAlerts: Record<string, { folder: string }>; workspaces: WorkspaceState[]; active: string | null;
  /** Saved workspaces that are closed now. */
  saved: WorkspaceState[]; info: (w: WorkspaceState, s: Surface) => SurfaceInfo;
  onHome: () => void; onOpenFolder: () => void; onWorkspace: (id: string) => void; onCloseWorkspace: (id: string) => void;
  onOpenSaved: (w: WorkspaceState) => void; onForgetSaved: (w: WorkspaceState) => void; onToggleSaved: (w: WorkspaceState) => void;
  onRename: (id: string, name: string) => void;
  onAddFolder: (id: string) => void;
  onTab: (w: WorkspaceState, paneId: string, surfaceId: string) => void; onCloseTab: (w: WorkspaceState, paneId: string, surfaceId: string) => void;
  onSelect: (id: string) => void; onNotifications: () => void; onSettings: () => void;
}) {
  const [folded, setFolded] = useState<Record<string, boolean>>(() => readPref<Record<string, boolean>>("wmux.railFolded", {}, (v) => isObj(v) && Object.values(v as object).every((x) => typeof x === "boolean")));
  useEffect(() => keep("wmux.railFolded", JSON.stringify(folded)), [folded]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const current = workspaces.find((w) => w.id === active);
  const tasksOf = (w: WorkspaceState) => state.order.map((id) => state.tasks[id]).filter((t) => t && hasFolder(w, t.folder));
  const open = current ? findAllTaskIds(current) : new Set<string>();
  const closedChats = current ? tasksOf(current).filter((t) => !t.parentId && !open.has(t.id)) : [];
  const needsOf = (w: WorkspaceState) => tasksOf(w).filter((t) => t.status === "attention" || t.status === "paused").length
    + Object.values(termAlerts).filter((a) => hasFolder(w, a.folder)).length;
  const menuOf = (w: WorkspaceState): MenuItem[] => [
    { label: "Rename", hint: "Double-click", run: () => setRenaming(w.id) },
    { label: "Add folder to workspace", run: () => onAddFolder(w.id) },
    { label: w.saved ? "Remove from saved" : "Save workspace", run: () => onToggleSaved(w) },
    "-",
    { label: "Close workspace", run: () => onCloseWorkspace(w.id) },
  ];
  const nameField = (w: WorkspaceState) => (
    <input autoFocus defaultValue={wsName(w)} aria-label="Workspace name" onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => { onRename(w.id, e.currentTarget.value); setRenaming(null); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") { e.currentTarget.value = wsName(w); e.currentTarget.blur(); }
      }}
      className="min-w-0 flex-1 rounded-sm bg-background px-1 text-body outline-none" />
  );
  if (top) return (
    <nav data-tauri-drag-region className="flex h-full min-w-0 flex-1 items-center gap-1 px-2" aria-label="Workspaces">
      <IconButton label="Home" onClick={onHome}><House className="size-4 text-primary" /></IconButton>
      <ul className="tab-strip flex min-w-0 items-center gap-1 overflow-x-auto">
        {workspaces.map((w) => {
          const needs = needsOf(w), running = tasksOf(w).some((t) => t.status === "running");
          return (
            <li key={w.id} onContextMenu={(e) => openMenu(e, menuOf(w))} onAuxClick={(e) => { if (e.button === 1) onCloseWorkspace(w.id); }}
              className={cn("tab-fit group flex h-7 items-center gap-1 rounded-md pr-1 pl-2 text-small", w.id === active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground", needs > 0 && "workspace-attention")}>
              {renaming === w.id ? nameField(w) : (
                <button aria-current={w.id === active || undefined} onClick={() => onWorkspace(w.id)} onDoubleClick={() => setRenaming(w.id)} title={`${w.folders.join("\n")}\nDouble-click to rename`} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                  {running ? <StatusDot status="running" /> : <FolderOpen className={cn("size-4 shrink-0", w.id === active && "text-primary")} />}
                  <span className="min-w-0 flex-1 truncate">{wsName(w)}</span>
                </button>
              )}
              {needs > 0 && <span className="rounded-full bg-review px-1.5 text-tiny text-primary-foreground">{needs}</span>}
              <button aria-label={`Close workspace ${wsName(w)}`} onClick={() => onCloseWorkspace(w.id)} className="interactive shrink-0 rounded-sm p-0.5 hover:bg-muted"><X className="size-3" /></button>
            </li>
          );
        })}
      </ul>
      <IconButton label="Open folder (Ctrl+O)" onClick={onOpenFolder}><Plus className="size-4" /></IconButton>
      <span data-tauri-drag-region className="h-full min-w-8 flex-1" />
      {saved.length > 0 && <Menu label="Saved workspaces" trigger={<Bookmark className="size-4" />} items={saved.map((w) => ({ label: wsName(w), hint: w.folders[0], run: () => onOpenSaved(w) }))} />}
      {closedChats.length > 0 && <Menu label="Closed chats" trigger={<MessagesSquare className="size-4" />} items={closedChats.map((t) => ({ label: t.title, hint: t.model, run: () => onSelect(t.id) }))} />}
      <IconButton label="Notifications" badge={attention} onClick={onNotifications}><Bell className="size-4" /></IconButton>
      <IconButton label="Settings" onClick={onSettings}><Settings className="size-4" /></IconButton>
    </nav>
  );
  return (
    <nav style={{ order }} className="surface flex w-64 shrink-0 flex-col rounded-xl" aria-label="Workspaces">
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <button onClick={onHome} title="Home" className="interactive -mx-2 flex min-w-0 items-center gap-2 rounded-md px-2 py-1 hover:bg-accent">
          <House className="size-4 shrink-0 text-primary" />
          <span className="truncate text-title font-semibold tracking-tight text-heading">Vmux</span>
        </button>
        <div className="flex gap-1">
          <IconButton label="Notifications" badge={attention} onClick={onNotifications}><Bell className="size-4" /></IconButton>
          <IconButton label="Settings" onClick={onSettings}><Settings className="size-4" /></IconButton>
        </div>
      </div>

      <div className="flex items-center justify-between px-4 pt-2 pb-1">
        <span className="text-tiny font-medium text-muted-foreground">Workspaces</span>
        <IconButton label="Open folder (Ctrl+O)" onClick={onOpenFolder}><Plus className="size-4" /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 pb-2">
        <ul className="flex flex-col gap-1">
          {workspaces.map((w, i) => {
            const tasks = tasksOf(w);
            const needs = needsOf(w);
            const running = tasks.filter((t) => t.status === "running").length;
            const selected = w.id === active;
            return (
              <li key={w.id}>
                <div onContextMenu={(e) => openMenu(e, menuOf(w))}
                  className={cn("group flex h-8 items-center gap-1 rounded-md pr-2 pl-1", selected ? "bg-accent" : "hover:bg-accent", needs > 0 && "workspace-attention")}>
                  <button aria-label={`${folded[w.id] ? "Show" : "Hide"} tabs of ${wsName(w)}`} aria-expanded={!folded[w.id]} onClick={() => setFolded((f) => ({ ...f, [w.id]: !f[w.id] }))}
                    className="interactive shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground">
                    {folded[w.id] ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                  </button>
                  {renaming === w.id ? nameField(w) : (
                    <button onClick={() => onWorkspace(w.id)} onDoubleClick={() => setRenaming(w.id)} title={`${w.folders.join("\n")}\nDouble-click to rename`} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                      <FolderOpen className={cn("size-4 shrink-0", selected ? "text-primary" : "text-muted-foreground")} />
                      <span className="min-w-0 flex-1 truncate text-body font-medium">{wsName(w)}</span>
                    </button>
                  )}
                  {running > 0 && <span className="shrink-0 text-tiny text-muted-foreground group-hover:hidden">{running} running</span>}
                  {needs > 0 && <span className="rounded-full bg-review px-1.5 text-tiny text-primary-foreground">{needs}</span>}
                  <button aria-label={w.saved ? `Remove ${wsName(w)} from saved` : `Save workspace ${wsName(w)}`} title={w.saved ? "Saved. Click to remove from saved" : "Save workspace"} onClick={() => onToggleSaved(w)}
                    className={cn("interactive shrink-0 rounded-sm p-0.5 hover:text-foreground", w.saved ? "text-primary" : "hidden text-muted-foreground group-hover:block group-focus-within:block")}>
                    <Bookmark className={cn("size-3", w.saved && "fill-current")} />
                  </button>
                  {i < 9 && <kbd className="text-tiny text-muted-foreground group-hover:hidden group-focus-within:hidden">^{i + 1}</kbd>}
                  <button aria-label={`Close workspace ${wsName(w)}`} onClick={() => onCloseWorkspace(w.id)}
                    className="interactive hidden shrink-0 rounded-sm p-0.5 text-muted-foreground group-hover:block group-focus-within:block hover:bg-muted hover:text-foreground"><X className="size-3" /></button>
                </div>
                {!folded[w.id] && (
                  <ul className="mt-0.5 flex flex-col pl-5" aria-label={`Open tabs in ${wsName(w)}`}>
                    {/* Work only: the views (Files, Changes, Search, Browser, History) have the icon bar. */}
                    {panes(w.root).flatMap((p) => p.surfaces.filter((x) => x.kind !== "side" && x.kind !== "browser" && x.kind !== "start").map((x) => {
                      const tab = info(w, x);
                      const shown = selected && p.active === x.id;
                      return (
                        <li key={x.id} className={cn("group/tab flex h-7 items-center gap-1 rounded-md pr-2 pl-2 text-small", shown ? "text-foreground" : "text-muted-foreground", "hover:bg-accent hover:text-foreground", shown && w.focused === p.id && "bg-accent")}>
                          <button onClick={() => onTab(w, p.id, x.id)} title={tab.title} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                            <span className="flex size-3 shrink-0 items-center justify-center">{tab.icon ?? SURFACE_ICONS[x.kind]}</span>
                            <span className="truncate">{tab.title}</span>
                          </button>
                          {tab.dirty && <span role="img" aria-label="Unsaved changes" title="Unsaved changes" className="size-2 shrink-0 rounded-full bg-foreground" />}
                          <button aria-label={`Close ${tab.title}`} onClick={() => onCloseTab(w, p.id, x.id)}
                            className="interactive hidden shrink-0 rounded-sm p-0.5 group-hover/tab:block group-focus-within/tab:block hover:bg-muted"><X className="size-3" /></button>
                        </li>
                      );
                    }))}
                  </ul>
                )}
              </li>
            );
          })}
          {!workspaces.length && <li className="px-3 py-2 text-small text-muted-foreground">Open a folder to add a workspace.</li>}
        </ul>

        {saved.length > 0 && (
          <>
            <p className="px-2 pt-4 pb-1 text-tiny font-medium text-muted-foreground">Saved workspaces</p>
            <ul className="flex flex-col gap-1">
              {saved.map((w) => (
                <li key={w.id} className="group flex h-8 items-center gap-1 rounded-md px-2 hover:bg-accent">
                  <button onClick={() => onOpenSaved(w)} title={`Open ${wsName(w)} with its tabs\n${w.folders.join("\n")}`} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                    <Bookmark className="size-4 shrink-0 text-muted-foreground" /><span className="truncate text-body">{wsName(w)}</span>
                  </button>
                  <button aria-label={`Remove ${wsName(w)} from saved`} title="Remove from saved" onClick={() => onForgetSaved(w)}
                    className="interactive hidden shrink-0 rounded-sm p-0.5 text-muted-foreground group-hover:block group-focus-within:block hover:bg-muted hover:text-foreground"><X className="size-3" /></button>
                </li>
              ))}
            </ul>
          </>
        )}

        {current && closedChats.length > 0 && (
          <>
            <p className="truncate px-2 pt-4 pb-1 text-tiny font-medium text-muted-foreground" title="Earlier chats in this workspace that have no open tab. Click one to open it again.">Closed chats in {wsName(current)}</p>
            <ul className="flex flex-col gap-1">
              {closedChats.map((task) => (
                <li key={task.id}>
                  <button onClick={() => onSelect(task.id)} title={`${task.title}\n${statusLabel(task)}, ${task.model}`}
                    className="interactive flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-small text-muted-foreground hover:bg-accent hover:text-foreground">
                    <StatusDot outcome={task.outcome} status={task.status} />
                    <span className={cn("min-w-0 flex-1 truncate", task.unread && "font-semibold text-foreground")}>{task.title}</span>
                    <ProviderIcon provider={providerOf(task.model, models, task.provider || undefined)} className="size-3" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </nav>
  );
}

/** Task ids open as tabs anywhere in a workspace. */
function findAllTaskIds(w: WorkspaceState) {
  const ids = new Set<string>();
  for (const pane of panes(w.root)) for (const s of pane.surfaces) if (s.kind === "task") ids.add(s.taskId);
  return ids;
}

/** Mounted chat boxes, so "Add File to Chat" can reach the one last used. */
function insertInComposer(text: string) {
  const target = [...composers].filter((c) => c.area()?.offsetParent && !c.area()?.disabled).sort((a, b) => b.used - a.used)[0];
  target?.insert(text);
  return !!target;
}

function Welcome({ home, onBranchChanged, dirs, folder, folders, onSelectFolder, onFolder, models, permissions, model, permission, sandbox, onSandbox, effort, onEffort, onModel, onPermission, onStart, sessions, branch, onNewFolder }: {
  home?: boolean;
  folders: string[]; onSelectFolder: (folder: string) => void;
  onBranchChanged: () => void; dirs: React.ReactNode; folder: string; onFolder: () => void; sessions: React.ReactNode; branch: string; onNewFolder?: () => void; models: Model[];
  permissions: string[]; model: string; permission: string; sandbox: boolean; onSandbox: (on: boolean) => void; effort?: string; onEffort: (effort: string | undefined) => void;
  onModel: (v: string) => void; onPermission: (v: string) => void; onStart: (text: string) => void;
}) {
  return (
    <div className={cn("flex min-h-0 flex-col p-6", home ? "border-t line" : "flex-1")}>
      {!home && <div className="mx-auto min-h-0 w-full max-w-3xl flex-1 overflow-auto pb-6">{sessions}</div>}
      <div className="mx-auto w-full max-w-3xl">
        <SignInNotices />
        {home ? <h2 className="mb-1 text-title font-semibold text-heading">New session</h2> : <h1 className="mb-1 text-heading font-semibold text-heading">New task</h1>}
        <p className="mb-4 text-small text-muted-foreground">
          Runs in the selected folder. Switch models mid-task; Vmux carries the context across providers.
        </p>
        <PromptInput effort={effort} folder={folder} onSubmit={onStart} disabled={!folder} placeholder="Describe the task. @ adds a file, / runs a skill, Enter sends."
          top={<div className="flex flex-wrap items-center gap-1 text-small text-muted-foreground">
          {folders.length > 1 ? <Dropdown label="Task folder" value={folder} title={folder}
            options={folders.map((folder) => ({ value: folder, label: folderName(folder), description: folder, icon: <Folder className="size-4" /> }))}
            onChange={onSelectFolder} /> : <button onClick={onFolder} title={folder} className="interactive flex max-w-80 items-center gap-2 rounded-md px-2 py-1 hover:bg-accent hover:text-foreground">
            <Folder className="size-4 shrink-0" /><span className="truncate">{folder ? folderName(folder) : "Choose folder"}</span>
          </button>}
          {branch && <BranchPicker folder={folder} branch={branch} onChanged={onBranchChanged} compact />}
          {dirs}
          {onNewFolder && <button onClick={onNewFolder} className="interactive flex items-center gap-2 rounded-md px-2 py-1 hover:bg-accent hover:text-foreground">
            <FolderPlus className="size-4" />New folder
          </button>}
          </div>}>
          <ModelPicker value={model} models={models} onChange={onModel} effort={effort} onEffort={onEffort} />
          <PermissionPicker value={permission} permissions={permissions} onChange={onPermission} />
          <SandboxToggle on={sandbox} onChange={onSandbox} />
        </PromptInput>
        <StatusLine folder={folder} branch={branch} model={model} provider={providerOf(model, models)} />
      </div>
    </div>
  );
}

/** The working line: what the agent does now, from the engine. Until the first event, the request
 * it works on. Elapsed time and output tokens on the right, so a wait shows progress. */
function WorkingLine({ task }: { task: Task }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const now = task.now;
  const asked = [...task.messages].reverse().find((m) => m.role === "user")?.text.split("\n").find((l) => l.trim()) ?? "";
  const text = now?.text || (asked ? `On it: ${asked.length > 70 ? `${asked.slice(0, 70)}…` : asked}` : "Starting");
  const seconds = Math.max(0, Math.round((Date.now() - (now?.since ?? task.updated)) / 1000));
  const time = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const tokens = now?.tokens ? `, ${now.tokens >= 1000 ? `${(now.tokens / 1000).toFixed(1)}k` : now.tokens} tokens` : "";
  return (
    <div className="message flex min-w-0 flex-col gap-1 text-small" role="status" aria-label="The agent is working">
      <div className="flex min-w-0 items-baseline gap-2">
        <AITextLoading key={text} texts={[text]} interval={3500} label={text}
          className={cn("min-w-0 flex-1 justify-start truncate font-medium text-muted-foreground dark:text-muted-foreground", now?.thinking && "italic")} />
        <span className="shrink-0 tabular-nums text-muted-foreground">{time}{tokens}</span>
      </div>
      {now?.sub && <code className="truncate text-muted-foreground">{now.sub}</code>}
    </div>
  );
}

/** The provider's permission request, split into tool name and input for the approval card. */
function approvalCall(task: Task) {
  const [head, ...rest] = (task.approval?.description ?? "").split(/\n\n/);
  let input: string | Record<string, string | number | boolean> = rest.join("\n\n");
  try {
    const parsed = JSON.parse(input);
    if (parsed && typeof parsed === "object") {
      input = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : v as string | number | boolean]));
    }
  } catch { /* plain text input */ }
  return {
    id: task.approval!.request, tool: head.trim().toLowerCase(), title: `${task.provider || task.model} wants to use ${head.trim()}`,
    input, state: "approval-requested" as const, destructive: /(?:\brm\s+(?:-[\w]*r[\w]*f|-[\w]*f[\w]*r)\b|\bgit\s+reset\s+--hard\b|\bdel\s+\/s\b|\bRemove-Item\b[^\r\n]*-Recurse\b|\bformat(?:\.com)?\s+[a-z]:)/i.test(typeof input === "string" ? input : JSON.stringify(input)),
  };
}

function TaskView({ state, onBackTo, onUndoBack, onProblem, branch, agents, onReview, onCompact, onEdit, onVersion, onStop, onSendNow, dirs, task, parent, models, permissions, onSend, onOpenFile, onOpenDiff, onPatch, onDecide, onContinue, onBack, agentsToggle }: {
  state: State; onBackTo: (went: Went) => void; onUndoBack: () => Promise<void>; onProblem: (text: string) => void;
  branch: string; agents: Task[]; onReview: (review: string, path: string, decision: FileDecision, before: FileDecision) => void;
  onCompact: () => void; onEdit: (message: number, text: string) => void; onVersion: (message: number, at: number) => void;
  onStop: () => void; onSendNow: (queued: Queued) => void; dirs: React.ReactNode; task: Task; parent?: Task; models: Model[]; permissions: string[];
  onSend: (text: string) => void; onPatch: (patch: Partial<Task>) => void; onDecide: (allow: boolean) => void;
  onOpenFile: (path: string) => void; onOpenDiff: (path: string) => void;
  onContinue: (model: string) => void; onBack: () => void; agentsToggle: React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [following, setFollowing] = useState(true);
  const last = task.messages[task.messages.length - 1];
  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [task.messages.length, last?.text, task.approval]);
  // Content can grow without a new message (cards, queue, images): stay at the bottom while pinned.
  useEffect(() => {
    const el = scroller.current, body = el?.firstElementChild;
    if (!el || !body) return;
    const watch = new ResizeObserver(() => { if (pinned.current) el.scrollTop = el.scrollHeight; });
    watch.observe(body);
    return () => watch.disconnect();
  }, []);
  // Follow approval requests only while the reader is at the bottom.
  useEffect(() => {
    if (!task.approval || !pinned.current) return;
    requestAnimationFrame(() => scroller.current?.querySelector("[data-approval]")?.scrollIntoView({ block: "end" }));
  }, [task.approval?.request]);
  const [showFiles, setShowFiles] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [goingBack, setGoingBack] = useState<Message | undefined>();
  const [listing, setListing] = useState(false);
  const [draft, setDraft] = useState<{ text: string; instead?: string }>();
  const settled = task.status !== "running" && task.status !== "attention" && task.status !== "paused";
  const running = task.status === "running";
  // The same objects between renders, which dragging a row needs.
  const queue = useMemo(() => task.queued.map((q) => ({ ...q, text: splitAttachments(q.text).text })), [task.queued]);

  return (
    <>
      <header className="flex items-center gap-3 border-b line px-6 py-3">
        <StatusDot outcome={task.outcome} status={task.status} />
        <div className="min-w-0 flex-1">
          {parent && (
            <button onClick={onBack} title={parent.title} className="interactive block max-w-full truncate text-tiny text-muted-foreground hover:text-foreground">
              {parent.title} /
            </button>
          )}
          <h1 className="truncate text-title font-semibold text-heading">{task.title}</h1>
          <div className="-mx-2 flex flex-wrap items-center gap-1 text-tiny text-muted-foreground">{dirs}</div>
        </div>
        <span className="text-small text-muted-foreground">{statusLabel(task)}</span>
        <IconButton label="Changed files" badge={task.files.length || undefined} onClick={() => setShowFiles((v) => !v)}>
          <FileCode2 className="size-4" />
        </IconButton>
        {agentsToggle}
      </header>

      <Collapse open={showFiles} className="border-b line">
          <div>
            <div className="max-h-40 overflow-auto px-6 py-3 text-small">
              {task.files.length ? <ChangedFiles files={task.files} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />
                : <p className="text-muted-foreground">No changed files reported yet.</p>}
            </div>
          </div>
      </Collapse>

      <ConversationTools container={scroller} revision={task.messages} />
      <div
        ref={scroller}
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          setFollowing(pinned.current);
        }}
        className="content-zoom min-h-0 flex-1 overflow-auto"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
          {groupActivity(task.messages.filter((m) => m.role !== "thinking" || m.text)).map((item, i, all) => Array.isArray(item)
            // The live turn's steps show in the loader below, not as a group.
            ? (item.some((m) => m.tool) ? <ToolCalls key={item[0].id} messages={item} live={running && i === all.length - 1} />
              : running && i === all.length - 1 ? null : <ActivityGroup key={item[0].id} items={item.map((m) => m.text)} />)
            : item.role === "thinking" ? (running && i === all.length - 1 ? null : <Thought key={item.id} message={item} />)
            : item.review ? <div key={item.id} className="message">
              <AIDiffReview className="max-w-none" files={item.review.files} decisions={item.review.decisions}
                onDecision={(path, decision) => !running && task.status !== "attention" && onReview(item.review!.id, path, decision, item.review!.decisions[path] ?? "pending")} />
              {item.review.cut && <p className="px-3 pt-1 text-tiny text-muted-foreground">Long change: not every line is shown. Accept and Reject still cover the whole file.</p>}
            </div>
            : item.handoff ? <HandoffCard key={item.id} handoff={item.handoff} joined={all.slice(i + 1).some((x) => Array.isArray(x) || x.role === "assistant" || x.role === "thinking")}
              failed={i < all.length - 1 || (!running && task.status !== "attention")} />
            : item.role !== "user" ? <MessageView key={item.id} message={item} folder={task.folder} />
            : editing === item.id ? <EditMessage key={item.id} initial={splitAttachments(item.text).text} onCancel={() => setEditing(null)}
              onSubmit={(text) => { setEditing(null); onEdit(item.id, text + item.text.slice(splitAttachments(item.text).text.length)); }} />
            : <div key={item.id} className="group flex flex-col gap-1"><MessageView message={item} folder={task.folder} />
              <BranchControls at={item.fork ? task.forks?.[item.fork]?.at ?? 0 : 0} count={item.fork && !task.back?.tail ? task.forks?.[item.fork]?.versions.length ?? 1 : 1}
                locked={!settled}
                onBack={task.parentId ? undefined : () => setGoingBack(item)}
                onEdit={item.turns === undefined || task.parentId || task.back?.tail ? undefined : () => setEditing(item.id)}
                onStep={(by) => onVersion(item.id, (task.forks?.[item.fork!]?.at ?? 0) + by)} /></div>)}
          <RunLanes task={task} agents={agents} />
          {running && !last?.streaming && <WorkingLine task={task} />}
          {task.status === "attention" && task.approval?.file && (
            <AIDiffReview key={task.approval.request} className="max-w-none" files={[task.approval.file]} decisions={{}}
              asking={`${task.provider || task.model} wants to edit`} onDecision={(_path, decision) => onDecide(decision === "accepted")} />
          )}
          {task.status === "attention" && task.approval && !task.approval.file && (
            <AIToolApproval calls={[approvalCall(task)]} onRespond={(_id, approved) => onDecide(approved)} className="max-w-none" />
          )}
          {task.status === "attention" && task.approval && <div data-approval aria-hidden="true" />}
        </div>
      </div>

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{task.approval ? `Review request: ${task.approval.description.split("\n")[0]}` : statusLabel(task)}</div>
      {task.approval && !following && <Button onClick={() => scroller.current?.querySelector("[data-approval]")?.scrollIntoView({ block: "end" })}>Review request</Button>}
      <div className="relative px-6 pb-6">
        {/* Floats over the chat, so it never pushes the messages down. */}
        {!following && !task.approval && <Button className="surface-raised absolute bottom-full left-1/2 mb-2 -translate-x-1/2" onClick={() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }}>Return to latest</Button>}
        <div className="mx-auto max-w-3xl">
          {task.status === "error" && last?.role === "system" && last.text.endsWith(`Sign in to ${task.provider} below, then try again.`)
            && <SignIn provider={task.provider} failedAt={last.at ?? 0} />}
          <AnimatePresence>
            {(task.status === "paused" || (task.status === "error" && !!task.prompt && !task.parentId && last?.role === "system")) && <ContinueChooser task={task} models={models} onContinue={onContinue} />}
          </AnimatePresence>
          {task.back && settled && <WentBack back={task.back} onUndo={async () => { await onUndoBack(); if (draft) setDraft({ text: "", instead: draft.text }); }} />}
          <PromptInput
            draft={draft} onRewind={settled && !task.parentId ? () => setListing(true) : undefined}
            effort={task.effort} folder={task.folder} onSubmit={(text) => { if (text.trim() !== "/rewind") onSend(text); else if (settled && !task.parentId) setListing(true); }} onStop={onStop} running={running || task.status === "attention"} disabled={task.status === "paused"}
            queue={<QueueList queue={queue} progress={0} paused={!running && task.status !== "attention"}
              onMoved={() => {}} onReorder={(next) => onPatch({ queued: next.map((n) => task.queued.find((q) => q.id === n.id)!) })}
              onEdit={(id, text) => onPatch({ queued: task.queued.map((q) => (q.id === id ? { ...q, text: text + q.text.slice(splitAttachments(q.text).text.length) } : q)) })}
              onRemove={(id) => onPatch({ queued: task.queued.filter((q) => q.id !== id) })} onClear={() => onPatch({ queued: [] })}
              onSendNow={(q) => onSendNow(task.queued.find((x) => x.id === q.id)!)} onResume={() => onSendNow(task.queued[0])} />}
            placeholder={running ? "Message is queued until this turn ends." : task.parentId ? "Message this agent." : "Ask a follow-up."}
            top={<>
              <span className="inline-flex h-6 items-center gap-1 rounded-full bg-muted px-2 text-tiny text-muted-foreground" title={task.folder}>
                <Folder className="size-3.5" />{folderName(task.folder)}
              </span>
              {branch && <span className="inline-flex h-6 items-center gap-1 rounded-full bg-muted px-2 text-tiny text-muted-foreground">
                <GitBranch className="size-3.5" />{branch}
              </span>}
            </>}
          >
            <ModelPicker value={task.model} models={models} onChange={(model) => onPatch({ model })} effort={task.effort} onEffort={(effort) => onPatch({ effort })} />
            <PermissionPicker value={task.permission} permissions={permissions} onChange={(permission) => onPatch({ permission })} />
            <SandboxToggle on={!!task.sandbox} onChange={(sandbox) => onPatch({ sandbox })} />
            {task.usage && <AIContextMeter compact onCompact={onCompact} limit={task.usage.limit} segments={[
              { id: "cached", label: "Read from cache", tokens: task.usage.cached }, { id: "fresh", label: "New input", tokens: task.usage.fresh },
              { id: "output", label: "Last reply", tokens: task.usage.output }]} />}
          </PromptInput>
          <StatusLine task={task} folder={task.folder} branch={branch} model={task.model} provider={providerOf(task.model, models)} />
        </div>
      </div>
      <GoBackList task={task} open={listing} onClose={() => setListing(false)} onPick={setGoingBack} />
      <GoBackDialog state={state} task={task} at={goingBack} onClose={() => setGoingBack(undefined)} onProblem={onProblem} onDone={(went) => {
        const sent = goingBack!;
        onBackTo(went);
        if (went.message !== undefined) setDraft({ text: [splitAttachments(sent.text).text, ...attachedPaths(sent.text).map(mention)].join("\n") });
      }} />
    </>
  );
}

function ContinueChooser({ task, models, onContinue }: { task: Task; models: { name: string; provider: string }[]; onContinue: (model: string) => void }) {
  const auth = useAuth();
  useEffect(checkAuth, []);
  // A signed-out provider is not suggested. Its CLI can still report an expired login as fine, so a sign-in error in this chat counts too.
  const usable = (provider: string) => auth[provider]?.installed !== false && auth[provider]?.signedIn !== false
    && !task.messages.some((m) => m.role === "system" && m.text.endsWith(`Sign in to ${provider} below, then try again.`) && (m.at ?? 0) > (auth[provider]?.signedInAt ?? 0));
  const other = (models.find((m) => m.provider !== task.provider && usable(m.provider)) ?? models.find((m) => m.provider === task.provider && m.name !== task.model) ?? models[0])?.name ?? "";
  // The user's pick wins while it is still a known model; otherwise follow the current metadata.
  const [picked, setChoice] = useState("");
  const choice = models.some((m) => m.name === picked) ? picked : other;
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={spring}
      className="surface-raised mb-2 rounded-xl p-4">
      <p className="text-title font-semibold text-heading">Where do you want to continue?</p>
      <p className="mb-3 text-small text-muted-foreground">{task.status === "paused" ? `${task.provider || task.model} reached its usage limit. Your progress is saved.`
        : `This turn did not finish. Another model gets your request and what ${task.provider || task.model} wrote so far.`}</p>
      <div className="flex flex-wrap items-center gap-2">
        {choice ? <>
          <ModelPicker value={choice} models={models} onChange={setChoice} side="top" />
          <Button variant="primary" onClick={() => onContinue(choice)}>Continue</Button>
        </> : <span className="text-small text-muted-foreground">Loading models…</span>}
        <Button variant="ghost" disabled={!task.model} onClick={() => onContinue(task.model)}>{task.status === "paused" ? `Wait for ${task.provider || task.model}` : `Try again with ${task.model}`}</Button>
      </div>
    </motion.div>
  );
}

const TOOL_LABEL: Record<string, [string, string]> = {
  Bash: ["Running", "Ran"], PowerShell: ["Running", "Ran"], Read: ["Reading", "Read"], Edit: ["Editing", "Edited"], MultiEdit: ["Editing", "Edited"], Write: ["Writing", "Wrote"],
  Grep: ["Searching files", "Searched files"], Glob: ["Finding files", "Found files"], WebSearch: ["Searching the web", "Searched the web"], WebFetch: ["Reading page", "Read page"],
  Task: ["Agent working", "Agent finished"], Agent: ["Agent working", "Agent finished"], ToolSearch: ["Looking up tools", "Looked up tools"], Skill: ["Using skill", "Used skill"],
};

function ToolCalls({ messages, live }: { messages: Task["messages"]; live: boolean }) {
  return <AIToolCalls live={live} className="message max-w-none" calls={messages.map((m) => {
    const name = m.tool?.name ?? m.text.replace(/^Used /, "");
    const label = name.replace(/^mcp__(wmux_)?/, "").replace(/__/g, ": ").replace(/_/g, " ");
    return {
      ...m.tool,
      id: m.tool?.id ?? String(m.id), tool: name.toLowerCase(), running: TOOL_LABEL[name]?.[0] ?? label, done: TOOL_LABEL[name]?.[1] ?? label,
      detail: m.tool?.detail, result: m.tool?.result, error: m.tool?.error, state: m.tool?.state ?? "output-available",
    };
  })} />;
}

/** Folds runs of consecutive activity messages into one group. */
function groupActivity(messages: Task["messages"]) {
  const out: (Task["messages"][number] | Task["messages"])[] = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (m.role === "activity" && Array.isArray(last)) last.push(m);
    else out.push(m.role === "activity" ? [m] : m);
  }
  return out;
}

function MessageView({ message, folder }: { message: Task["messages"][number]; folder: string }) {
  if (message.role === "activity") {
    return <p className="message flex items-center gap-2 text-tiny text-muted-foreground"><CheckCircle2 className="size-3" />{message.text}</p>;
  }
  if (message.role === "system") {
    return <p className="message rounded-md bg-muted px-3 py-2 text-small text-muted-foreground whitespace-pre-wrap">{message.text}</p>;
  }
  if (message.role === "user") {
    return (
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={small}
        className="message ml-auto min-w-0 wrap-anywhere max-w-[85%] rounded-xl bg-accent px-4 py-2 whitespace-pre-wrap">
        {message.speaker !== "You" && <span className="mb-1 block text-tiny text-muted-foreground">{message.speaker}</span>}
        {splitAttachments(message.text).text}
        <SentFiles files={splitAttachments(message.text).files} />
      </motion.div>
    );
  }
  return (
    <div className="message">
      {/* Plain text while streaming; markdown parses once the turn ends. */}
      {message.streaming
        ? <div className="whitespace-pre-wrap">{message.text}</div>
        : <ChatMarkdown text={message.text} folder={folder} />}
    </div>
  );
}

function Notifications({ notices, tasks, onOpen, onClose }: { notices: Task[]; tasks: State["tasks"]; onOpen: (task: Task) => void; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLButtonElement>('button[aria-label="Close notifications"]')?.focus();
  }, []);
  const dismiss = () => {
    onClose();
    requestAnimationFrame(() => {
      const before = opener.current;
      if (before?.isConnected && before.getClientRects().length) { before.focus(); return; }
      const available = [...document.querySelectorAll<HTMLElement>('textarea, button')].find((el) => el.getClientRects().length && !el.closest('section[aria-label="Notifications"]'));
      available?.focus();
    });
  };
  const groups = [
    { title: "Needs attention", items: notices.filter((t) => t.status !== "done") },
    { title: "Completed", items: notices.filter((t) => t.status === "done") },
  ];
  const reason = (t: Task) =>
    t.status === "attention" ? "Approval requested" : t.status === "paused" ? "Choose where to continue" : t.status === "error" ? "Turn stopped" : "Turn completed";
  return (
    <section ref={panel} className="flex min-h-0 flex-1 flex-col" aria-label="Notifications" onKeyDown={(e) => {
      if (e.key === "Escape" && !document.querySelector('[aria-modal="true"]:not([data-exiting]), [role="menu"]')) { e.stopPropagation(); dismiss(); }
    }}>
      <div className="flex items-center border-b line px-4 py-3">
        <h2 className="flex-1 text-title font-semibold text-heading">Notifications</h2>
        <IconButton label="Close notifications" onClick={dismiss}><X className="size-4" /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        <NotificationHistory />
        {groups.map((group) => (
          <section key={group.title} className="mb-4">
            <h3 className="px-2 py-1 text-tiny font-medium text-muted-foreground">{group.title}</h3>
            {group.items.length ? (
              <ul className="flex flex-col gap-1">
                <AnimatePresence initial={false}>
                  {group.items.map((t) => (
                    <motion.li key={t.id} initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1 }} exit={{ opacity: 0, x: 8 }} transition={small}>
                      <button onClick={() => onOpen(t)} className="interactive flex w-full items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-accent">
                        <StatusDot outcome={t.outcome} status={t.status} className="mt-2" />
                        <span className="min-w-0">
                          <span className="block truncate text-small font-medium">{t.title}</span>
                          <span className="block text-tiny text-muted-foreground">
                            {reason(t)}{t.parentId && `, agent of ${tasks[t.parentId]?.title ?? "task"}`}
                          </span>
                        </span>
                      </button>
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            ) : <p className="px-2 text-small text-muted-foreground">Nothing here.</p>}
          </section>
        ))}
      </div>
    </section>
  );
}


/** Folders a thread works across: the main folder plus extra ones (like Zed threads). Changes apply from the next turn. */
function FolderChips({ main, dirs, onChange, locked }: { main: string; dirs: string[]; onChange: (dirs: string[]) => void; locked?: boolean }) {
  const toast = useToast();
  const add = async () => {
    const path = await nativePickFolder().catch((error) => { toast({ title: "Could not open folder chooser", body: String(error), tone: "error" }); return null; });
    if (path && !samePath(path, main) && !dirs.some((d) => samePath(d, path))) onChange([...dirs, path]);
  };
  return (
    <>
      {dirs.map((d) => (
        <span key={d} title={d} className="group flex max-w-48 items-center gap-1 rounded-md bg-muted px-2 py-0.5">
          <Folder className="size-3 shrink-0" /><span className="truncate">{folderName(d)}</span>
          {!locked && (
            <button aria-label={`Remove ${folderName(d)} from this thread`} onClick={() => onChange(dirs.filter((x) => x !== d))}
              className="interactive rounded-sm text-muted-foreground hover:text-foreground"><X className="size-3" /></button>
          )}
        </span>
      ))}
      {!locked && (
        <button onClick={add} title="Let this thread read and edit another folder too"
          className="interactive flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-accent hover:text-foreground">
          <FolderPlus className="size-3" />Add folder
        </button>
      )}
    </>
  );
}

/** Drag handle above the terminal panel. Reports vertical movement once per frame. */
function DockDivider({ onDrag, value, min, max, direction = -1 }: { onDrag: (delta: number) => void; value: number; min: number; max: number; direction?: number }) {
  const drag = useResizeDrag("y", onDrag, true);
  return <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label="Resize terminal panel"
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} className="pane-divider shrink-0"
    onPointerDown={drag} onKeyDown={(e) => {
      const negative = "ArrowUp", positive = "ArrowDown";
      if (![negative, positive, "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      onDrag(e.key === "Home" ? (min - value) / direction : e.key === "End" ? (max - value) / direction : resizeStep(e.shiftKey) * (e.key === negative ? -1 : 1));
    }} />;
}

/** One motion feel for every component, library ones included. "Reduce motion" in Settings turns it all off. */
function Motion({ children }: { children: React.ReactNode }) {
  const reduce = useVmuxSettings().get<boolean>("appearance.reduceMotion");
  return <MotionConfig reducedMotion={reduce ? "always" : "user"} transition={small}>{children}</MotionConfig>;
}

/** Vertical drag handle between the editor area and the agents sidebar. */
function SideDivider({ onDrag, value, min, max, direction = -1, label = "Resize agents sidebar" }: { onDrag: (delta: number) => void; value: number; min: number; max: number; direction?: number; label?: string }) {
  const drag = useResizeDrag("x", onDrag, true);
  return <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} className="pane-divider pane-divider-v shrink-0"
    onPointerDown={drag} onKeyDown={(e) => {
      const negative = "ArrowLeft", positive = "ArrowRight";
      if (![negative, positive, "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      onDrag(e.key === "Home" ? (min - value) / direction : e.key === "End" ? (max - value) / direction : resizeStep(e.shiftKey) * (e.key === negative ? -1 : 1));
    }} />;
}
