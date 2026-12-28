// A small client for language servers (rust-analyzer, pyright, gopls and others). It answers the same requests as the
// built-in TypeScript service in file-language-service.ts, so the editor has one set of panels for every language.
import { lspSend, lspStart, lspStop, onLsp, readFiles } from "../api";
import { fileDocuments } from "./file-document";
import { onDiskChange, isInside } from "./file-watch";
import { languageFor } from "./languages";
import type { LanguageBackend, LanguageAsk } from "./file-language-service";
import type { LanguageAction, LanguageCompletion, LanguageEdit, LanguageFound, LanguageHint, LanguageLocation, LanguageProblem, LanguageSignature, LanguageSymbol } from "./file-language-project";

interface Position { line: number; character: number }
interface Range { start: Position; end: Position }
interface TextEdit { range: Range; newText: string }
interface WorkspaceEdit { changes?: Record<string, TextEdit[]>; documentChanges?: ({ textDocument: { uri: string }; edits: TextEdit[] } | { kind: string })[] }
interface Diagnostic { range: Range; severity?: number; code?: number | string; source?: string; message: string; tags?: number[] }
interface CodeAction { title: string; edit?: WorkspaceEdit; command?: string | { command: string; arguments?: unknown[] }; arguments?: unknown[]; data?: unknown; disabled?: unknown }
interface Item { label: string; kind?: number; detail?: string; documentation?: string | { value: string }; sortText?: string; filterText?: string; insertText?: string; insertTextFormat?: number;
  textEdit?: TextEdit | { newText: string; insert: Range; replace: Range }; additionalTextEdits?: TextEdit[]; labelDetails?: { detail?: string; description?: string } }

export const toUri = (path: string) => `file:///${path.replace(/\\/g, "/").split("/").map((part, i) => (i === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join("/")}`;
export const fromUri = (uri: string) => { let path = uri.replace(/^file:\/\/\/?/, ""); try { path = decodeURIComponent(path); } catch { /* A plain % in the name. */ } return path.replace(/\//g, "\\").replace(/^[a-z]:/, (drive) => drive.toUpperCase()); };
const key = (path: string) => path.replace(/\//g, "\\").toLowerCase();

export function offsetAt(text: string, at: Position) {
  let from = 0;
  for (let line = 0; line < at.line; line++) { const next = text.indexOf("\n", from); if (next < 0) return text.length; from = next + 1; }
  const end = text.indexOf("\n", from);
  return Math.min(from + at.character, end < 0 ? text.length : end);
}
export function positionAt(text: string, offset: number): Position {
  const before = text.slice(0, offset), start = before.lastIndexOf("\n") + 1;
  let line = 0;
  for (let i = before.indexOf("\n"); i >= 0; i = before.indexOf("\n", i + 1)) line++;
  return { line, character: offset - start };
}
const span = (text: string, range: Range) => { const start = offsetAt(text, range.start); return { start, length: Math.max(0, offsetAt(text, range.end) - start) }; };
const words = (value: unknown): string => typeof value === "string" ? value : Array.isArray(value) ? value.map(words).filter(Boolean).join("\n\n")
  : value && typeof value === "object" ? ("language" in value ? `\`\`\`\n${(value as unknown as { value: string }).value}\n\`\`\`` : String((value as { value?: string }).value ?? "")) : "";

/** Snippets of the protocol, in the form the editor's completion takes. */
export const snippetOf = (text: string) => text.replace(/\\([$}\\])|\$\{(\d+)\|([^,|]*)[^|]*\|\}|\$\{(\d+):([^${}]*)\}|\$\{(\d+)\}|\$(\d+)/g,
  (_all, escaped, choice, first, named, name, braced, bare) => {
    if (escaped) return escaped === "}" ? "\\}" : escaped;
    const n = choice ?? named ?? braced ?? bare;
    return n === "0" ? `\${${name ?? ""}}` : `\${${n}${first ?? name ? `:${first ?? name}` : ""}}`;
  });

const KIND = ["", "text", "method", "function", "function", "property", "variable", "class", "interface", "namespace", "property", "keyword", "constant", "enum", "keyword", "text", "text", "text", "text", "text", "constant", "constant", "class", "keyword", "keyword", "type"];
const SYMBOL = ["", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface", "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key", "null", "enum member", "struct", "event", "operator", "type"];

const CAPABILITIES = {
  general: { positionEncodings: ["utf-16"] },
  window: { workDoneProgress: true, showMessage: {} },
  workspace: { applyEdit: true, configuration: true, workspaceFolders: true, didChangeWatchedFiles: { dynamicRegistration: true }, workspaceEdit: { documentChanges: true }, symbol: {}, inlayHint: { refreshSupport: true }, executeCommand: {} },
  textDocument: {
    synchronization: { didSave: true }, publishDiagnostics: { tagSupport: { valueSet: [1, 2] } },
    completion: { contextSupport: true, completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], labelDetailsSupport: true, resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] } } },
    hover: { contentFormat: ["markdown", "plaintext"] }, signatureHelp: { signatureInformation: { documentationFormat: ["plaintext"], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
    definition: { linkSupport: true }, references: {}, rename: { prepareSupport: true }, formatting: {}, documentSymbol: { hierarchicalDocumentSymbolSupport: true }, inlayHint: {},
    codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ["", "quickfix", "refactor", "source", "source.organizeImports"] } }, resolveSupport: { properties: ["edit"] }, dataSupport: true, disabledSupport: true },
  },
};

let nextId = Math.floor(Math.random() * 1e9);

export class LanguageServer implements LanguageBackend {
  readonly id = ++nextId;
  state: LanguageBackend["state"] = "starting";
  detail = "Starting";
  references = 0;
  private next = 0;
  private pending = new Map<number, { resolve: (value: never) => void; reject: (reason: Error) => void }>();
  private open = new Map<string, { path: string; version: number; text: string; views: number }>();
  private found = new Map<string, Diagnostic[]>();
  private spelled = new Map<string, string>();
  private watchers = new Set<() => void>();
  private progress = new Map<unknown, string>();
  private stops: (() => void)[] = [];
  private can: Record<string, unknown> = {};
  private ready: Promise<void>;
  constructor(readonly name: string, readonly language: string, readonly root: string, private apply: (edits: LanguageEdit[]) => Promise<unknown>) {
    this.ready = this.start();
    this.ready.catch((e) => this.fail(e instanceof Error ? e.message : String(e)));
  }

  private async start() {
    this.stops.push(await onLsp(this.id, (text) => this.receive(text), (reason) => this.fail(reason || "The language server stopped.")));
    await lspStart(this.id, this.language, this.root);
    const uri = toUri(this.root), name = this.root.split("\\").pop() ?? this.root;
    const { capabilities } = await this.ask<{ capabilities: Record<string, unknown> }>("initialize", { processId: null, clientInfo: { name: "Vmux" }, rootUri: uri, rootPath: this.root, workspaceFolders: [{ uri, name }], capabilities: CAPABILITIES, initializationOptions: {} }, 60000);
    this.can = capabilities;
    this.tell("initialized", {});
    this.tell("workspace/didChangeConfiguration", { settings: {} });
    this.stops.push(onDiskChange((change) => {
      if (change.many || !this.can) return;
      const changes = change.paths.filter((path) => isInside(path, this.root)).map((path) => ({ uri: toUri(path), type: 2 }));
      if (changes.length) this.tell("workspace/didChangeWatchedFiles", { changes });
    }));
    this.state = "ready"; this.detail = ""; this.changed();
  }
  private fail(reason: string) {
    if (this.state === "stopped") return;
    this.state = "error"; this.detail = reason.trim().split("\n").slice(-6).join("\n") || "The language server stopped.";
    const error = new Error(this.detail);
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear(); this.found.clear(); this.changed();
  }
  dispose() {
    this.state = "stopped";
    for (const call of this.pending.values()) call.reject(new Error("The language server was stopped."));
    this.pending.clear();
    this.stops.forEach((stop) => stop());
    void lspStop(this.id).catch(() => {});
  }
  subscribe(fn: () => void) { this.watchers.add(fn); return () => { this.watchers.delete(fn); }; }
  private changed() { this.watchers.forEach((fn) => fn()); }

  private send(message: object) { lspSend(this.id, JSON.stringify({ jsonrpc: "2.0", ...message })).catch((e) => this.fail(String(e))); }
  private tell(method: string, params: unknown) { this.send({ method, params }); }
  private ask<T>(method: string, params: unknown, time = 20000): Promise<T> {
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) { this.tell("$/cancelRequest", { id }); reject(new Error(`${this.name} did not answer in time.`)); } }, time);
      this.pending.set(id, { resolve: (value: T) => { clearTimeout(timer); resolve(value); }, reject: (e: Error) => { clearTimeout(timer); reject(e); } } as never);
      this.send({ id, method, params });
    });
  }
  private receive(raw: string) {
    let message: { id?: number | string; method?: string; params?: never; result?: never; error?: { message: string; code: number } };
    try { message = JSON.parse(raw); } catch { return; }
    if (message.method && message.id !== undefined) { void this.serve(message.id, message.method, message.params ?? {} as never); return; }
    if (message.method) { this.hear(message.method, message.params ?? {} as never); return; }
    const call = this.pending.get(message.id as number);
    this.pending.delete(message.id as number);
    if (message.error) call?.reject(new Error(message.error.message)); else call?.resolve(message.result as never);
  }
  /** Questions from the server. */
  private async serve(id: number | string, method: string, params: { items?: unknown[]; edit?: WorkspaceEdit }) {
    let result: unknown = null;
    if (method === "workspace/configuration") result = (params.items ?? []).map(() => null);
    else if (method === "workspace/workspaceFolders") result = [{ uri: toUri(this.root), name: this.root.split("\\").pop() }];
    else if (method === "workspace/applyEdit") {
      try { await this.apply(await this.edits(params.edit)); result = { applied: true }; } catch (e) { result = { applied: false, failureReason: String(e) }; }
    } else if (!/^(client\/(un)?registerCapability|window\/|workspace\/.*refresh$)/.test(method)) { this.send({ id, error: { code: -32601, message: "Not supported" } }); return; }
    this.send({ id, result });
    if (method === "workspace/inlayHint/refresh") this.changed();
  }
  private hear(method: string, params: { uri?: string; diagnostics?: Diagnostic[]; token?: unknown; value?: { kind: string; title?: string; message?: string; percentage?: number } }) {
    if (method === "textDocument/publishDiagnostics") { const path = fromUri(params.uri!); this.spelled.set(key(path), path); this.found.set(key(path), params.diagnostics ?? []); this.changed(); }
    if (method === "$/progress" && params.value) {
      const { kind, title, message, percentage } = params.value;
      if (kind === "end") this.progress.delete(params.token);
      else this.progress.set(params.token, [title ?? this.progress.get(params.token)?.split(" ")[0], percentage !== undefined ? `${Math.round(percentage)}%` : message].filter(Boolean).join(" "));
      this.detail = [...this.progress.values()].at(-1) ?? "";
      this.changed();
    }
  }

  /** Tells the server about a file on screen; it reads every other file itself. */
  watch(path: string, text: string) {
    const doc = this.open.get(key(path));
    if (doc) doc.views++; else { this.open.set(key(path), { path, version: 0, text, views: 1 }); void this.ready.then(() => this.sync(path, text)).catch(() => {}); }
    return () => {
      const old = this.open.get(key(path));
      if (!old || --old.views > 0) return;
      this.open.delete(key(path));
      // Its problems stay: the server takes them back itself when it only checks open files.
      if (old.version && this.state === "ready") this.tell("textDocument/didClose", { textDocument: { uri: toUri(path) } });
    };
  }
  sync(path: string, text: string) {
    if (this.state !== "ready") return;
    let doc = this.open.get(key(path));
    if (!doc) this.open.set(key(path), doc = { path, version: 0, text, views: 0 });
    if (doc.version && doc.text === text) return;
    doc.text = text; doc.version++;
    const uri = toUri(path);
    if (doc.version === 1) this.tell("textDocument/didOpen", { textDocument: { uri, languageId: languageFor(path, text).lsp ?? this.language, version: 1, text } });
    else this.tell("textDocument/didChange", { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
  }
  saved(path: string, text: string) { if (this.state === "ready" && this.open.get(key(path))?.version) { this.sync(path, text); this.tell("textDocument/didSave", { textDocument: { uri: toUri(path) }, text }); } }

  private textOf = async (paths: string[]) => {
    const texts = new Map<string, string>();
    for (const doc of fileDocuments()) if (doc.state.saved !== null) texts.set(key(doc.path), doc.state.text);
    for (const doc of this.open.values()) if (doc.version) texts.set(key(doc.path), doc.text);
    const missing = paths.filter((path) => !texts.has(key(path)));
    if (missing.length) for (const file of (await readFiles(this.root, missing)).files) texts.set(key(file.path), file.text.replace(/\r\n/g, "\n"));
    return texts;
  };
  private async places(found: { uri: string; range: Range }[]): Promise<LanguageLocation[]> {
    const texts = await this.textOf([...new Set(found.map((f) => fromUri(f.uri)))]);
    return found.map(({ uri, range }) => {
      const path = fromUri(uri), text = texts.get(key(path)) ?? "";
      return { path, ...span(text, range), line: range.start.line + 1, column: range.start.character + 1, text: text.split("\n")[range.start.line] ?? "" };
    });
  }
  private async edits(edit?: WorkspaceEdit | null): Promise<LanguageEdit[]> {
    const all = new Map<string, TextEdit[]>();
    for (const [uri, list] of Object.entries(edit?.changes ?? {})) all.set(fromUri(uri), list);
    for (const change of edit?.documentChanges ?? []) {
      if (!("textDocument" in change)) throw new Error("This change creates, renames or deletes a file, which Vmux does not do yet.");
      const path = fromUri(change.textDocument.uri);
      all.set(path, [...(all.get(path) ?? []), ...change.edits]);
    }
    const texts = await this.textOf([...all.keys()]);
    return [...all].map(([path, list]) => {
      const text = texts.get(key(path));
      if (text === undefined) throw new Error(`Could not read ${path}.`);
      return { path, text, changes: list.map((e) => ({ ...span(text, e.range), newText: e.newText.replace(/\r\n/g, "\n") })) };
    });
  }

  async folderProblems() { await this.ready; return [...this.found.keys()].filter((at) => isInside(at, this.root)).flatMap((at) => this.problems(this.spelled.get(at) ?? at)); }
  problems(path: string): LanguageProblem[] {
    const text = this.open.get(key(path))?.text;
    // A file that is not open has a line and column, and no text to count from.
    return (this.found.get(key(path)) ?? []).map((d) => ({ path, ...(text === undefined ? { start: -1, length: 0 } : span(text, d.range)), line: d.range.start.line + 1, column: d.range.start.character + 1, text: "", code: d.code ?? "", source: d.source, message: d.message,
      unused: d.tags?.includes(1), severity: d.severity === 1 || !d.severity ? "error" : d.severity === 2 ? "warning" : "info" }));
  }
  has(method: LanguageAsk["method"]) {
    const name = { definitions: "definitionProvider", references: "referencesProvider", rename: "renameProvider", completions: "completionProvider", hover: "hoverProvider", actions: "codeActionProvider", signature: "signatureHelpProvider", symbols: "documentSymbolProvider", format: "documentFormattingProvider", hints: "inlayHintProvider", find: "workspaceSymbolProvider" }[method as string];
    return !name || !!this.can[name];
  }

  async request<T>(request: LanguageAsk): Promise<T> {
    await this.ready;
    // About the whole folder, so there is no file to send along. Null leaves the search to the text of the files.
    if (request.method === "find") return (this.has("find") ? await this.find(request.name ?? "") : null) as T;
    const { method, path, position } = request, text = request.text ?? this.open.get(key(path))?.text ?? "";
    // Other files with unsaved edits, so answers match what is on screen.
    for (const doc of fileDocuments()) if (doc.dirty && isInside(doc.path, this.root) && languageFor(doc.path).server === this.language && key(doc.path) !== key(path)) this.sync(doc.path, doc.state.text);
    // A picked completion asks about the text from before it was inserted.
    if (method !== "resolve") this.sync(path, text);
    if (!this.has(method)) return (method === "hover" || method === "signature" ? null : method === "completions" ? { incomplete: false, options: [] } : []) as T;
    const textDocument = { uri: toUri(path) }, at = { textDocument, position: positionAt(text, position) };
    const answer = await this.answer(request, text, textDocument, at);
    return answer as T;
  }
  private async find(query: string): Promise<LanguageFound[]> {
    const found = await this.ask<{ name: string; kind: number; containerName?: string; location: { uri: string; range?: Range } }[] | null>("workspace/symbol", { query }) ?? [];
    return found.map((s) => ({ name: s.name, kind: SYMBOL[s.kind] ?? "", container: s.containerName || undefined, path: fromUri(s.location.uri), start: -1, length: 0, line: (s.location.range?.start.line ?? 0) + 1, column: (s.location.range?.start.character ?? 0) + 1, text: "" }))
      .filter((s) => isInside(s.path, this.root)).slice(0, 200);
  }
  private async answer(request: LanguageAsk, text: string, textDocument: { uri: string }, at: { textDocument: { uri: string }; position: Position }): Promise<unknown> {
    switch (request.method) {
      case "problems": return this.problems(request.path);
      case "definitions": {
        const found = await this.ask<unknown>("textDocument/definition", at);
        return this.places((Array.isArray(found) ? found : found ? [found] : []).map((d) => ("targetUri" in d ? { uri: d.targetUri, range: d.targetSelectionRange } : d)));
      }
      case "references": return this.places(await this.ask<{ uri: string; range: Range }[] | null>("textDocument/references", { ...at, context: { includeDeclaration: true } }) ?? []);
      case "hover": {
        const info = await this.ask<{ contents: unknown; range?: Range } | null>("textDocument/hover", at);
        const said = words(info?.contents).trim();
        return said ? { ...(info?.range ? span(text, info.range) : { start: request.position, length: 0 }), code: "", text: said } : null;
      }
      case "completions": {
        const typed = text[request.position - 1] ?? "", triggers = (this.can.completionProvider as { triggerCharacters?: string[] })?.triggerCharacters ?? [];
        const got = await this.ask<Item[] | { items: Item[]; isIncomplete: boolean } | null>("textDocument/completion", { ...at, context: triggers.includes(typed) ? { triggerKind: 2, triggerCharacter: typed } : { triggerKind: 1 } });
        const items = Array.isArray(got) ? got : got?.items ?? [];
        const order = new Map([...new Set(items.map((i) => i.sortText ?? i.label))].sort().map((s, i) => [s, i]));
        return { incomplete: !Array.isArray(got) && !!got?.isIncomplete, options: items.slice(0, 1000).map((item): LanguageCompletion => {
          const edit = item.textEdit, range = edit && ("range" in edit ? edit.range : edit.insert), insert = edit?.newText ?? item.insertText ?? item.label;
          const at = range && span(text, range);
          return { label: item.filterText ?? item.label, displayLabel: item.label + (item.labelDetails?.detail ?? ""), type: KIND[item.kind ?? 0] || undefined, detail: item.labelDetails?.description ?? item.detail,
            boost: Math.max(-99, 50 - (order.get(item.sortText ?? item.label) ?? 0)), ...(item.insertTextFormat === 2 ? { snippet: snippetOf(insert) } : { apply: insert }), from: at?.start, to: at && at.start + at.length, data: item };
        }) };
      }
      case "resolve": {
        let item = request.data as Item;
        if ((this.can.completionProvider as { resolveProvider?: boolean })?.resolveProvider) item = await this.ask<Item>("completionItem/resolve", item);
        return { text: words(item.documentation), changes: (item.additionalTextEdits ?? []).map((e) => ({ ...span(text, e.range), newText: e.newText })) };
      }
      case "signature": {
        const help = await this.ask<{ signatures: { label: string; documentation?: unknown; parameters?: { label: string | [number, number]; documentation?: unknown }[]; activeParameter?: number }[]; activeSignature?: number; activeParameter?: number } | null>("textDocument/signatureHelp", at);
        const item = help?.signatures[help.activeSignature ?? 0];
        if (!help || !item) return null;
        const param = item.activeParameter ?? help.activeParameter ?? 0;
        const params = (item.parameters ?? []).map((p): [number, number] => { if (Array.isArray(p.label)) return p.label; const from = item.label.indexOf(p.label); return [from, from + p.label.length]; });
        return { label: item.label, params, param, more: help.signatures.length - 1, text: words(item.parameters?.[param]?.documentation) } satisfies LanguageSignature;
      }
      case "symbols": {
        interface Found { name: string; kind: number; range?: Range; selectionRange?: Range; location?: { range: Range }; children?: Found[] }
        const list: LanguageSymbol[] = [];
        const visit = (found: Found[], depth: number) => { for (const s of found) { const range = s.selectionRange ?? s.range ?? s.location!.range; list.push({ name: s.name, kind: SYMBOL[s.kind] ?? "", line: range.start.line + 1, start: offsetAt(text, range.start), depth }); visit(s.children ?? [], depth + 1); } };
        visit(await this.ask<Found[] | null>("textDocument/documentSymbol", { textDocument }) ?? [], 0);
        return list;
      }
      case "hints": {
        const range = { start: at.position, end: positionAt(text, request.end ?? text.length) };
        const found = await this.ask<{ position: Position; label: string | { value: string }[]; kind?: number; paddingLeft?: boolean; paddingRight?: boolean }[] | null>("textDocument/inlayHint", { textDocument, range }) ?? [];
        return found.map((h): LanguageHint => ({ at: offsetAt(text, h.position), text: typeof h.label === "string" ? h.label : h.label.map((part) => part.value).join(""), kind: h.kind === 2 ? "parameter" : "type", before: h.paddingLeft, after: h.paddingRight }));
      }
      case "format": return this.edits({ changes: { [textDocument.uri]: await this.ask<TextEdit[] | null>("textDocument/formatting", { textDocument, options: { tabSize: request.tabSize ?? 4, insertSpaces: !request.tabs, trimTrailingWhitespace: true, insertFinalNewline: true } }) ?? [] } });
      case "rename": return this.edits(await this.ask<WorkspaceEdit | null>("textDocument/rename", { ...at, newName: request.name }));
      case "organize":
      case "actions": {
        const diagnostics = (this.found.get(key(request.path)) ?? []).filter((d) => { const { start, length } = span(text, d.range); return request.position >= start && request.position <= start + length; });
        const organize = request.method === "organize";
        const range = organize ? { start: { line: 0, character: 0 }, end: positionAt(text, text.length) } : { start: at.position, end: positionAt(text, request.end ?? request.position) };
        const found = (await this.ask<CodeAction[] | null>("textDocument/codeAction", { textDocument, range, context: { diagnostics: organize ? [] : diagnostics, ...(organize ? { only: ["source.organizeImports"] } : {}) } }) ?? []).filter((a) => !a.disabled);
        const actions = found.map((action): LanguageAction => ({ description: action.title, run: async () => {
          const whole = !action.edit && typeof action.command !== "string" && (this.can.codeActionProvider as { resolveProvider?: boolean })?.resolveProvider ? await this.ask<CodeAction>("codeAction/resolve", action) : action;
          const edits = whole.edit ? await this.edits(whole.edit) : [];
          const command = typeof whole.command === "string" ? { command: whole.command, arguments: whole.arguments } : whole.command;
          // The server sends the edits of a command back as a question.
          if (command) await this.ask("workspace/executeCommand", command);
          return edits;
        } }));
        return organize ? await actions[0]?.run!() ?? [] : actions;
      }
    }
  }
}
