import { useNarrowPane } from "./file-responsive";
// Loaded only when a file is opened; each pane owns its document and undo history.
import { Compartment, EditorState, type Text } from "@codemirror/state";
import { EditorView, MatchDecorator, ViewPlugin, Decoration, crosshairCursor, drawSelection, dropCursor,
  highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, rectangularSelection, scrollPastEnd } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { search, searchKeymap, highlightSelectionMatches, openSearchPanel } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { styleTags, tags } from "@lezer/highlight";
import { useEffect, useMemo, useRef, useState } from "react";
import { InlineEdit, inlineEditExtensions } from "./inline-edit";
import { Minimap } from "./minimap";
import { useVmuxSettings } from "../settings/store";
import { markdownWriting } from "./editor-md";
import { registerChatCodeEditor } from "./markdown/code-insertion";
import { acquireLanguageService, applyLanguageEdits, openLanguageLocation } from "./file-language-service";
import { languageExtensions, refreshLanguageDiagnostics, type LanguageCommand } from "./file-language-codemirror";
import type { LanguageAction, LanguageEdit, LanguageLocation, LanguageProblem } from "./file-language-project";
import type { FileDocument } from "./file-document";
import { openExternal } from "../api";
import { Button, Dialog } from "../ui";

const colors = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--destructive)" },
  { tag: [tags.string, tags.regexp], color: "color-mix(in srgb, var(--primary) 45%, var(--foreground))" },
  { tag: [tags.number, tags.bool, tags.null, tags.propertyName, tags.attributeName], color: "var(--primary)" },
  { tag: tags.comment, color: "var(--muted-foreground)" },
  { tag: [tags.typeName, tags.className], color: "var(--warning)" },
  { tag: tags.tagName, color: "var(--status-active)" },
  { tag: [tags.meta, tags.annotation], color: "var(--primary)" },
  { tag: tags.heading, color: "var(--primary)", fontWeight: "bold" },
  { tag: tags.list, color: "var(--warning)" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "var(--foreground)" },
  { tag: tags.monospace, color: "color-mix(in srgb, var(--primary) 45%, var(--foreground))" },
]);

function languageOf(path: string) {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (/\.(md|markdown|mdx)$/.test(name)) return markdown({
    base: markdownLanguage, extensions: { remove: ["IndentedCode"], props: [styleTags({
      "OrderedList/... BulletList/...": tags.content, ListMark: tags.list, HeaderMark: tags.heading,
    })] }, completeHTMLTags: false,
  });
  if (/\.(jsx?|mjs|cjs|tsx?|mts|cts)$/.test(name)) return javascript({
    typescript: /\.(tsx?|mts|cts)$/.test(name), jsx: /\.[jt]sx$/.test(name),
  });
  if (/\.(json|jsonc|json5|webmanifest)$|^\.(babelrc|eslintrc|prettierrc)$/.test(name)) return json();
  if (/\.css$/.test(name)) return css();
  if (/\.(html?|xhtml)$/.test(name)) return html();
  if (/\.(py|pyw|pyi)$/.test(name)) return python();
  if (/\.rs$/.test(name)) return rust();
  return [];
}

function openFile(from: string, to: string) {
  let target = to.replace(/#.*$/, "");
  try { target = decodeURIComponent(target); } catch { /* A plain % in the name. */ }
  const parts = from.split(/[\\/]/).slice(0, -1);
  for (const step of target.split(/[\\/]/)) {
    if (step === "..") parts.pop();
    else if (step && step !== ".") parts.push(step);
  }
  window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: parts.join("\\") }));
}

const fileLinks = new MatchDecorator({
  regexp: /\]\(([^)\s]+)\)/g,
  decorate: (add, from, _to, match) => {
    if (!/^(https?:|mailto:|#)/i.test(match[1])) add(from + 2, from + 2 + match[1].length,
      Decoration.mark({ class: "cm-file-link", attributes: { title: "Open file (Ctrl+click)", "data-wmux-file-link": match[1] } }));
  },
});
const markdownLinks = ViewPlugin.fromClass(class {
  decorations;
  constructor(view: EditorView) { this.decorations = fileLinks.createDeco(view); }
  update(update: Parameters<typeof fileLinks.updateDeco>[0]) {
    this.decorations = fileLinks.updateDeco(update, this.decorations);
  }
}, { decorations: (value) => value.decorations });

export interface EditorHandle { reveal: (line: number, column?: number) => void }

export default function CodeEditor({ path, folder, text, readOnly, wrap, onChange, onSave, onScroll, onReady }: {
  path: string; folder?: string; text: string; readOnly?: boolean; wrap?: boolean; onChange?: (text: string) => void; onSave?: () => void;
  /** Scroll position from 0 to 1, for keeping a preview in step. */
  onScroll?: (ratio: number) => void; onReady?: (editor: EditorHandle | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const wrapping = useRef(new Compartment());
  const [shown, setShown] = useState<EditorView | null>(null);
  const [doc, setDoc] = useState<Text | null>(null);
  const calls = useRef({ onChange, onSave, onScroll, onReady });
  calls.current = { onChange, onSave, onScroll, onReady };
  const prefs = useVmuxSettings();
  // Inactive workspace panes stay mounted; retain the matching root when focus moves elsewhere.
  const workspace = useRef(path.replace(/[\\/][^\\/]*$/, ""));
  if (folder) workspace.current = folder;
  else if (!path.replace(/\\/g, "/").toLowerCase().startsWith(workspace.current.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() + "/")) {
    workspace.current = path.replace(/[\\/][^\\/]*$/, "");
  }
  if (!folder && prefs.folder && path.replace(/\\/g, "/").toLowerCase().startsWith(prefs.folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() + "/")) {
    workspace.current = prefs.folder;
  }
  const { ref: pane, narrow } = useNarrowPane();
  const minimap = !narrow && prefs.values["editor.minimap"] !== false && prefs.values["editor.minimap.enabled"] !== false;
  const showMinimap = useRef(minimap);
  showMinimap.current = minimap;
  const zoom = prefs.values["appearance.contentZoom"];
  const lines = useMemo(() => minimap && doc ? doc.toJSON().map((text) => ({ text })) : [], [doc, minimap]);
  const supported = /\.[cm]?[jt]sx?$/i.test(path);
  const language = useRef<ReturnType<typeof acquireLanguageService> | null>(null);
  const [problems, setProblems] = useState<LanguageProblem[]>([]);
  const [serviceError, setServiceError] = useState("");
  const [serviceBusy, setServiceBusy] = useState(false);
  const [panel, setPanel] = useState<LanguageCommand | "edits" | null>(null);
  const [locations, setLocations] = useState<LanguageLocation[]>([]);
  const [rename, setRename] = useState("");
  const renameInput = useRef("");
  const [editPlan, setEditPlan] = useState<LanguageEdit[] | null>(null);
  const [actions, setActions] = useState<LanguageAction[]>([]);
  const [edited, setEdited] = useState<FileDocument[]>([]);
  const command = useRef<(name: LanguageCommand) => void>(() => {});
  const go = (location: LanguageLocation) => {
    const view = editor.current;
    if (view && location.path.replaceAll("\\", "/").toLowerCase() === path.replaceAll("\\", "/").toLowerCase()) {
      const at = Math.min(location.start, view.state.doc.length);
      view.dispatch({ selection: { anchor: at, head: Math.min(at + location.length, view.state.doc.length) }, effects: EditorView.scrollIntoView(at, { y: "center" }) }); view.focus();
    } else void openLanguageLocation(location.path, location.line, workspace.current).catch((e) => setServiceError(String(e)));
  };
  const runLanguage = async (name: LanguageCommand, previewRename = false) => {
    const view = editor.current, current = language.current;
    if (!view || !current) return;
    setServiceError(""); setPanel(name);
    if (name === "rename" && !previewRename) {
      const word = view.state.wordAt(view.state.selection.main.head);
      renameInput.current = word ? view.state.sliceDoc(word.from, word.to) : "";
      setRename(renameInput.current); setEditPlan(null); return;
    }
    if (name === "problems") return;
    setServiceBusy(true); setLocations([]); setActions([]);
    const text = view.state.doc.toString();
    try {
      const result = await current.service.request<LanguageLocation[] | LanguageEdit[] | LanguageAction[]>({ method: name, path, text, position: view.state.selection.main.head, name: previewRename ? rename : undefined });
      if (current !== language.current || text !== view.state.doc.toString() || (previewRename && rename !== renameInput.current)) return;
      if (name === "rename") setEditPlan(result as LanguageEdit[]);
      else if (name === "actions") setActions(result as LanguageAction[]);
      else { setLocations(result as LanguageLocation[]); if (name === "definitions" && result.length === 1) go(result[0] as LanguageLocation); }
    } catch (e) { if (current === language.current) setServiceError(String(e)); }
    finally { if (current === language.current) setServiceBusy(false); }
  };
  command.current = (name) => { void runLanguage(name); };
  const applyEdits = async (edits: LanguageEdit[]) => {
    setServiceBusy(true);
    try { setEdited(await applyLanguageEdits(workspace.current, edits)); setEditPlan(null); setPanel("edits"); }
    catch (e) { setServiceError(String(e)); }
    finally { setServiceBusy(false); }
  };

  useEffect(() => {
    const isMarkdown = /\.(md|markdown|mdx)$/i.test(path);
    const session = supported ? acquireLanguageService(workspace.current) : null;
    language.current = session;
    setServiceError(""); setPanel(null); setProblems([]);
    const ed = new EditorView({ parent: host.current!, state: EditorState.create({
      doc: text,
      extensions: [
        languageOf(path), syntaxHighlighting(colors), lineNumbers(), highlightActiveLineGutter(),
        ...(session ? [languageExtensions(session.service, path, !!readOnly, setProblems, setServiceError, (name) => command.current(name))] : []),
        history(), foldGutter(), drawSelection(), dropCursor(), indentOnInput(), bracketMatching(), closeBrackets(),
        rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(), scrollPastEnd(),
        EditorState.allowMultipleSelections.of(true), EditorState.tabSize.of(2), indentUnit.of("  "),
        EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ "aria-label": path.split(/[\\/]/).pop() || "File editor", tabindex: "0" }),
        wrapping.current.of(wrap ? EditorView.lineWrapping : []),
        search(), keymap.of([{ key: "Mod-h", run: openSearchPanel }, ...closeBracketsKeymap,
          ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
        ...(readOnly ? [] : inlineEditExtensions),
        ...(isMarkdown ? [readOnly ? [] : markdownWriting(() => workspace.current, path), markdownLinks, EditorView.domEventHandlers({ click: (event) => {
          if (!event.ctrlKey && !event.metaKey) return false;
          const link = (event.target as HTMLElement).closest<HTMLElement>("[data-wmux-file-link]");
          if (!link) return false;
          event.preventDefault(); openFile(path, link.dataset.wmuxFileLink!); return true;
        } })] : []),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          if (showMinimap.current) setDoc(update.state.doc);
          calls.current.onChange?.(update.state.doc.toString());
        }),
      ],
    }) });
    editor.current = ed;
    const unregisterChatCode = registerChatCodeEditor(ed);
    scroller.current = ed.scrollDOM;
    setDoc(ed.state.doc); setShown(ed);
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
      ed.dispatch({ selection: { anchor: position, head: column === undefined ? at.to : position }, effects: EditorView.scrollIntoView(position, { y: "center" }) });
      ed.focus();
    } });
    return () => {
      el.removeEventListener("keydown", keys, true); ed.scrollDOM.removeEventListener("scroll", scroll);
      calls.current.onReady?.(null); editor.current = null; scroller.current = null; setShown(null); unregisterChatCode(); ed.destroy();
      language.current = null; session?.release();
    };
  }, [path, readOnly]);
  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === text) return;
    let from = 0, to = current.length, end = text.length;
    while (from < to && from < end && current[from] === text[from]) from++;
    while (to > from && end > from && current[to - 1] === text[end - 1]) { to--; end--; }
    view.dispatch({ changes: { from, to, insert: text.slice(from, end) } });
  }, [text]);
  useEffect(() => {
    editor.current?.dispatch({ effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);
  useEffect(() => { editor.current?.requestMeasure(); }, [zoom]);
  useEffect(() => { if (minimap && editor.current) setDoc(editor.current.state.doc); }, [minimap]);
  return (
    <div ref={pane} className="wmux-code-editor relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {!/\.(md|markdown|mdx)$/i.test(path) && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b line px-2 py-1 text-tiny">
        {supported ? <>
          <button className="interactive rounded-sm p-1 text-primary" title="Go to definition (F12)" onClick={() => command.current("definitions")}>Definition</button>
          <button className="interactive rounded-sm p-1 text-primary" title="Find references (Shift+F12)" onClick={() => command.current("references")}>References</button>
          {!readOnly && <button className="interactive rounded-sm p-1 text-primary" title="Rename symbol (F2)" onClick={() => command.current("rename")}>Rename</button>}
          <button className="interactive rounded-sm p-1 text-primary" onClick={() => command.current("problems")}>Problems ({problems.length})</button>
          {!readOnly && <button className="interactive rounded-sm p-1 text-primary" title="Code actions (Ctrl+.)" onClick={() => command.current("actions")}>Code actions</button>}
          <button className="interactive rounded-sm p-1 text-muted-foreground" title="Reload workspace source snapshots" onClick={() => {
            const session = language.current;
            if (!session) return;
            session.service.ready = session.service.refresh();
            void session.service.ready.then(() => { editor.current?.dispatch({ effects: refreshLanguageDiagnostics.of() }); setServiceError(""); }).catch((e) => setServiceError(String(e)));
          }}>Refresh services</button>
        </> : <span className="text-muted-foreground">Language services unavailable for this language.</span>}
        <button className="interactive rounded-sm p-1 text-primary" onClick={() => { void openExternal(path).catch((e) => setServiceError(String(e))); }}>Open externally</button>
      </div>}
      {serviceError && <p role="alert" className="shrink-0 bg-review-bg px-2 py-1 text-tiny text-review">{serviceError}</p>}
      {supported && <p className="shrink-0 px-2 text-tiny text-muted-foreground">TS/JS workspace sources. Dependency types and project references: use external editor.</p>}
      {panel && panel !== "rename" && <section aria-label={panel} className="max-h-48 shrink-0 overflow-auto border-b line p-2 text-small">
        <div className="flex gap-2"><span className="flex-1 capitalize">{panel}</span><button className="interactive rounded-sm px-2 text-primary" onClick={() => setPanel(null)}>Close</button></div>
        {serviceBusy ? <p role="status" className="text-muted-foreground">Reading language service...</p> : panel === "problems" ? <>
          {!problems.length && <p className="text-muted-foreground">No problems in this file.</p>}
          {problems.map((problem, i) => <button key={i} className="interactive block w-full rounded-sm p-1 text-left text-destructive" onClick={() => go(problem)}>Line {problem.line}: {problem.message} (TS{problem.code})</button>)}
        </> : panel === "actions" ? <>
          {!actions.length && <p className="text-muted-foreground">No code actions at cursor.</p>}
          {actions.map((action, i) => <button key={i} className="interactive block rounded-sm p-1 text-left text-primary" onClick={() => void applyEdits(action.edits)}>{action.description}</button>)}
        </> : panel === "edits" ? <>
          <p className="text-muted-foreground">Edits applied to buffers. Review files, then save.</p>
          {edited.map((doc) => <button key={doc.path} className="interactive block rounded-sm p-1 text-left text-primary" onClick={() => { void openLanguageLocation(doc.path, 1, workspace.current).catch((e) => setServiceError(String(e))); }}>{doc.path}</button>)}
          <Button disabled={serviceBusy} onClick={async () => { setServiceBusy(true); try { for (const doc of edited) await doc.save(); setPanel(null); } catch (e) { setServiceError(String(e)); } finally { setServiceBusy(false); } }}>Save edited files</Button>
        </> : <>
          {!locations.length && <p className="text-muted-foreground">No {panel} found.</p>}
          {locations.map((location, i) => <button key={i} className="interactive block w-full truncate rounded-sm p-1 text-left text-primary" onClick={() => go(location)}>{location.path}:{location.line} {location.text}</button>)}
        </>}
      </section>}
      <Dialog open={panel === "rename"} title="Rename symbol" onClose={() => setPanel(null)} footer={<><Button onClick={() => setPanel(null)}>Cancel</Button><Button disabled={serviceBusy || !rename.trim()} onClick={() => void runLanguage("rename", true)}>Preview rename</Button>{editPlan && <Button disabled={serviceBusy || !editPlan.length} onClick={() => void applyEdits(editPlan)}>Apply rename</Button>}</>}>
        <label className="flex flex-col gap-1 text-small">New name<input autoFocus aria-label="New symbol name" value={rename} onChange={(e) => { renameInput.current = e.target.value; setRename(e.target.value); setEditPlan(null); }} className="rounded-md border line bg-background px-2 py-1 outline-none focus:outline-2 focus:outline-ring" /></label>
        {editPlan && <ul className="max-h-48 overflow-auto py-2 text-small">{editPlan.map((edit) => <li key={edit.path}>{edit.path}: {edit.changes.length} changes</li>)}</ul>}
        {serviceError && <p role="alert" className="text-small text-destructive">{serviceError}</p>}
      </Dialog>
      <div className="relative flex min-h-0 flex-1">
      <div ref={host} className="h-full min-h-0 min-w-0 flex-1 overflow-hidden" />
      {shown && minimap && <Minimap lines={lines} scroller={scroller} />}
      {shown && !readOnly && <InlineEdit editor={shown} path={path} />}
      </div>
    </div>
  );
}
