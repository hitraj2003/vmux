// The file editor. Loaded only when a file is opened; each pane owns its document and undo history.
import { Compartment, EditorState, Prec, type Extension, type Text } from "@codemirror/state";
import { EditorView, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, highlightTrailingWhitespace, highlightWhitespace, keymap, lineNumbers, rectangularSelection, runScopeHandlers, scrollPastEnd } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, insertNewlineAndIndent, insertTab, redo, undo } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from "@codemirror/search";
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord } from "@codemirror/autocomplete";
import { setDiagnostics } from "@codemirror/lint";
import { AlertCircle, AlertTriangle, ChevronRight, Info, X } from "lucide-react";
import { IconButton } from "./icon-button";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { openExternal } from "../api";
import { useVmuxSettings } from "../settings/store";
import { Button, Dialog } from "../ui";
import { openMenu, openMenuAt, type MenuItem } from "./context-menu";
import { editorCommands, expandSelection, growingSelection, shrinkSelection } from "./editor-commands";
import { findInFile, openReplace } from "./editor-find";
import { changeAt, gitMarks, lineBlame, mergeConflicts, nextChange, previousChange, revertChange, type LineChange } from "./editor-git";
import { colors, indentGuides, markdownLinks, wordAtCursor } from "./editor-look";
import { markdownWriting } from "./editor-md";
import { inlayHints } from "./editor-hints";
import { blockStarts, stickyScroll } from "./editor-sticky";
import { fileDocument, type FileDocument } from "./file-document";
import { languageExtensions, type LanguageCommand } from "./file-language-codemirror";
import type { LanguageAction, LanguageEdit, LanguageLocation, LanguageProblem, LanguageSymbol } from "./file-language-project";
import { allowServer, applyLanguageEdits, knownServers, languageHelp, openLanguageLocation, restartLanguage, runningIn, type LanguageHelp } from "./file-language-service";
import { isInside } from "./file-watch";
import { useNarrowPane } from "./file-responsive";
import { trackPlace } from "./file-state";
import { detectIndent, editorRules, formatCode, NoFormatter, textChanges, type FileRules } from "./formatting";
import { InlineEdit, inlineEditExtensions } from "./inline-edit";
import { chooseLanguage, languageFor, languageIsChosen, LANGUAGES } from "./languages";
import { registerChatCodeEditor } from "./markdown/code-insertion";
import { Minimap } from "./minimap";
import { PickList, type PickItem } from "./pick-list";
import { textDefinitions, textSymbols } from "./symbols";

export interface EditorHandle { reveal: (line: number, column?: number) => void; focus: () => void }

/** Files longer than this open without language features and minimap, so typing stays quick. */
const LARGE = 1_500_000;
/** File windows hold one file and no chat, search or terminal. */
const alone = new URLSearchParams(location.search).has("window");
const tell = (name: string, detail: object) => window.dispatchEvent(new CustomEvent(name, { detail }));
const problemCode = ({ source, code }: LanguageProblem) => (source === "TypeScript" ? `TS${code}` : [source, code].filter(Boolean).join(" "));
const same = (a: string, b: string) => a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();
const saves = new WeakMap<EditorView, () => void>();
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const statusButton = "interactive max-w-64 truncate rounded-sm px-1 hover:bg-accent hover:text-foreground";
const severityIcon = { error: <AlertCircle className="size-4 shrink-0 text-destructive" aria-label="Error" />, warning: <AlertTriangle className="size-4 shrink-0 text-warning" aria-label="Warning" />, info: <Info className="size-4 shrink-0 text-muted-foreground" aria-label="Note" /> };

export default function CodeEditor({ path, folder, text, readOnly, wrap, status, crumb, onChange, onSave, onScroll, onReady }: {
  path: string; folder?: string; text: string; readOnly?: boolean; wrap?: boolean; onChange?: (text: string) => void; onSave?: () => void;
  /** Where the status line goes: cursor, indentation, line ends, language. */
  status?: HTMLElement | null;
  /** Where the names of the function or heading at the cursor go, after the file name. */
  crumb?: HTMLElement | null;
  /** Scroll position from 0 to 1, for keeping a preview in step. */
  onScroll?: (ratio: number) => void; onReady?: (editor: EditorHandle | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const [parts] = useState(() => ({ wrap: new Compartment(), indent: new Compartment(), grammar: new Compartment(), tools: new Compartment(), look: new Compartment(), vim: new Compartment(), hints: new Compartment(), blame: new Compartment() }));
  const [shown, setShown] = useState<EditorView | null>(null);
  const [doc, setDoc] = useState<Text | null>(null);
  const calls = useRef({ onChange, onSave, onScroll, onReady });
  calls.current = { onChange, onSave, onScroll, onReady };
  const prefs = useVmuxSettings();
  const pref = prefs.values;
  // Inactive workspace panes stay mounted; retain the matching root when focus moves elsewhere.
  const workspace = useRef(path.replace(/[\\/][^\\/]*$/, ""));
  const within = (root: string) => path.replace(/\\/g, "/").toLowerCase().startsWith(root.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() + "/");
  if (folder) workspace.current = folder;
  else if (!within(workspace.current)) workspace.current = path.replace(/[\\/][^\\/]*$/, "");
  if (!folder && prefs.folder && within(prefs.folder)) workspace.current = prefs.folder;
  const { ref: pane, narrow } = useNarrowPane();
  const [large] = useState(text.length > LARGE);
  const minimap = !large && !narrow && pref["editor.minimap"] !== false;
  const showMinimap = useRef(minimap);
  showMinimap.current = minimap;
  const [gitChanges, setGitChanges] = useState<LineChange[]>([]);
  const lines = useMemo(() => {
    if (!minimap || !doc) return [];
    const list: { text: string; bg?: "add" | "mod" }[] = doc.toJSON().map((text) => ({ text }));
    for (const change of gitChanges) for (let n = change.from; n < change.to && n <= list.length; n++) list[n - 1].bg = change.old.length ? "mod" : "add";
    return list;
  }, [doc, minimap, gitChanges]);

  // Language
  const [languageVersion, languageChanged] = useReducer((n: number) => n + 1, 0);
  const [serverVersion, serversChanged] = useReducer((n: number) => n + 1, 0);
  const [, refreshStatus] = useReducer((n: number) => n + 1, 0);
  const language = useMemo(() => languageFor(path, text), [path, languageVersion]);
  const isMarkdown = language.id === "markdown";
  const [help, setHelp] = useState<LanguageHelp | null>(null);
  const backend = help?.backend ?? null;
  const helpNow = useRef<LanguageHelp | null>(null);
  helpNow.current = help;
  const [problems, setProblems] = useState<LanguageProblem[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"problems" | "references" | "definitions" | "edits" | null>(null);
  const [locations, setLocations] = useState<LanguageLocation[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [rename, setRename] = useState("");
  const [editPlan, setEditPlan] = useState<LanguageEdit[] | null>(null);
  const [edited, setEdited] = useState<FileDocument[]>([]);
  const [symbols, setSymbols] = useState<LanguageSymbol[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  // Problems of every project in the folder that has a language service running.
  const [scope, setScope] = useState<"file" | "folder">("file");
  const [everywhere, setEverywhere] = useState<LanguageProblem[]>([]);
  const [checking, setChecking] = useState("");

  // Indentation: the project's .editorconfig, else what the file uses, else the settings.
  const [rules, setRules] = useState<FileRules>({});
  const [chosenIndent, setChosenIndent] = useState<{ tabs: boolean; size?: number } | null>(null);
  const indent = useMemo(() => {
    const found = chosenIndent ?? detectIndent(text), size = Number(pref["editor.tabSize"]) || 2;
    const tabs = chosenIndent?.tabs ?? rules.tabs ?? found?.tabs ?? (/^(go|makefile)$/.test(language.id) || pref["editor.indentWith"] === "tabs");
    return { tabs, size: chosenIndent?.size ?? rules.size ?? found?.size ?? (/^(python|rust|java|csharp|php|kotlin)$/.test(language.id) && size === 2 ? 4 : size) };
    // Only the text the file opened with counts.
  }, [path, rules, chosenIndent, language.id, pref["editor.tabSize"], pref["editor.indentWith"]]);
  const latest = useRef({ indent, rules, pref });
  latest.current = { indent, rules, pref };

  const chat = useCallback((after: string) => tell("wmux:add-to-chat", { path, folder: workspace.current, after }), [path]);
  const addToChat = () => {
    const view = editor.current;
    if (!view) return;
    const { main } = view.state.selection;
    if (main.empty) { chat(""); return; }
    const from = view.state.doc.lineAt(main.from).number, to = view.state.doc.lineAt(Math.max(main.from, main.to - 1)).number;
    // The agent reads the file from disk, so unsaved text has to go along.
    const code = fileDocument(workspace.current, path).dirty ? `\n\`\`\`${language.id}\n${view.state.sliceDoc(main.from, main.to)}\n\`\`\`\n` : "";
    chat(`${from === to ? `line ${from}` : `lines ${from}-${to}`}${code}`);
  };
  const fixProblem = (found: LanguageProblem[]) => chat(`fix ${found.length === 1 ? "this problem" : "these problems"}:\n${found.slice(0, 40).map((p) => `- line ${p.line}: ${p.message}`).join("\n")}\n`);

  const fixFolder = (found: LanguageProblem[]) => tell("wmux:add-to-chat", { path: found[0].path, folder: workspace.current, after: `fix ${found.length === 1 ? "this problem" : "these problems"}:\n${found.slice(0, 40).map((p) => `- ${relative(p.path)} line ${p.line}: ${p.message}`).join("\n")}\n` });

  const go = (at: LanguageLocation) => {
    const view = editor.current;
    if (view && same(at.path, path)) {
      const { doc } = view.state, line = doc.line(Math.min(doc.lines, Math.max(1, at.line)));
      const from = at.start >= 0 ? Math.min(at.start, doc.length) : Math.min(line.to, line.from + (at.column ?? 1) - 1);
      view.dispatch({ selection: { anchor: from, head: Math.min(from + at.length, doc.length) }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
      view.focus();
    } else void openLanguageLocation(at.path, at.line, workspace.current, at.column).catch((e) => setError(String(e)));
  };
  const ready = () => (helpNow.current?.backend?.state === "ready" || helpNow.current?.backend?.state === "starting" ? helpNow.current.backend : null);
  const run = useRef<(name: LanguageCommand | "symbols" | "format") => void>(() => {});
  const applyEdits = async (edits: LanguageEdit[]) => {
    if (!edits.length) return;
    setBusy(true);
    try {
      const docs = await applyLanguageEdits(workspace.current, edits);
      setEditPlan(null); setRenaming(false);
      // Edits of only this file are in front of the user already.
      if (docs.some((doc) => !same(doc.path, path))) { setEdited(docs); setPanel("edits"); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const format = async () => {
    const view = editor.current;
    if (!view || readOnly) return;
    const text = view.state.doc.toString(), { indent } = latest.current;
    const next = await formatCode({ workspace: workspace.current, path, text, backend: ready(), tabs: indent.tabs, tabSize: indent.size });
    if (editor.current === view && view.state.doc.toString() === text && next !== text) view.dispatch({ changes: textChanges(text, next), userEvent: "input.format" });
  };
  const showActions = async () => {
    const view = editor.current;
    if (!view) return;
    const { main } = view.state.selection, spot = view.coordsAtPos(main.head), text = view.state.doc.toString();
    const here = problems.filter((p) => p.start <= main.to && p.start + p.length >= main.from);
    let actions: LanguageAction[] = [];
    try { actions = await ready()?.request<LanguageAction[]>({ method: "actions", path, text, position: main.from, end: main.to }) ?? []; } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    if (editor.current !== view || !spot) return;
    openMenuAt(spot.left, spot.bottom, [
      ...actions.slice(0, 30).map((action): MenuItem => ({ label: action.description, run: () => { (action.run ? action.run() : Promise.resolve(action.edits ?? [])).then(applyEdits).catch((e) => setError(e instanceof Error ? e.message : String(e))); } })),
      ...(actions.length && (!main.empty || here.length) && !alone ? ["-" as const] : []),
      ...(here.length && !alone ? [{ label: "Ask the agent to fix it", run: () => fixProblem(here) }] : []),
      ...(!main.empty ? [{ label: "Edit with AI", hint: "Alt+I", run: editWithAi }] : []),
      ...(!actions.length && !here.length && main.empty ? [{ label: "No quick fixes here", disabled: true, run: () => {} }] : []),
    ]);
  };
  const locate = async (name: "definitions" | "references") => {
    const view = editor.current;
    if (!view) return;
    const text = view.state.doc.toString(), position = view.state.selection.main.head, word = view.state.wordAt(position), service = ready();
    setError("");
    // References take a moment in a large project; a definition usually jumps straight away.
    if (name === "references") { setLocations([]); setPanel(name); }
    setBusy(true);
    try {
      let found = service ? await service.request<LanguageLocation[]>({ method: name, path, text, position }) : [];
      if (!found.length && !service && word) {
        if (name === "references") { setPanel(null); tell("wmux:search", { text: view.state.sliceDoc(word.from, word.to) }); return; }
        found = await textDefinitions(workspace.current, view.state.sliceDoc(word.from, word.to));
      }
      if (editor.current !== view) return;
      setLocations(found);
      if (name === "definitions") {
        if (found.length === 1) { setPanel(null); go(found[0]); }
        else if (found.length) setPanel(name);
        else setError(word ? `No definition found for ${view.state.sliceDoc(word.from, word.to)}.` : "Put the cursor on a name first.");
      }
    } catch (e) { setPanel(null); setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const previewRename = async (apply: boolean) => {
    const view = editor.current, service = ready();
    if (!view || !service || !rename.trim()) return;
    if (apply && editPlan) { await applyEdits(editPlan); return; }
    setBusy(true); setError("");
    try {
      const plan = await service.request<LanguageEdit[]>({ method: "rename", path, text: view.state.doc.toString(), position: view.state.selection.main.head, name: rename.trim() });
      if (!plan.length) setError("This cannot be renamed.");
      else if (apply) await applyEdits(plan); else setEditPlan(plan);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const showSymbols = async () => {
    const view = editor.current;
    if (!view) return;
    const text = view.state.doc.toString();
    const read = textSymbols(text, language.id);
    setSymbols(read);
    const found = await ready()?.request<LanguageSymbol[]>({ method: "symbols", path, text, position: 0 }).catch(() => []);
    if (found?.length) setSymbols((open) => open && found);
  };
  run.current = (name) => {
    setError("");
    if (name === "definitions" || name === "references") void locate(name);
    else if (name === "actions") void showActions();
    else if (name === "problems") setPanel((open) => (open === "problems" ? null : "problems"));
    else if (name === "symbols") void showSymbols();
    else if (name === "format") void format().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    else {
      const view = editor.current, word = view?.state.wordAt(view.state.selection.main.head);
      if (!view || !word) { setError("Put the cursor on a name first."); return; }
      if (!ready()) { setError(`Renaming needs a language server for ${language.name}. Ctrl+H replaces text in this file.`); return; }
      setRename(view.state.sliceDoc(word.from, word.to)); setEditPlan(null); setRenaming(true);
    }
  };
  function editWithAi() { const view = editor.current; if (view) { view.focus(); runScopeHandlers(view, new KeyboardEvent("keydown", { key: "i", altKey: true }), "editor"); } }
  const chatNow = useRef(addToChat);
  chatNow.current = addToChat;

  useEffect(() => {
    const ed = new EditorView({ parent: host.current!, state: EditorState.create({
      doc: text,
      extensions: [
        parts.vim.of([]), parts.tools.of([]), parts.hints.of([]), parts.grammar.of([]), parts.look.of([]), parts.blame.of([]), syntaxHighlighting(colors), highlightActiveLineGutter(),
        history(), foldGutter(), highlightSpecialChars(), drawSelection(), dropCursor(), indentOnInput(), bracketMatching(), closeBrackets(),
        rectangularSelection({ eventFilter: (event) => event.altKey && event.shiftKey && event.button === 0 }), EditorView.clickAddsSelectionRange.of((event) => event.altKey),
        highlightActiveLine(), highlightSelectionMatches(), wordAtCursor, scrollPastEnd(), growingSelection,
        EditorState.allowMultipleSelections.of(true), parts.indent.of([]),
        EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ "aria-label": path.split(/[\\/]/).pop() || "File editor", tabindex: "0" }),
        parts.wrap.of(wrap ? EditorView.lineWrapping : []),
        gitMarks(workspace.current, path, setGitChanges), mergeConflicts(alone ? null : (from, to) => chat(`resolve the merge conflict on lines ${from}-${to}.`)),
        findInFile, keymap.of([
          { key: "Mod-h", run: openReplace }, { key: "Shift-Alt-ArrowRight", run: expandSelection }, { key: "Shift-Alt-ArrowLeft", run: shrinkSelection }, { key: "Mod-g", run: () => { run.current("symbols"); return true; } }, { key: "Mod-Shift-o", run: () => { run.current("symbols"); return true; } },
          { key: "F12", run: () => { run.current("definitions"); return true; } }, { key: "Shift-F12", run: () => { run.current("references"); return true; } },
          { key: "F2", run: () => { if (!readOnly) run.current("rename"); return true; } }, { key: "Mod-.", run: () => { run.current("actions"); return true; } },
          { key: "Shift-Alt-f", run: () => { run.current("format"); return true; } }, { key: "Mod-Shift-m", run: () => { run.current("problems"); return true; } },
          { key: "Mod-l", run: () => { if (!alone) chatNow.current(); return true; } }, { key: "Mod-Enter", run: (view) => { if (readOnly) return false; const line = view.state.doc.lineAt(view.state.selection.main.head); view.dispatch({ selection: { anchor: line.to } }); return insertNewlineAndIndent(view); } },
          ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap,
          { key: "Tab", run: acceptCompletion },
          // With a selection Tab moves the lines; without one it goes on to the next stop.
          { key: "Tab", run: (view) => (view.state.readOnly ? false : view.state.selection.ranges.some((r) => !r.empty) || latest.current.indent.tabs ? (view.state.selection.ranges.some((r) => !r.empty) ? indentMore(view) : insertTab(view)) : softTab(view, latest.current.indent.size)), shift: indentLess },
        ]),
        ...(readOnly ? [] : inlineEditExtensions),
        ...(isMarkdown ? [readOnly ? [] : markdownWriting(() => workspace.current, path), markdownLinks(path)] : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            if (showMinimap.current) setDoc(update.state.doc);
            calls.current.onChange?.(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) update.view.dom.dispatchEvent(new Event("vmux-moved"));
          if ((update.selectionSet || update.focusChanged) && update.view.hasFocus && !alone) {
            const at = update.state.selection.main.head, line = update.state.doc.lineAt(at);
            trackPlace({ path, folder: workspace.current, line: line.number, column: at - line.from + 1 });
          }
        }),
      ],
    }) });
    editor.current = ed;
    saves.set(ed, () => calls.current.onSave?.());
    const unregisterChatCode = registerChatCodeEditor(ed);
    scroller.current = ed.scrollDOM;
    setDoc(ed.state.doc); setShown(ed); setError(""); setPanel(null); setChosenIndent(null);
    const scroll = () => {
      const el = ed.scrollDOM;
      calls.current.onScroll?.(el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight));
    };
    ed.scrollDOM.addEventListener("scroll", scroll, { passive: true });
    const keys = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      const own = key === "s" && calls.current.onSave ? () => calls.current.onSave?.()
        : key === "k" && (!isMarkdown || readOnly) ? () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true })) : null;
      if (own) { e.preventDefault(); e.stopPropagation(); own(); }
    };
    const el = host.current!;
    el.addEventListener("keydown", keys, true);
    calls.current.onReady?.({ reveal: (line, column) => {
      const at = ed.state.doc.line(Math.min(Math.max(1, line), ed.state.doc.lines));
      const position = column === undefined ? at.from : Math.min(at.to, Math.max(at.from, at.from + column - 1));
      ed.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: "center" }) });
      ed.focus();
    }, focus: () => ed.focus() });
    return () => {
      el.removeEventListener("keydown", keys, true); ed.scrollDOM.removeEventListener("scroll", scroll);
      calls.current.onReady?.(null); editor.current = null; scroller.current = null; setShown(null); unregisterChatCode(); ed.destroy();
    };
  }, [path, readOnly, isMarkdown]);

  // The text changed outside the editor.
  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== text) view.dispatch({ changes: textChanges(current, text) });
  }, [text]);

  const set = (part: Compartment, extension: Extension) => editor.current?.dispatch({ effects: part.reconfigure(extension) });
  useEffect(() => { set(parts.wrap, wrap ? EditorView.lineWrapping : []); }, [shown, wrap]);
  useEffect(() => { set(parts.indent, [EditorState.tabSize.of(indent.size), indentUnit.of(indent.tabs ? "\t" : " ".repeat(indent.size))]); }, [shown, indent]);
  const numbers = pref["editor.lineNumbers"];
  useEffect(() => {
    set(parts.look, [
      numbers === "off" ? [] : numbers === "relative" ? lineNumbers({ formatNumber: (n, state) => { const at = state.doc.lineAt(state.selection.main.head).number; return String(n === at || n > state.doc.lines ? n : Math.abs(n - at)); } }) : lineNumbers(),
      pref["editor.indentGuides"] === false ? [] : indentGuides,
      pref["editor.stickyScroll"] === false || large ? [] : stickyScroll(isMarkdown),
      pref["editor.whitespace"] === "all" ? highlightWhitespace() : pref["editor.whitespace"] === "trailing" ? highlightTrailingWhitespace() : [],
    ]);
  }, [shown, numbers, pref["editor.indentGuides"], pref["editor.stickyScroll"], pref["editor.whitespace"], isMarkdown]);
  useEffect(() => { set(parts.blame, pref["editor.blame"] === false || large ? [] : lineBlame(workspace.current, path)); }, [shown, pref["editor.blame"]]);
  useEffect(() => {
    let live = true;
    if (!pref["editor.vim"]) { set(parts.vim, []); return; }
    void import("@replit/codemirror-vim").then(({ vim, Vim }) => {
      Vim.defineEx("write", "w", (cm: { cm6: EditorView }) => saves.get(cm.cm6)?.());
      if (live) set(parts.vim, Prec.highest(vim({ status: true })));
    });
    return () => { live = false; };
  }, [shown, pref["editor.vim"]]);
  useEffect(() => { editor.current?.requestMeasure(); }, [pref["appearance.contentZoom"], pref["editor.fontSize"], pref["editor.fontFamily"]]);
  useEffect(() => { if (minimap && editor.current) setDoc(editor.current.state.doc); }, [minimap]);
  useEffect(() => { let live = true; editorRules(workspace.current, path).then((found) => { if (live) setRules(found); }).catch(() => {}); return () => { live = false; }; }, [path]);

  useEffect(() => {
    window.addEventListener("wmux:language-changed", languageChanged);
    window.addEventListener("wmux:servers-changed", serversChanged);
    return () => { window.removeEventListener("wmux:language-changed", languageChanged); window.removeEventListener("wmux:servers-changed", serversChanged); };
  }, []);
  useEffect(() => {
    let live = true;
    if (!shown || large) return;
    language.load?.().then((grammar) => { if (live) set(parts.grammar, grammar); }).catch((e) => { if (live) setError(`Could not load ${language.name}: ${e}`); });
    return () => { live = false; };
  }, [shown, language]);
  const servers = pref["editor.languageServers"] as "ask" | "always" | "never" | undefined;
  useEffect(() => {
    if (!shown || large) return;
    let live = true, used: LanguageHelp | null = null, stop = () => {};
    const plain = readOnly || isMarkdown ? [] : [autocompletion(), EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }])];
    set(parts.tools, plain);
    void languageHelp(workspace.current, path, text, servers ?? "ask").then((found) => {
      if (!live) { found.release(); return; }
      used = found; setHelp(found);
      if (!found.backend) return;
      let failed = false;
      stop = found.backend.subscribe(() => {
        refreshStatus();
        // Without its server the editor goes back to suggesting words from the file.
        const error = found.backend!.state === "error";
        if (error !== failed && live) { failed = error; if (error) { set(parts.tools, plain); setProblems([]); shown.dispatch(setDiagnostics(shown.state, [])); } }
      });
      set(parts.tools, languageExtensions(found.backend, path, !!readOnly, { problems: setProblems, failure: () => refreshStatus(), command: (name) => run.current(name), fix: (problem) => fixProblem([problem]) }));
    }).catch((e) => { if (live) setError(`Could not start language support: ${e instanceof Error ? e.message : e}`); });
    const saved = (e: Event) => { const at = (e as CustomEvent<{ path: string }>).detail.path; if (same(at, path)) used?.backend?.saved?.(path, shown.state.doc.toString()); };
    window.addEventListener("wmux:file-saved", saved);
    return () => {
      live = false; stop(); window.removeEventListener("wmux:file-saved", saved); used?.release();
      setHelp(null); setProblems([]);
      if (editor.current === shown) shown.dispatch(setDiagnostics(shown.state, []));
    };
  }, [shown, language, servers, serverVersion]);

  const hints = pref["editor.inlayHints"] as "off" | "parameters" | "all" | undefined;
  useEffect(() => { if (shown && editor.current === shown) set(parts.hints, backend && !large && hints !== "off" ? inlayHints(backend, path, hints ?? "all") : []); }, [shown, backend, hints]);

  // Before a save the user asked for: format, then tidy line ends.
  const file = fileDocument(workspace.current, path);
  const eol = useSyncExternalStore(file.subscribe, () => file.state.eol);
  useEffect(() => {
    if (readOnly) return;
    const prepare = async () => {
      const { pref, rules } = latest.current;
      if (pref["editor.formatOnSave"]) {
        try { await Promise.race([format(), new Promise((_done, fail) => setTimeout(() => fail(new Error("the formatter took too long.")), 5000))]); }
        catch (e) { if (!(e instanceof NoFormatter)) setError(`Saved without formatting: ${e instanceof Error ? e.message : e}`); }
      }
      const view = editor.current;
      if (!view) return;
      const before = view.state.doc.toString();
      let next = before;
      // Two spaces at a line end mean a line break in Markdown.
      if (rules.trim ?? (pref["editor.trimWhitespace"] === true && !isMarkdown)) next = next.replace(/[ \t]+$/gm, "");
      if ((rules.finalNewline ?? pref["editor.finalNewline"] === true) && next && !next.endsWith("\n")) next += "\n";
      if (next !== before) view.dispatch({ changes: textChanges(before, next), userEvent: "input.format" });
    };
    file.prepare = prepare;
    return () => { if (file.prepare === prepare) file.prepare = null; };
  }, [file, readOnly, isMarkdown]);

  const menu = (e: React.MouseEvent) => {
    const view = editor.current;
    if (!view || !(e.target as HTMLElement).closest(".cm-content, .cm-gutters")) return;
    const { main } = view.state.selection, spot = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (spot !== null && e.button === 2 && (main.empty || spot < main.from || spot > main.to)) view.dispatch({ selection: { anchor: spot } });
    const selected = !view.state.selection.main.empty, word = !!view.state.wordAt(view.state.selection.main.head), change = changeAt(view.state);
    const copy = () => navigator.clipboard.writeText(view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to)).join("\n")).catch((e) => setError(`Could not copy: ${e}`));
    const code = !isMarkdown && language.id !== "text";
    openMenu(e, [
      ...(code ? [
        { label: "Go to Definition", hint: "F12", disabled: !word, run: () => run.current("definitions") },
        { label: "Find References", hint: "Shift+F12", disabled: !word, run: () => run.current("references") },
        ...(!readOnly ? [{ label: "Rename Symbol", hint: "F2", disabled: !word || !ready(), run: () => run.current("rename") }, { label: "Quick Fix", hint: "Ctrl+.", run: () => run.current("actions") }] : []),
      ] : []),
      { label: isMarkdown ? "Go to Heading" : "Go to Symbol", hint: "Ctrl+Shift+O", run: () => run.current("symbols") },
      ...(!readOnly ? [{ label: "Format File", hint: "Shift+Alt+F", run: () => run.current("format") }] : []),
      "-",
      ...(!readOnly ? [{ label: "Edit with AI", hint: "Alt+I", disabled: !selected, run: editWithAi }] : []),
      ...(!alone ? [{ label: selected ? "Add Selection to Chat" : "Add File to Chat", hint: "Ctrl+L", run: addToChat }] : []),
      ...(!readOnly || !alone ? ["-" as const] : []),
      ...(change && !readOnly ? [{ label: "Revert This Change", run: () => { view.dispatch({ changes: revertChange(view.state.doc, change), userEvent: "input.revert" }); view.focus(); } }, "-" as const] : []),
      ...(!readOnly ? [{ label: "Cut", hint: "Ctrl+X", disabled: !selected, run: () => { void copy(); view.dispatch(view.state.replaceSelection("")); view.focus(); } }] : []),
      { label: "Copy", hint: "Ctrl+C", disabled: !selected, run: () => { void copy(); } },
      ...(!readOnly ? [{ label: "Paste", hint: "Ctrl+V", run: () => { navigator.clipboard.readText().then((text) => { view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true }); view.focus(); }).catch((e) => setError(`Could not paste: ${e}`)); } }] : []),
      "-",
      { label: "Open in Another App", run: () => { openExternal(path).catch((e) => setError(String(e))); } },
    ]);
  };

  // Commands from the palette, sent to the editor used last.
  useEffect(() => {
    const act = (e: Event) => {
      const { command } = (e as CustomEvent<{ command: string }>).detail, view = editor.current;
      if (!view || lastUsed !== view) return;
      const simple: Record<string, (view: EditorView) => boolean> = { ...editorCommands, undo, redo, find: openSearchPanel, replace: openReplace, "next-change": nextChange, "previous-change": previousChange };
      if (simple[command]) { view.focus(); simple[command](view); }
      else if (command === "language") setChoosing(true);
      else if (command === "restart") { if (helpNow.current?.backend) restartLanguage(helpNow.current.backend); else void knownServers(true).then(() => serversChanged()); }
      else if (command === "ai") editWithAi();
      else if (command === "chat") addToChat();
      else run.current(command as LanguageCommand);
    };
    const use = () => { lastUsed = editor.current; };
    const el = pane.current;
    if (!lastUsed?.dom.isConnected) use();
    el?.addEventListener("focusin", use);
    window.addEventListener("wmux:editor-command", act);
    return () => { el?.removeEventListener("focusin", use); window.removeEventListener("wmux:editor-command", act); };
  });

  const relative = (at: string) => (at.replaceAll("\\", "/").toLowerCase().startsWith(workspace.current.replaceAll("\\", "/").toLowerCase() + "/") ? at.slice(workspace.current.length + 1) : at);
  const byFile = useMemo(() => { const groups = new Map<string, LanguageLocation[]>(); for (const at of locations) groups.set(at.path, [...(groups.get(at.path) ?? []), at]); return [...groups]; }, [locations]);
  const symbolItems = useMemo(() => (symbols ?? []).map((s, i): PickItem => ({ id: String(i), label: s.name, detail: `${s.kind}, line ${s.line}`, depth: s.depth })), [symbols]);
  const lineQuery = useCallback((query: string) => { const at = /^:?(\d+)(?:[:,](\d+))?$/.exec(query.trim()); return at ? { id: `line:${at[1]}:${at[2] ?? ""}`, label: `Go to line ${at[1]}${at[2] ? `, column ${at[2]}` : ""}` } : null; }, []);
  // Names nothing uses are dimmed in the text; listing them would bury the real problems.
  const listed = problems.filter((p) => !p.unused || p.severity !== "info");
  // This file as it is now, the rest as the last check found them.
  const inFolder = useMemo(() => {
    const groups = new Map<string, LanguageProblem[]>(listed.length ? [[path, listed]] : []);
    for (const p of everywhere) if (!same(p.path, path) && (!p.unused || p.severity !== "info")) groups.set(p.path, [...(groups.get(p.path) ?? []), p]);
    return [...groups].sort(([, a], [, b]) => Number(b.some((p) => p.severity === "error")) - Number(a.some((p) => p.severity === "error")));
  }, [everywhere, problems, path]);
  const rows = scope === "folder" ? inFolder.flatMap(([, list]) => list) : listed;
  useEffect(() => {
    if (panel !== "problems" || scope !== "folder") return;
    let live = true, turn = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const services = runningIn(workspace.current);
    const check = async () => {
      const mine = ++turn, now = () => live && mine === turn;
      setChecking("Checking the folder…");
      const found = await Promise.all(services.map(({ backend }) => backend.folderProblems(now, (done, total) => { if (now()) setChecking(`Checking ${done} of ${total} files…`); }).catch((e) => { if (now()) setError(`Could not check the folder: ${e instanceof Error ? e.message : e}`); return []; })));
      if (now()) { setEverywhere(found.flat().filter((p) => isInside(p.path, workspace.current))); setChecking(""); }
    };
    const again = () => { clearTimeout(timer); timer = setTimeout(() => void check(), 1500); };
    const stops = services.map(({ backend }) => backend.subscribe(again));
    void check();
    return () => { live = false; clearTimeout(timer); stops.forEach((stop) => stop()); };
  }, [panel, scope, backend]);
  const errors = problems.filter((p) => p.severity === "error").length, warnings = problems.filter((p) => p.severity === "warning").length;
  const serverMenu = (e: React.MouseEvent) => {
    const offer = help?.offer, items: MenuItem[] = [];
    if (backend) {
      if (backend.state === "error") items.push({ label: backend.detail.slice(0, 300), disabled: true, run: () => {} }, "-");
      items.push({ label: `Restart ${backend.name}`, run: () => restartLanguage(backend) });
      if (backend.sync) items.push({ label: `Stop in this folder`, run: () => { allowServer(workspace.current, language.server!, "no"); restartLanguage(backend); } });
    }
    if (offer?.state === "missing") items.push(
      ...(!alone ? [{ label: `Install ${offer.server.program}`, run: () => tell("wmux:run-in-terminal", { command: offer.server.install, name: `Install ${offer.server.program}`, folder: workspace.current }) }] : []),
      { label: "Copy Install Command", run: () => { navigator.clipboard.writeText(offer.server.install).catch(() => {}); } },
      { label: "Look Again", run: () => { void knownServers(true).then(() => serversChanged()); } });
    else if (offer) items.push({ label: `Start ${offer.server.program} in This Folder`, run: () => allowServer(workspace.current, offer.server.language, "yes") },
      ...(offer.state === "ask" ? [{ label: "Not in This Folder", run: () => allowServer(workspace.current, offer.server.language, "no") }] : []));
    openMenu(e, items);
  };
  const problemRow = (p: LanguageProblem, i: number) => <button key={i} data-row className="interactive flex w-full items-start gap-2 rounded-sm px-2 py-1 text-left hover:bg-accent" onClick={() => go(p)}>{severityIcon[p.severity]}<span className="min-w-0 flex-1 whitespace-pre-wrap">{p.message}</span><span className="shrink-0 text-tiny text-muted-foreground">{problemCode(p)}</span><span className="shrink-0 text-tiny text-muted-foreground">Line {p.line}</span></button>;
  const offer = help?.offer;
  const statusLine = shown && <>
    <CursorPosition view={shown} onClick={() => run.current("symbols")} />
    {(backend || listed.length > 0) && backend?.state !== "error" && <button className={statusButton} title="Problems (Ctrl+Shift+M)" onClick={() => run.current("problems")}>{errors || warnings ? [errors && count(errors, "error"), warnings && count(warnings, "warning")].filter(Boolean).join(", ") : "No problems"}</button>}
    {!readOnly && <button className={statusButton} title="Indentation" onClick={(e) => openMenu(e, [
      ...[2, 4, 8].map((size) => ({ label: `Indent with ${size} spaces`, hint: !indent.tabs && indent.size === size ? "Current" : undefined, run: () => setChosenIndent({ tabs: false, size }) })), "-",
      ...[2, 4, 8].map((size) => ({ label: `Indent with tabs, ${size} wide`, hint: indent.tabs && indent.size === size ? "Current" : undefined, run: () => setChosenIndent({ tabs: true, size }) })),
    ])}>{indent.tabs ? "Tabs" : `Spaces: ${indent.size}`}</button>}
    {!readOnly && eol && <button className={statusButton} title="Line ends" onClick={(e) => openMenu(e, [{ label: "LF, for Linux and macOS", hint: eol === "\n" ? "Current" : undefined, run: () => file.update({ eol: "\n" }) }, { label: "CRLF, for Windows", hint: eol === "\r\n" ? "Current" : undefined, run: () => file.update({ eol: "\r\n" }) }])}>{eol === "\n" ? "LF" : "CRLF"}</button>}
    <button className={statusButton} title="Language of this file" onClick={() => setChoosing(true)}>{language.name}</button>
    {(backend && (backend.sync || backend.state !== "ready") || offer) && <button className={statusButton} onClick={serverMenu}
      title={backend ? backend.detail || `${backend.name} is running` : offer!.state === "missing" ? `Install ${offer!.server.program} for suggestions, errors and go to definition` : `${offer!.server.program} adds suggestions, errors and go to definition. It can run this project's build scripts.`}>
      {backend ? backend.state === "error" ? `${backend.name} stopped` : backend.detail ? `${backend.name}: ${backend.detail}` : backend.name : offer!.state === "missing" ? `${offer!.server.program} not installed` : `Start ${offer!.server.program}`}</button>}
  </>;

  return (
    <div ref={pane} className="wmux-code-editor relative flex h-full min-h-0 min-w-0 flex-1 flex-col" onContextMenu={menu}
      style={{ "--editor-font": String(pref["editor.fontFamily"] ?? "") || undefined, "--editor-size": pref["editor.fontSize"] ? `${pref["editor.fontSize"]}px` : undefined } as React.CSSProperties}>
      {error && !renaming && <div role="alert" className="flex shrink-0 items-start gap-2 bg-review-bg px-4 py-1 text-tiny text-review"><span className="min-w-0 flex-1 whitespace-pre-wrap">{error}</span><IconButton label="Dismiss" icon={X} className="p-0.5" onClick={() => setError("")} /></div>}
      <div className="relative flex min-h-0 flex-1">
        <div ref={host} className="h-full min-h-0 min-w-0 flex-1 overflow-hidden" />
        {shown && minimap && <Minimap lines={lines} scroller={scroller} />}
        {shown && !readOnly && <InlineEdit editor={shown} path={path} />}
      </div>
      {panel && <section aria-label={panel} className="flex max-h-64 min-h-0 shrink-0 flex-col border-t line text-small" onKeyDown={(e) => {
        if (e.key === "Escape") { e.stopPropagation(); setPanel(null); editor.current?.focus(); }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-row]")], at = rows.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
      }}>
        <div className="flex shrink-0 items-center gap-2 px-4 py-1">
          <h3 className="flex-1 font-medium">{{ problems: "Problems", references: "References", definitions: "Definitions", edits: "Changed files, not saved yet" }[panel]}{(panel === "references" || panel === "definitions") && !busy && locations.length ? <span className="font-normal text-muted-foreground"> {locations.length} in {count(byFile.length, "file")}</span> : null}</h3>
          {panel === "problems" && checking && scope === "folder" && <span role="status" className="text-tiny text-muted-foreground">{checking}</span>}
          {panel === "problems" && <div role="group" aria-label="Where" className="flex gap-1">{(["file", "folder"] as const).map((at) => <button key={at} aria-pressed={scope === at} onClick={() => setScope(at)}
            className={`interactive rounded-sm px-2 py-1 ${scope === at ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent"}`}>{at === "file" ? "This file" : "Whole folder"}</button>)}</div>}
          {panel === "problems" && rows.length > 0 && !alone && <Button variant="ghost" onClick={() => (scope === "folder" ? fixFolder : fixProblem)(rows)}>Ask the agent to fix {rows.length > 40 ? "the first 40" : rows.length > 1 ? "all" : "it"}</Button>}
          {panel === "edits" && <Button disabled={busy} onClick={async () => { setBusy(true); try { for (const doc of edited) await doc.save(); setPanel(null); } catch (e) { setError(String(e)); } finally { setBusy(false); } }}>Save all</Button>}
          <Button variant="ghost" onClick={() => { setPanel(null); editor.current?.focus(); }}>Close</Button>
        </div>
        <div className="min-h-0 overflow-auto px-2 pb-2">
          {panel === "problems" ? <>
            {!rows.length && !(scope === "folder" && checking) && <p className="px-2 text-muted-foreground">{scope === "folder" ? "No problems found. Only projects with a file open and a language service are checked." : "No problems in this file."}</p>}
            {scope === "folder" ? inFolder.map(([at, list]) => <div key={at}>
              <p className="truncate px-2 pt-1 text-tiny text-muted-foreground" title={at}>{relative(at)}</p>
              {list.map(problemRow)}
            </div>) : listed.map(problemRow)}
          </> : panel === "edits" ? edited.map((doc) => <button key={doc.path} data-row className="interactive block w-full truncate rounded-sm px-2 py-1 text-left hover:bg-accent" onClick={() => { void openLanguageLocation(doc.path, 1, workspace.current).catch((e) => setError(String(e))); }}>{relative(doc.path)}</button>)
            : busy ? <p role="status" className="px-2 text-muted-foreground">Searching…</p> : <>
              {!locations.length && <p className="px-2 text-muted-foreground">Nothing found.</p>}
              {byFile.map(([at, list]) => <div key={at}>
                <p className="truncate px-2 pt-1 text-tiny text-muted-foreground" title={at}>{relative(at)}</p>
                {list.map((l, i) => <button key={i} data-row className="interactive flex w-full gap-3 rounded-sm px-2 py-1 text-left hover:bg-accent" onClick={() => go(l)}><span className="w-12 shrink-0 text-right text-muted-foreground">{l.line}</span><span className="min-w-0 truncate font-mono">{l.text.trim()}</span></button>)}
              </div>)}
            </>}
        </div>
      </section>}
      <Dialog open={renaming} title="Rename symbol" onClose={() => { setRenaming(false); setError(""); editor.current?.focus(); }} footer={<>
        <Button onClick={() => setRenaming(false)}>Cancel</Button>
        <Button disabled={busy || !rename.trim()} onClick={() => void previewRename(false)}>Preview</Button>
        <Button variant="primary" disabled={busy || !rename.trim()} onClick={() => void previewRename(true)}>Rename</Button></>}>
        <label className="flex flex-col gap-1 text-small">New name<input autoFocus onFocus={(e) => e.target.select()} aria-label="New symbol name" value={rename} onChange={(e) => { setRename(e.target.value); setEditPlan(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void previewRename(true); } }} className="rounded-md border line bg-background px-2 py-1 font-mono outline-none focus:outline-2 focus:outline-ring" /></label>
        {editPlan && <ul aria-label="Files to change" className="mt-2 max-h-48 overflow-auto text-small">{editPlan.map((edit) => <li key={edit.path} className="flex gap-3 py-1"><span className="min-w-0 flex-1 truncate">{relative(edit.path)}</span><span className="text-muted-foreground">{count(edit.changes.length, "change")}</span></li>)}</ul>}
        {error && <p role="alert" className="mt-2 text-small text-destructive">{error}</p>}
      </Dialog>
      <PickList open={!!symbols} title={isMarkdown ? "Go to heading or line" : "Go to symbol or line"} placeholder="Name, or a line number" items={symbolItems} empty="Nothing with this name." onQuery={lineQuery} onClose={() => setSymbols(null)}
        onPick={(item) => {
          const line = /^line:(\d+):(\d*)$/.exec(item.id), symbol = symbols?.[Number(item.id)];
          if (line) go({ path, start: -1, length: 0, line: Number(line[1]), column: Number(line[2]) || 1, text: "" });
          else if (symbol) go({ path, start: symbol.start, length: 0, line: symbol.line, column: 1, text: "" });
        }} />
      <PickList open={choosing} title="Language of this file" placeholder="Find a language" empty="No such language." onClose={() => setChoosing(false)} onPick={(item) => chooseLanguage(path, item.id || null)}
        items={[...(languageIsChosen(path) ? [{ id: "", label: "Detect from the file name" }] : []), ...LANGUAGES.map((l) => ({ id: l.id, label: l.name, detail: l.id === language.id ? "Current" : (l.ext ?? []).slice(0, 4).map((ext) => `.${ext}`).join(" ") }))]} />
      {status && createPortal(statusLine, status)}
      {crumb && shown && createPortal(<CurrentSymbol view={shown} language={language.id} onClick={() => run.current("symbols")} />, crumb)}
    </div>
  );
}

let lastUsed: EditorView | null = null;

/** Spaces up to the next tab stop. */
function softTab(view: EditorView, size: number) {
  const { state } = view;
  view.dispatch(state.update(state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head), spaces = " ".repeat(size - ((range.head - line.from) % size));
    return { changes: { from: range.head, insert: spaces }, range: range.map(state.changes({ from: range.head, insert: spaces }), 1) };
  }), { userEvent: "input", scrollIntoView: true }));
  return true;
}

/** The function, class or heading at the cursor, with the ones around it. */
function CurrentSymbol({ view, language, onClick }: { view: EditorView; language: string; onClick: () => void }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, read: Text | null = null, symbols = new Map<number, string>();
    const look = () => {
      const { doc, selection, tabSize } = view.state;
      if (doc.length > LARGE / 5) { setNames([]); return; }
      if (doc !== read) { read = doc; symbols = new Map(textSymbols(doc.toString(), language).map((s) => [s.line, s.name])); }
      const at = doc.lineAt(selection.main.head).number;
      const next = [...blockStarts(doc, at, tabSize, language === "markdown"), at].flatMap((line) => symbols.get(line) ?? []);
      setNames((old) => (old.join("\n") === next.join("\n") ? old : next));
    };
    const soon = () => { clearTimeout(timer); timer = setTimeout(look, 150); };
    view.dom.addEventListener("vmux-moved", soon);
    look();
    return () => { clearTimeout(timer); view.dom.removeEventListener("vmux-moved", soon); };
  }, [view, language]);
  if (!names.length) return null;
  return <button className="interactive flex min-w-0 items-center gap-1 rounded-sm px-1 hover:bg-accent hover:text-foreground" title="Go to symbol (Ctrl+Shift+O)" onClick={onClick}>
    {names.map((name, i) => <span key={i} className="flex min-w-0 items-center gap-1"><ChevronRight className="size-3 shrink-0" /><span className="truncate">{name}</span></span>)}
  </button>;
}

function CursorPosition({ view, onClick }: { view: EditorView; onClick: () => void }) {
  const [, moved] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let frame = 0;
    const watch = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(moved); };
    view.dom.addEventListener("vmux-moved", watch);
    moved();
    return () => { cancelAnimationFrame(frame); view.dom.removeEventListener("vmux-moved", watch); };
  }, [view]);
  const { selection, doc } = view.state, at = selection.main.head, line = doc.lineAt(at);
  const picked = selection.ranges.reduce((sum, range) => sum + range.to - range.from, 0);
  return <button className={statusButton} title="Go to line or symbol (Ctrl+G)" onClick={onClick}>Ln {line.number}, Col {at - line.from + 1}{selection.ranges.length > 1 ? `, ${selection.ranges.length} cursors` : picked ? `, ${picked} selected` : ""}</button>;
}
