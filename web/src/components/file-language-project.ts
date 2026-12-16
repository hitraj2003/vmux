import * as ts from "typescript";

export interface LanguageLocation { path: string; start: number; length: number; line: number; text: string }
export interface LanguageProblem extends LanguageLocation { code: number; severity: "error" | "warning"; message: string }
export interface LanguageEdit { path: string; text: string; changes: { start: number; length: number; newText: string }[] }
export interface LanguageAction { description: string; edits: LanguageEdit[] }
export interface LanguageRequest { method: "problems" | "definitions" | "references" | "rename" | "completions" | "hover" | "actions"; path: string; position: number; name?: string; documents: Record<string, string> }
export const languagePath = (path: string) => {
  const normalized = path.replaceAll("\\", "/").replace(/\/$/, "");
  return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
};

/** The same TypeScript service used by editors, hosted in a worker over workspace snapshots. */
export function languageProject(root: string, files: Record<string, string>, libraries: Record<string, string> = {}) {
  root = languagePath(root);
  const texts = new Map(Object.entries({ ...libraries, ...files }).map(([path, text]) => [languagePath(path), text]));
  let version = 0;
  const versions = new Map<string, number>();
  const sourceNames = () => [...texts.keys()].filter((path) => path.startsWith(root + "/") && /\.[cm]?[jt]sx?$/i.test(path));
  const configText = texts.get(`${root}/tsconfig.json`) ?? texts.get(`${root}/jsconfig.json`);
  const config = configText ? ts.parseConfigFileTextToJson("tsconfig.json", configText) : null;
  if (config?.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  // shortcut: one workspace project; project references, config inheritance and dependency types use the external editor.
  if (config?.config.extends || config?.config.references) throw new Error("Project references/config inheritance require the external editor.");
  const converted = ts.convertCompilerOptionsFromJson(config?.config.compilerOptions ?? {}, root);
  if (converted.errors.length) throw new Error(converted.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("\n"));
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, allowJs: true, checkJs: true, strict: true, noEmit: true, ...converted.options };
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => options, getScriptFileNames: sourceNames,
    getScriptVersion: (path) => String(versions.get(languagePath(path)) ?? 0), getProjectVersion: () => String(version),
    getScriptSnapshot: (path) => { const text = texts.get(languagePath(path)); return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text); },
    getCurrentDirectory: () => root, getDefaultLibFileName: () => "/typescript/lib/lib.es2022.full.d.ts",
    fileExists: (path) => texts.has(languagePath(path)), readFile: (path) => texts.get(languagePath(path)),
    directoryExists: (path) => [...texts.keys()].some((name) => name.startsWith(languagePath(path) + "/")),
    getDirectories: () => [], useCaseSensitiveFileNames: () => !/^[a-z]:/i.test(root),
  };
  const service = ts.createLanguageService(host);
  const location = (path: string, span: ts.TextSpan): LanguageLocation => {
    const text = texts.get(languagePath(path)) ?? "";
    const before = text.slice(0, span.start);
    const line = before.split("\n").length;
    return { path, ...span, line, text: text.split("\n")[line - 1] ?? "" };
  };
  const edits = (changes: readonly ts.FileTextChanges[]): LanguageEdit[] => changes.map((change) => {
    const text = texts.get(languagePath(change.fileName));
    if (text === undefined || change.isNewFile) throw new Error("This action needs an external editor to create a file.");
    return { path: change.fileName, text, changes: change.textChanges.map((c) => ({ ...c.span, newText: c.newText })) };
  });
  return {
    request(request: LanguageRequest): unknown {
      for (const [path, text] of Object.entries(request.documents)) {
        const name = languagePath(path);
        if (texts.get(name) !== text) { texts.set(name, text); versions.set(name, ++version); }
      }
      const path = languagePath(request.path), position = request.position;
      const problems = (): LanguageProblem[] => [...service.getSyntacticDiagnostics(path), ...service.getSemanticDiagnostics(path)].map((d) => ({
        ...location(path, { start: d.start ?? 0, length: d.length ?? 0 }), code: d.code,
        severity: d.category === ts.DiagnosticCategory.Warning ? "warning" : "error", message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      }));
      switch (request.method) {
        case "problems": return problems();
        case "definitions": return (service.getDefinitionAtPosition(path, position) ?? []).map((d) => location(d.fileName, d.textSpan));
        case "references": return (service.findReferences(path, position) ?? []).flatMap((r) => r.references.map((r) => location(r.fileName, r.textSpan)));
        case "hover": {
          const info = service.getQuickInfoAtPosition(path, position);
          return info ? { ...info.textSpan, text: [ts.displayPartsToString(info.displayParts), ts.displayPartsToString(info.documentation)].filter(Boolean).join("\n") } : null;
        }
        case "completions": return (service.getCompletionsAtPosition(path, position, {})?.entries ?? []).filter((c) => !c.hasAction).map((c) => ({
          label: c.name, type: /function|method/.test(c.kind) ? "function" : /class|interface|type/.test(c.kind) ? "type" : /keyword/.test(c.kind) ? "keyword" : "variable",
          apply: c.insertText ?? c.name, detail: c.kind,
        }));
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
          service.getCodeFixesAtPosition(path, d.start, d.start + d.length, [d.code], {}, {}).filter((fix) => !fix.commands?.length && fix.changes.every((change) => !change.isNewFile)).map((fix) => ({ description: fix.description, edits: edits(fix.changes) })));
      }
    },
    dispose: () => service.dispose(),
  };
}
