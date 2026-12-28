import * as ts from "typescript";

export interface LanguageLocation { path: string; start: number; length: number; line: number; column?: number; text: string }
export interface LanguageProblem extends LanguageLocation { code: number | string; source?: string; severity: "error" | "warning" | "info"; message: string; unused?: boolean }
export interface LanguageEdit { path: string; text: string; changes: { start: number; length: number; newText: string }[] }
export interface LanguageAction { description: string; edits?: LanguageEdit[]; run?: () => Promise<LanguageEdit[]> }
export interface LanguageSymbol { name: string; kind: string; line: number; start: number; depth: number }
/** A symbol somewhere in the folder. */
export interface LanguageFound extends LanguageLocation { name: string; kind: string; container?: string }
/** A name or type shown in the text at `at`, with a space before or after it. */
export interface LanguageHint { at: number; text: string; kind: "type" | "parameter"; before?: boolean; after?: boolean }
export interface LanguageSignature { label: string; params: [number, number][]; param: number; more: number; text: string }
export interface LanguageCompletion { label: string; displayLabel?: string; type?: string; detail?: string; info?: string; boost?: number; apply?: string; snippet?: string; from?: number; to?: number;
  /** Asked again when it is picked, for edits such as an added import. */ data?: unknown }
export interface LanguageRequest {
  method: "problems" | "definitions" | "references" | "rename" | "completions" | "resolve" | "hover" | "actions" | "signature" | "symbols" | "format" | "organize" | "hints" | "find" | "files";
  path: string; position: number; /** End of a range that starts at `position`. */ end?: number; name?: string; data?: unknown; tabSize?: number; tabs?: boolean; documents: Record<string, string>;
}
export interface LanguageSource { path: string; real: string; text: string }
export const languagePath = (path: string) => {
  const normalized = path.replaceAll("\\", "/").replace(/\/$/, "");
  return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
};

const SOURCE = /\.[cm]?[jt]sx?$/i;
/** Messages that only say a package's types are not on disk. */
const NOT_INSTALLED = new Set([2307, 2792, 2875, 7016, 7026, 2580, 2582, 2584, 2591, 2593, 2686, 2503, 7031, 7006]);
const HINTS: ts.UserPreferences = { includeInlayParameterNameHints: "literals", includeInlayParameterNameHintsWhenArgumentMatchesName: false, includeInlayVariableTypeHints: true, includeInlayVariableTypeHintsWhenTypeMatchesName: false,
  includeInlayFunctionLikeReturnTypeHints: true, includeInlayFunctionParameterTypeHints: true, includeInlayPropertyDeclarationTypeHints: true, includeInlayEnumMemberValueHints: true, interactiveInlayHints: false };
type Entries = { files: string[]; directories: string[] };
/** TypeScript's own reading of "include" and "exclude". It is not in its public types. */
const matchFiles = (ts as unknown as { matchFiles?: (path: string, extensions: readonly string[] | undefined, excludes: readonly string[] | undefined, includes: readonly string[] | undefined, sensitive: boolean, at: string, depth: number | undefined, entries: (path: string) => Entries, real: (path: string) => string) => string[] }).matchFiles;
const COMPLETIONS = { includeCompletionsForModuleExports: true, includeCompletionsWithInsertText: true, importModuleSpecifierPreference: "shortest" as const };

/** The same TypeScript service used by editors, hosted in a worker over workspace snapshots.
 *  Files it looks for and does not have are listed by `wanted()`; the page reads them from disk and hands them to `add()`. */
export function languageProject(root: string, files: Record<string, string>, libraries: Record<string, string> = {}, workspace = root) {
  const spelled = new Map<string, string>();
  const spell = (path: string) => { const name = languagePath(path); if (!spelled.has(name)) spelled.set(name, path.replaceAll("\\", "/")); return name; };
  root = languagePath(root); workspace = languagePath(workspace);
  const texts = new Map(Object.entries({ ...libraries, ...files }).map(([path, text]) => [spell(path), text]));
  const own = new Set(Object.keys(files).map(languagePath));
  const reals = new Map<string, string>(), folders = new Set<string>(), listed = new Map<string, string[]>();
  const asked = new Set<string>(), askedDirs = new Set<string>();
  let want = new Set<string>(), wantDirs = new Set<string>();
  const above = (path: string) => { for (let dir = path; (dir = dir.slice(0, dir.lastIndexOf("/"))).length > 2 && !folders.has(dir);) folders.add(dir); };
  for (const path of texts.keys()) above(path);
  let version = 0;
  const versions = new Map<string, number>();
  const set = (path: string, text: string) => {
    if (texts.get(path) === text) return;
    texts.set(path, text); versions.set(path, ++version); above(path);
  };
  const inWorkspace = (path: string) => path.startsWith(`${workspace}/`);
  const exists = (path: string) => {
    const name = languagePath(path);
    if (texts.has(name)) return true;
    if (inWorkspace(name) && !asked.has(name)) want.add(name);
    return false;
  };
  const list = (path: string) => {
    const name = languagePath(path);
    if (!listed.has(name) && !askedDirs.has(name) && (inWorkspace(name) || name === workspace)) wantDirs.add(name);
    return listed.get(name) ?? [];
  };
  const read = (path: string) => (exists(path) ? texts.get(languagePath(path)) : undefined);
  const sensitive = !/^[a-z]:/i.test(root);
  /** Files of the project that its config covers, or all of them without a config. */
  let covered: Set<string> | null = null;
  const readDirectory: ts.ParseConfigHost["readDirectory"] = (dir, extensions, excludes, includes, depth) => {
    if (!matchFiles) return [];
    const tree = new Map<string, { files: Set<string>; directories: Set<string> }>();
    const at = (path: string) => { let entry = tree.get(path); if (!entry) tree.set(path, entry = { files: new Set(), directories: new Set() }); return entry; };
    for (const path of own) {
      let cut = path.lastIndexOf("/");
      at(path.slice(0, cut)).files.add(path.slice(cut + 1));
      for (let folder = path.slice(0, cut); (cut = folder.lastIndexOf("/")) > 0; folder = folder.slice(0, cut)) at(folder.slice(0, cut)).directories.add(folder.slice(cut + 1));
    }
    return matchFiles(dir, extensions, excludes, includes, sensitive, root, depth, (path) => { const entry = tree.get(languagePath(path)); return { files: [...entry?.files ?? []], directories: [...entry?.directories ?? []] }; }, (path) => path);
  };
  const configHost: ts.ParseConfigHost = { useCaseSensitiveFileNames: sensitive, readDirectory, fileExists: exists, readFile: read };
  const plain: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, allowJs: true, noEmit: true, strict: true, allowNonTsExtensions: true, resolveJsonModule: true };
  const config = (): ts.CompilerOptions => {
    covered = null;
    let name = [`${root}/tsconfig.json`, `${root}/jsconfig.json`].find((path) => texts.has(path));
    if (!name) return plain;
    let parsed = ts.parseConfigFileTextToJson(name, texts.get(name)!).config ?? {};
    // A tsconfig.json that only points at others, like Vite's: the first one is the app itself.
    if (parsed.references?.length && !parsed.include && !parsed.files?.length) {
      const at = languagePath(`${root}/${String(parsed.references[0].path).replace(/^\.\//, "")}`), next = [at, `${at}/tsconfig.json`].find((path) => /\.json$/.test(path) && exists(path));
      if (next) { name = next; parsed = ts.parseConfigFileTextToJson(name, texts.get(name)!).config ?? {}; }
    }
    const { options, fileNames } = ts.parseJsonConfigFileContent(parsed, configHost, name.slice(0, name.lastIndexOf("/")), undefined, name);
    // A plain list of entry files says nothing about the files they import.
    if (matchFiles && fileNames.length && !parsed.files?.length) covered = new Set(fileNames.map(languagePath));
    return { ...(options.module === undefined && options.moduleResolution === undefined ? { module: plain.module, moduleResolution: plain.moduleResolution } : {}),
      ...(options.target === undefined ? { target: plain.target } : {}), ...options, allowJs: true, noEmit: true, allowNonTsExtensions: true, composite: false, incremental: false, tsBuildInfoFile: undefined };
  };
  let options = config();
  const registry = ts.createDocumentRegistry(sensitive, root);
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => options, getScriptFileNames: () => [...own].filter((path) => SOURCE.test(path) && texts.has(path)),
    getScriptVersion: (path) => String(versions.get(languagePath(path)) ?? 0), getProjectVersion: () => String(version),
    getScriptSnapshot: (path) => { const text = texts.get(languagePath(path)); return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text); },
    getCurrentDirectory: () => root, getDefaultLibFileName: (o) => `/typescript/lib/${ts.getDefaultLibFileName(o)}`,
    fileExists: exists, readFile: read, realpath: (path) => reals.get(languagePath(path)) ?? path,
    directoryExists: (path) => {
      const name = languagePath(path), at = name.lastIndexOf("/");
      return folders.has(name) || name === root || list(name.slice(0, at)).includes(name.slice(at + 1));
    },
    getDirectories: list, useCaseSensitiveFileNames: () => sensitive,
  };
  let service = ts.createLanguageService(host, registry);
  const restart = () => { service.dispose(); version++; options = config(); service = ts.createLanguageService(host, registry); };
  const spelling = (path: string) => spelled.get(languagePath(path)) ?? path;
  const location = (path: string, span: ts.TextSpan): LanguageLocation => {
    const text = texts.get(languagePath(path)) ?? "";
    const before = text.slice(0, span.start), start = before.lastIndexOf("\n") + 1;
    return { path: spelling(path), start: span.start, length: span.length, line: before.split("\n").length, column: span.start - start + 1, text: text.slice(start).split("\n", 1)[0] };
  };
  const edits = (changes: readonly ts.FileTextChanges[]): LanguageEdit[] => changes.map((change) => {
    const text = texts.get(languagePath(change.fileName));
    if (text === undefined || change.isNewFile) throw new Error("This action creates a file, which Vmux does not do yet.");
    return { path: spelling(change.fileName), text, changes: change.textChanges.map((c) => ({ ...c.span, newText: c.newText })) };
  });
  const words = (parts?: ts.SymbolDisplayPart[]) => ts.displayPartsToString(parts);
  // Definitions in the language itself live in the app, not on disk.
  const onDisk = (found: LanguageLocation[]) => {
    const real = found.filter((place) => !place.path.startsWith("/typescript/lib/"));
    if (found.length && !real.length) throw new Error("This is part of the language itself, so there is no file to open.");
    return real;
  };
  return {
    /** Places the last checks looked at and this project does not know. */
    wanted() {
      try { service.getProgram(); } catch { /* Asked again after the files arrive. */ }
      const next = { paths: [...want].map(spelling), dirs: [...wantDirs].map(spelling) };
      for (const path of want) asked.add(path);
      for (const dir of wantDirs) askedDirs.add(dir);
      want = new Set(); wantDirs = new Set();
      return next;
    },
    add(found: LanguageSource[], dirs: [string, string[]][] = []) {
      for (const { path, real, text } of found) {
        const name = languagePath(path), target = languagePath(real);
        spelled.set(name, real.replaceAll("\\", "/")); spelled.set(target, real.replaceAll("\\", "/"));
        set(target, text.replace(/\r\n/g, "\n"));
        if (target !== name) { set(name, text.replace(/\r\n/g, "\n")); reals.set(name, target); }
      }
      for (const [dir, names] of dirs) listed.set(languagePath(dir), sensitive ? names : names.map((name) => name.toLowerCase()));
      restart();
    },
    /** Files of the project itself that were written or deleted on disk. */
    changed(found: LanguageSource[], gone: string[]) {
      for (const path of gone.map(languagePath)) { texts.delete(path); own.delete(path); asked.delete(path); }
      for (const { path } of found) if (SOURCE.test(path) && !/[\\/]node_modules[\\/]/.test(path) && languagePath(path).startsWith(`${root}/`)) own.add(languagePath(path));
      this.add(found);
    },
    /** Whether the project has a node_modules folder with something in it. */
    installed: () => [...listed].some(([dir, names]) => dir.endsWith("/node_modules") && names.length > 0),
    request(request: LanguageRequest): unknown {
      for (const [path, text] of Object.entries(request.documents)) { own.add(spell(path)); set(languagePath(path), text); }
      const path = languagePath(request.path), position = request.position;
      const problems = (): LanguageProblem[] => {
        const missing = !this.installed();
        return [...service.getSyntacticDiagnostics(path), ...service.getSemanticDiagnostics(path), ...service.getSuggestionDiagnostics(path).filter((d) => d.reportsUnnecessary)]
          .filter((d) => !missing || !NOT_INSTALLED.has(d.code)).map((d) => ({
            ...location(path, { start: d.start ?? 0, length: d.length ?? 0 }), code: d.code, source: "TypeScript", unused: !!d.reportsUnnecessary,
            severity: d.reportsUnnecessary && d.category !== ts.DiagnosticCategory.Error ? "info" : d.category === ts.DiagnosticCategory.Warning ? "warning" : "error",
            message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
          }));
      };
      switch (request.method) {
        case "problems": return problems();
        case "definitions": return onDisk((service.getDefinitionAtPosition(path, position) ?? []).map((d) => location(d.fileName, d.textSpan)));
        case "references": return (service.findReferences(path, position) ?? []).flatMap((r) => r.references.map((r) => location(r.fileName, r.textSpan))).filter((place) => !place.path.startsWith("/typescript/"));
        case "hover": {
          const info = service.getQuickInfoAtPosition(path, position);
          return info ? { ...info.textSpan, code: words(info.displayParts), text: [words(info.documentation), ...(info.tags ?? []).map((tag) => `@${tag.name} ${words(tag.text)}`)].filter(Boolean).join("\n") } : null;
        }
        case "completions": {
          const typed = /[\w$]*$/.exec((texts.get(path) ?? "").slice(Math.max(0, position - 80), position))![0].toLowerCase();
          const all = service.getCompletionsAtPosition(path, position, typed.length > 1 ? COMPLETIONS : { includeCompletionsWithInsertText: true })?.entries ?? [];
          const fits = (name: string) => { let at = -1; for (const ch of typed) if ((at = name.indexOf(ch, at + 1)) < 0) return false; return true; };
          const found = all.filter((c) => fits(c.name.toLowerCase()));
          return { incomplete: found.length > 400 || typed.length < 2, options: found.slice(0, 400).map((c): LanguageCompletion => ({
            label: c.name, apply: c.insertText ?? c.name, detail: c.source && c.hasAction ? c.source.replace(/^.*\/node_modules\//, "").split("/").slice(-2).join("/") : undefined,
            type: /function|method/.test(c.kind) ? "function" : /interface|type|alias/.test(c.kind) ? "type" : /class/.test(c.kind) ? "class" : /keyword/.test(c.kind) ? "keyword" : /property|getter|setter/.test(c.kind) ? "property" : /module|script/.test(c.kind) ? "namespace" : /const|enum/.test(c.kind) ? "constant" : "variable",
            boost: c.hasAction ? -20 : c.kind === "keyword" ? -5 : 0, data: { name: c.name, source: c.source, data: c.data, action: !!c.hasAction },
          })) };
        }
        case "resolve": {
          const entry = request.data as { name: string; source?: string; data?: ts.CompletionEntryData };
          const details = service.getCompletionEntryDetails(path, position, entry.name, {}, entry.source, COMPLETIONS, entry.data);
          return { text: [words(details?.displayParts), words(details?.documentation)].filter(Boolean).join("\n\n"),
            changes: (details?.codeActions ?? []).flatMap((action) => action.changes).filter((change) => languagePath(change.fileName) === path).flatMap((change) => change.textChanges.map((c) => ({ ...c.span, newText: c.newText }))) };
        }
        case "signature": {
          const help = service.getSignatureHelpItems(path, position, {}), item = help?.items[help.selectedItemIndex];
          if (!help || !item) return null;
          let label = words(item.prefixDisplayParts);
          const params = item.parameters.map((p, i): [number, number] => { if (i) label += words(item.separatorDisplayParts); const from = label.length; label += words(p.displayParts); return [from, label.length]; });
          return { label: label + words(item.suffixDisplayParts), params, param: help.argumentIndex, more: help.items.length - 1, text: words(item.parameters[help.argumentIndex]?.documentation) } satisfies LanguageSignature;
        }
        case "symbols": {
          const list: LanguageSymbol[] = [], text = texts.get(path) ?? "";
          const visit = (node: ts.NavigationTree, depth: number) => {
            const at = node.nameSpan ?? node.spans[0];
            const named = !/^(<|"|')/.test(node.text) && node.kind !== "alias" && !(depth > 1 && /^(const|let|var)$/.test(node.kind));
            if (depth >= 0 && named) list.push({ name: node.text, kind: node.kind, start: at.start, line: text.slice(0, at.start).split("\n").length, depth });
            for (const child of node.childItems ?? []) visit(child, named || depth < 0 ? depth + 1 : depth);
          };
          visit(service.getNavigationTree(path), -1);
          return list.sort((a, b) => a.start - b.start);
        }
        case "hints": return service.provideInlayHints(path, { start: position, length: Math.max(0, Math.min(request.end ?? position, texts.get(path)?.length ?? 0) - position) }, HINTS).map((h): LanguageHint =>
          ({ at: h.position, text: h.text, kind: h.kind === ts.InlayHintKind.Parameter ? "parameter" : "type", before: h.whitespaceBefore, after: h.whitespaceAfter }));
        case "find": return service.getNavigateToItems(request.name ?? "", 200, undefined, true).filter((s) => own.has(languagePath(s.fileName)) && s.kind !== "alias").map((s): LanguageFound => {
          // The span is the whole definition; the cursor goes to the name in it.
          const within = (texts.get(languagePath(s.fileName)) ?? "").slice(s.textSpan.start, s.textSpan.start + s.textSpan.length).indexOf(s.name);
          return { ...location(s.fileName, { start: s.textSpan.start + Math.max(0, within), length: within < 0 ? 0 : s.name.length }), name: s.name, kind: s.kind, container: s.containerName || undefined };
        });
        case "files": return [...own].filter((file) => SOURCE.test(file) && texts.has(file) && (!covered || covered.has(file))).map(spelling);
        case "format": {
          const changes = service.getFormattingEditsForDocument(path, { ...ts.getDefaultFormatCodeSettings("\n"), indentSize: request.tabSize, tabSize: request.tabSize, convertTabsToSpaces: !request.tabs });
          return edits([{ fileName: path, textChanges: changes }]);
        }
        case "organize": return edits(service.organizeImports({ type: "file", fileName: path }, ts.getDefaultFormatCodeSettings("\n"), {}));
        case "rename": {
          const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, request.name ?? "");
          if (scanner.scan() !== ts.SyntaxKind.Identifier || scanner.scan() !== ts.SyntaxKind.EndOfFileToken) throw new Error("Enter a valid JavaScript identifier.");
          const info = service.getRenameInfo(path, position);
          if (!info.canRename) throw new Error(info.localizedErrorMessage);
          const groups = new Map<string, ts.TextChange[]>();
          for (const found of service.findRenameLocations(path, position, false, false, true) ?? []) {
            const changes = groups.get(found.fileName) ?? [];
            changes.push({ span: found.textSpan, newText: `${found.prefixText ?? ""}${request.name}${found.suffixText ?? ""}` });
            groups.set(found.fileName, changes);
          }
          return edits([...groups].map(([fileName, textChanges]) => ({ fileName, textChanges })));
        }
        case "actions": return problems().filter((d) => position >= d.start && position <= d.start + d.length).flatMap((d) =>
          service.getCodeFixesAtPosition(path, d.start, d.start + d.length, [d.code as number], ts.getDefaultFormatCodeSettings("\n"), {}).filter((fix) => !fix.commands?.length && fix.changes.every((change) => !change.isNewFile)).map((fix) => ({ description: fix.description, edits: edits(fix.changes) })));
      }
    },
    dispose: () => service.dispose(),
  };
}
