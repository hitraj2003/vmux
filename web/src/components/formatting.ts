// Formatting and the rules of a project's .editorconfig.
// Prettier is part of Vmux; other languages use the formatter installed on this PC (src-tauri/src/format.rs) or the language server.
import { diffLines } from "diff";
import { formatText, readFiles } from "../api";
import { editedText, type LanguageBackend } from "./file-language-service";
import type { LanguageEdit } from "./file-language-project";
import { languageFor } from "./languages";

const slashes = (path: string) => path.replace(/\\/g, "/");
/** Folders from the file's own up to the workspace. */
function above(workspace: string, path: string) {
  const base = slashes(workspace).replace(/\/+$/, ""), list: string[] = [];
  for (let dir = slashes(path); (dir = dir.slice(0, dir.lastIndexOf("/"))).length >= base.length;) list.push(dir);
  return list;
}
const reads = async (workspace: string, paths: string[]) => new Map((await readFiles(workspace, paths)).files.map((file) => [file.path, file.text]));

export interface FileRules { tabs?: boolean; size?: number; eol?: "\n" | "\r\n"; trim?: boolean; finalNewline?: boolean; width?: number }

/** The glob of an .editorconfig section as a regular expression over the path below that file. */
export function editorGlob(glob: string) {
  let out = "", depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") { if (glob[i + 1] === "*") { out += ".*"; i++; } else out += "[^/]*"; }
    else if (c === "?") out += "[^/]";
    else if (c === "[") { const end = glob.indexOf("]", i); if (end < 0) { out += "\\["; continue; } out += `[${glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`; i = end; }
    else if (c === "{") {
      const range = /^\{(-?\d+)\.\.(-?\d+)\}/.exec(glob.slice(i));
      if (range) { const [from, to] = [Number(range[1]), Number(range[2])]; out += `(?:${Array.from({ length: Math.min(1000, Math.abs(to - from) + 1) }, (_, n) => Math.min(from, to) + n).join("|")})`; i += range[0].length - 1; }
      else if (!glob.slice(i).includes("}")) out += "\\{";
      else { out += "(?:"; depth++; }
    }
    else if (c === "}" && depth) { out += ")"; depth--; }
    else if (c === "," && depth) out += "|";
    else if (c === "\\" && i + 1 < glob.length) out += `\\${glob[++i]}`;
    else out += c.replace(/[.+^$()|[\]{}\\]/g, "\\$&");
  }
  const inside = glob.replace(/^\//, "").includes("/");
  return new RegExp(`^${inside ? "" : "(?:.*/)?"}${out.replace(/^\//, "")}$`, "i");
}

export async function editorRules(workspace: string, path: string): Promise<FileRules> {
  const dirs = above(workspace, path), texts = await reads(workspace, dirs.map((dir) => `${dir}/.editorconfig`)), found: Record<string, string> = {};
  for (const dir of dirs) {
    const text = texts.get(`${dir}/.editorconfig`);
    if (text === undefined) continue;
    const own: Record<string, string> = {};
    let applies = false, top = true, root = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim(), section = /^\[(.+)\]$/.exec(line), pair = /^([^=:#;]+)[=:](.*)$/.exec(line);
      if (section) { top = false; applies = editorGlob(section[1]).test(slashes(path).slice(dir.length + 1)); }
      else if (pair && !/^[#;]/.test(line)) {
        const [name, value] = [pair[1].trim().toLowerCase(), pair[2].replace(/\s[#;].*$/, "").trim().toLowerCase()];
        if (top) { if (name === "root") root = value === "true"; } else if (applies) own[name] = value;
      }
    }
    for (const [name, value] of Object.entries(own)) found[name] ??= value;
    if (root) break;
  }
  const number = (value?: string) => (Number(value) > 0 ? Number(value) : undefined), flag = (value?: string) => (value === "true" ? true : value === "false" ? false : undefined);
  return {
    tabs: found.indent_style === "tab" ? true : found.indent_style === "space" ? false : undefined,
    size: number(found.indent_size === "tab" ? found.tab_width : found.indent_size) ?? number(found.tab_width),
    eol: found.end_of_line === "lf" ? "\n" : found.end_of_line === "crlf" ? "\r\n" : undefined,
    trim: flag(found.trim_trailing_whitespace), finalNewline: flag(found.insert_final_newline), width: number(found.max_line_length),
  };
}

/** Indentation a file already uses, or null when it has none to go by. */
export function detectIndent(text: string): { tabs: boolean; size?: number } | null {
  let tabs = 0, spaces = 0, last = 0, lines = 0;
  const steps = new Map<number, number>();
  for (const line of text.slice(0, 200000).split("\n")) {
    if (!line.trim() || ++lines > 3000) continue;
    const lead = /^[\t ]*/.exec(line)![0];
    if (/^\s*\*/.test(line)) continue;
    if (lead.startsWith("\t")) { tabs++; continue; }
    if (lead) spaces++;
    const step = Math.abs(lead.length - last);
    if (step > 1 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1);
    last = lead.length;
  }
  if (tabs + spaces < 1) return null;
  if (tabs > spaces) return { tabs: true };
  const size = [...steps].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
  return size ? { tabs: false, size } : null;
}

const PRETTIER_FILES = [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml"];
const PRETTIER_SCRIPTS = [".prettierrc.js", ".prettierrc.mjs", ".prettierrc.cjs", ".prettierrc.ts", "prettier.config.js", "prettier.config.mjs", "prettier.config.cjs", "prettier.config.ts"];

/** The options written in the project, or null when it does not use Prettier. */
async function prettierOptions(workspace: string, path: string): Promise<Record<string, unknown> | null> {
  const dirs = above(workspace, path), texts = await reads(workspace, dirs.flatMap((dir) => [...PRETTIER_FILES, ...PRETTIER_SCRIPTS, "package.json"].map((name) => `${dir}/${name}`)));
  let used = false;
  const parse = (text: string): Record<string, unknown> => {
    // JSON with comments, else the few "name: value" lines a YAML one has.
    try { return JSON.parse(text.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1")); } catch { /* YAML */ }
    return Object.fromEntries([...text.matchAll(/^([A-Za-z]+):\s*["']?([^"'#\r\n]+?)["']?\s*(?:#.*)?$/gm)].map(([, name, value]) => [name, value === "true" ? true : value === "false" ? false : /^\d+$/.test(value) ? Number(value) : value]));
  };
  const apply = (options: Record<string, unknown>, dir: string) => {
    const { overrides, plugins: _plugins, $schema: _schema, ...rest } = options as { overrides?: { files: string | string[]; options?: object }[]; plugins?: unknown; $schema?: unknown };
    const below = slashes(path).slice(dir.length + 1);
    return Object.assign(rest, ...(Array.isArray(overrides) ? overrides : []).filter((o) => [o.files].flat().some((glob) => editorGlob(String(glob)).test(below))).map((o) => o.options ?? {})) as Record<string, unknown>;
  };
  for (const dir of dirs) {
    const own = PRETTIER_FILES.map((name) => texts.get(`${dir}/${name}`)).find((text) => text !== undefined);
    if (own !== undefined) return apply(parse(own), dir);
    const script = PRETTIER_SCRIPTS.find((name) => texts.has(`${dir}/${name}`));
    if (script) throw new Error(`This project sets up Prettier in ${script}, a script Vmux does not run. Move the options to .prettierrc.json, or format from a terminal.`);
    const pack = texts.get(`${dir}/package.json`);
    if (pack === undefined) continue;
    try {
      const json = JSON.parse(pack);
      if (json.prettier && typeof json.prettier === "object") return apply(json.prettier, dir);
      used ||= !!(json.devDependencies?.prettier ?? json.dependencies?.prettier);
    } catch { /* Not our file to fix. */ }
  }
  return used ? {} : null;
}

async function prettier(parser: string, text: string, options: object) {
  const [{ format }, ...plugins] = await Promise.all([import("prettier/standalone"),
    ...(/babel|json|vue|html|markdown/.test(parser) ? [import("prettier/plugins/babel"), import("prettier/plugins/estree")] : []),
    ...(/typescript|vue|html|markdown/.test(parser) ? [import("prettier/plugins/typescript"), import("prettier/plugins/estree")] : []),
    ...(/css|less|scss|vue|html|markdown/.test(parser) ? [import("prettier/plugins/postcss")] : []),
    ...(/vue|html/.test(parser) ? [import("prettier/plugins/html")] : []),
    ...(parser === "markdown" ? [import("prettier/plugins/markdown"), import("prettier/plugins/yaml")] : []),
    ...(parser === "yaml" ? [import("prettier/plugins/yaml")] : []),
    ...(parser === "graphql" ? [import("prettier/plugins/graphql")] : [])]);
  return format(text, { ...options, parser, plugins: plugins.map((p) => ("default" in p ? p.default : p)) as never[], endOfLine: "lf" });
}

/** Nothing on this PC formats such files. Saving goes on without a word. */
export class NoFormatter extends Error {}

/** The smallest edits from one text to the other by line, so cursors, folds and marks stay where they are. */
export function textChanges(before: string, after: string) {
  const parts = diffLines(before, after, { maxEditLength: 2000 });
  if (!parts) return { from: 0, to: before.length, insert: after };
  const changes: { from: number; to: number; insert: string }[] = [];
  let at = 0;
  for (const part of parts) {
    if (!part.added && !part.removed) { at += part.value.length; continue; }
    const last = changes.at(-1), joined = last && last.to === at ? last : null;
    if (!joined) changes.push({ from: at, to: at, insert: "" });
    const change = joined ?? changes.at(-1)!;
    if (part.removed) { at += part.value.length; change.to = at; } else change.insert += part.value;
  }
  // Within a changed stretch only the middle differs.
  return changes.map(({ from, to, insert }) => {
    const old = before.slice(from, to);
    let head = 0, tail = 0;
    while (head < old.length && head < insert.length && old[head] === insert[head]) head++;
    while (tail < old.length - head && tail < insert.length - head && old[old.length - 1 - tail] === insert[insert.length - 1 - tail]) tail++;
    return { from: from + head, to: to - tail, insert: insert.slice(head, insert.length - tail) };
  });
}

export interface FormatRequest { workspace: string; path: string; text: string; backend: LanguageBackend | null; tabs: boolean; tabSize: number }
/** The formatted text. Throws a message for the user when nothing can format the file. */
export async function formatCode({ workspace, path, text, backend, tabs, tabSize }: FormatRequest): Promise<string> {
  const language = languageFor(path, text);
  if (language.prettier) {
    const project = await prettierOptions(workspace, path);
    // Without Prettier in the project, TypeScript's own formatter fixes spacing and leaves the line breaks alone.
    if (project || language.server !== "typescript") {
      const rules = await editorRules(workspace, path);
      return prettier(language.prettier, text, { tabWidth: rules.size ?? (project ? 2 : tabSize), useTabs: rules.tabs ?? (project ? false : tabs), ...(project ? { ...(rules.width ? { printWidth: rules.width } : {}) } : { printWidth: rules.width ?? 120, proseWrap: "preserve" }), ...project });
    }
  } else {
    const done = await formatText(workspace, path, text);
    if (done !== null) return done.replace(/\r\n/g, "\n");
  }
  if (backend?.state === "ready") {
    const edits = await backend.request<LanguageEdit[]>({ method: "format", path, text, position: 0, tabs, tabSize });
    return edits.reduce((now, edit) => editedText(now, edit.changes), text);
  }
  if (backend?.state === "starting") throw new Error(`${backend.name} is still starting. Try again in a moment.`);
  throw new NoFormatter(`No formatter for ${language.name} is installed on this PC.`);
}
