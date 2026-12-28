// Outlines and definitions found by reading the text, for languages without a running language server.
import { searchFiles } from "../api";
import { fullPath } from "./file-state";
import type { LanguageFound, LanguageLocation, LanguageSymbol } from "./file-language-project";

const WORDS = "function|class|interface|enum|struct|trait|impl|type|record|union|object|protocol|extension|module|mod|namespace|package|def|fn|func|fun|sub|proc|macro_rules!|const|static|let|var|val";
const BEFORE = "(?:(?:export|default|declare|public|private|protected|internal|pub(?:\\([^)]*\\))?|static|abstract|sealed|final|async|unsafe|override|virtual|partial|open|data|inline|local|extern|readonly)\\s+)*";
const DEFINITION = new RegExp(`^(\\s*)${BEFORE}(${WORDS})\\*?\\s+(?:\\([^)]*\\)\\s*)?([\\p{L}_$][\\p{L}\\p{N}_$.:<>]*)`, "u");
// A method has no word like "function" before its name: `open(id) {`, `public void open(int id) {`. Calls that take a
// function and statements such as `if (x) {` look alike and are left out.
const NOT_A_METHOD = "(?!(?:if|for|foreach|while|switch|catch|with|function|return|new|await|throw|case|do|else|using|lock|synchronized|when|match)\\b)";
const METHOD = new RegExp(`^(\\s+)${BEFORE}(?:${NOT_A_METHOD}[\\w<>\\[\\],.?]+\\s+)?${NOT_A_METHOD}([\\p{L}_$#][\\p{L}\\p{N}_$]*)\\s*(?:<[^>(]*>)?\\((?![^)]*(?:function|["'\`]))(?!.*->)[^;]*\\)[^;=]*\\{\\s*$`, "u");

export function textSymbols(text: string, language: string): LanguageSymbol[] {
  const found: LanguageSymbol[] = [];
  let start = 0, line = 0, fence = false;
  for (const row of text.split("\n")) {
    line++;
    if (language === "markdown") {
      if (/^\s*(```|~~~)/.test(row)) fence = !fence;
      const heading = fence ? null : /^(#{1,6})\s+(.+?)\s*#*$/.exec(row);
      if (heading) found.push({ name: heading[2], kind: "heading", line, start, depth: heading[1].length - 1 });
    } else if (/^(yaml|toml|ini|properties)$/.test(language)) {
      const key = /^(?:\[+([^\]]+)\]+|([\w.-]+):(?:\s|$))/.exec(row);
      if (key) found.push({ name: key[1] ?? key[2], kind: "section", line, start, depth: 0 });
    } else {
      const hit = DEFINITION.exec(row), method = hit ? null : METHOD.exec(row);
      // Indented variables are details of a function, not places to go to.
      if (hit && !(hit[1] && /^(const|let|var|val|static)$/.test(hit[2]))) found.push({ name: hit[3].replace(/[:.<]+$/, ""), kind: hit[2], line, start: start + row.indexOf(hit[3], hit[1].length), depth: hit[1] ? 1 : 0 });
      if (method) found.push({ name: method[2], kind: "method", line, start: start + row.indexOf(method[2], method[1].length), depth: 1 });
    }
    start += row.length + 1;
  }
  return found;
}

/** Names in the folder that contain some text, in any language. */
export async function textFind(root: string, query: string): Promise<LanguageFound[]> {
  if (!/^[\p{L}\p{N}_$.]+$/u.test(query)) return [];
  const name = `[\\w$]*${query.replace(/[.$]/g, "\\$&")}[\\w$]*`;
  const { files } = await searchFiles(root, { text: `(\\b(${WORDS})\\*?\\s+(\\([^)]*\\)\\s*)?${name})|(^\\s+[^=;"'(]*${name}\\s*(<[^>(]*>)?\\([^;]*\\)[^;=]*\\{\\s*$)`, case: false, word: false, regex: true, include: "", exclude: "", replace: null }, "symbols");
  return files.flatMap((file) => file.matches.flatMap((m) => {
    const row = m.before + m.text + m.after, symbol = textSymbols(row, "")[0];
    return symbol?.name.toLowerCase().includes(query.toLowerCase()) ? [{ name: symbol.name, kind: symbol.kind, path: fullPath(file.path, root), start: -1, length: 0, line: m.line, column: symbol.start + 1, text: row }] : [];
  }));
}

/** Lines in the folder that define a word, in any language. */
export async function textDefinitions(root: string, word: string): Promise<LanguageLocation[]> {
  const name = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const { files } = await searchFiles(root, { text: `(\\b(${WORDS})\\*?\\s+(\\([^)]*\\)\\s*)?${name}\\b)|(^\\s*${name}\\s*(=|:=|\\(\\)\\s*\\{))`, case: true, word: false, regex: true, include: "", exclude: "", replace: null }, "definition");
  return files.flatMap((file) => file.matches.map((m) => ({ path: fullPath(file.path, root), start: -1, length: 0, line: m.line, column: m.column + Math.max(0, m.text.lastIndexOf(word)), text: m.before + m.text + m.after })));
}
