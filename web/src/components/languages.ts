// Languages of the editor: which file is which, how it is coloured, and which language server knows it.
// Every grammar loads when the first file of its kind opens.
import { keep } from "../storage";
import { LanguageDescription, LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { styleTags, tags } from "@lezer/highlight";

export interface CodeLanguage {
  id: string;
  name: string;
  /** File endings, without the dot. */
  ext?: string[];
  /** Whole file names, lower case. */
  names?: string[];
  load?: () => Promise<Extension>;
  /** Language server in src-tauri/src/lsp.rs, and the name that server uses for the language. */
  server?: string;
  lsp?: string;
  /** Formatted by Prettier with this parser. */
  prettier?: string;
}

const old = <K extends string>(load: () => Promise<Record<K, StreamParser<unknown>>>, name: K) => async () => StreamLanguage.define((await load())[name]);
const clike = () => import("@codemirror/legacy-modes/mode/clike") as unknown as Promise<Record<string, StreamParser<unknown>>>;
const js = (options: { typescript?: boolean; jsx?: boolean }) => async (): Promise<LanguageSupport> => (await import("@codemirror/lang-javascript")).javascript(options);

export const LANGUAGES: CodeLanguage[] = [
  { id: "typescript", name: "TypeScript", ext: ["ts", "mts", "cts"], load: js({ typescript: true }), server: "typescript", lsp: "typescript", prettier: "typescript" },
  { id: "tsx", name: "TypeScript React", ext: ["tsx"], load: js({ typescript: true, jsx: true }), server: "typescript", lsp: "typescriptreact", prettier: "typescript" },
  { id: "javascript", name: "JavaScript", ext: ["js", "mjs", "cjs"], load: js({ jsx: true }), server: "typescript", lsp: "javascript", prettier: "babel" },
  { id: "jsx", name: "JavaScript React", ext: ["jsx"], load: js({ jsx: true }), server: "typescript", lsp: "javascriptreact", prettier: "babel" },
  { id: "json", name: "JSON", ext: ["json", "jsonc", "json5", "webmanifest", "map", "code-workspace"], names: [".babelrc", ".eslintrc", ".prettierrc", ".swcrc"],
    load: async () => (await import("@codemirror/lang-json")).json(), server: "json", lsp: "json", prettier: "json" },
  { id: "markdown", name: "Markdown", ext: ["md", "markdown", "mdx", "mdc"], prettier: "markdown", load: async () => {
    const { markdown, markdownLanguage } = await import("@codemirror/lang-markdown");
    return markdown({
      base: markdownLanguage, completeHTMLTags: false, codeLanguages: (info) => fenceLanguage(info),
      extensions: { remove: ["IndentedCode"], props: [styleTags({ "OrderedList/... BulletList/...": tags.content, ListMark: tags.list, HeaderMark: tags.heading })] },
    });
  } },
  { id: "html", name: "HTML", ext: ["html", "htm", "xhtml"], load: async () => (await import("@codemirror/lang-html")).html(), server: "html", lsp: "html", prettier: "html" },
  { id: "css", name: "CSS", ext: ["css", "pcss", "postcss"], load: async () => (await import("@codemirror/lang-css")).css(), server: "css", lsp: "css", prettier: "css" },
  { id: "scss", name: "SCSS", ext: ["scss"], load: async () => (await import("@codemirror/lang-sass")).sass(), server: "css", lsp: "scss", prettier: "scss" },
  { id: "sass", name: "Sass", ext: ["sass"], load: async () => (await import("@codemirror/lang-sass")).sass({ indented: true }) },
  { id: "less", name: "Less", ext: ["less"], load: async () => (await import("@codemirror/lang-less")).less(), server: "css", lsp: "less", prettier: "less" },
  { id: "vue", name: "Vue", ext: ["vue"], load: async () => (await import("@codemirror/lang-vue")).vue(), server: "vue", lsp: "vue", prettier: "vue" },
  { id: "svelte", name: "Svelte", ext: ["svelte"], load: async () => (await import("@codemirror/lang-html")).html(), server: "svelte", lsp: "svelte" },
  { id: "astro", name: "Astro", ext: ["astro"], load: async () => (await import("@codemirror/lang-html")).html() },
  { id: "rust", name: "Rust", ext: ["rs"], load: async () => (await import("@codemirror/lang-rust")).rust(), server: "rust", lsp: "rust" },
  { id: "python", name: "Python", ext: ["py", "pyw", "pyi"], load: async () => (await import("@codemirror/lang-python")).python(), server: "python", lsp: "python" },
  { id: "go", name: "Go", ext: ["go"], load: async () => (await import("@codemirror/lang-go")).go(), server: "go", lsp: "go" },
  { id: "java", name: "Java", ext: ["java"], load: async () => (await import("@codemirror/lang-java")).java(), server: "java", lsp: "java" },
  { id: "c", name: "C", ext: ["c"], load: async () => (await import("@codemirror/lang-cpp")).cpp(), server: "cpp", lsp: "c" },
  { id: "cpp", name: "C++", ext: ["cpp", "cc", "cxx", "h", "hpp", "hh", "hxx", "ino"], load: async () => (await import("@codemirror/lang-cpp")).cpp(), server: "cpp", lsp: "cpp" },
  { id: "csharp", name: "C#", ext: ["cs", "csx"], load: old(clike, "csharp"), server: "csharp", lsp: "csharp" },
  { id: "kotlin", name: "Kotlin", ext: ["kt", "kts"], load: old(clike, "kotlin") },
  { id: "scala", name: "Scala", ext: ["scala", "sc"], load: old(clike, "scala") },
  { id: "dart", name: "Dart", ext: ["dart"], load: old(clike, "dart"), server: "dart", lsp: "dart" },
  { id: "objc", name: "Objective-C", ext: ["m", "mm"], load: old(clike, "objectiveC") },
  { id: "glsl", name: "GLSL", ext: ["glsl", "vert", "frag", "wgsl", "hlsl"], load: old(clike, "shader") },
  { id: "swift", name: "Swift", ext: ["swift"], load: old(() => import("@codemirror/legacy-modes/mode/swift"), "swift") },
  { id: "php", name: "PHP", ext: ["php", "phtml"], load: async () => (await import("@codemirror/lang-php")).php(), server: "php", lsp: "php" },
  { id: "ruby", name: "Ruby", ext: ["rb", "rake", "gemspec"], names: ["gemfile", "rakefile"], load: old(() => import("@codemirror/legacy-modes/mode/ruby"), "ruby"), server: "ruby", lsp: "ruby" },
  { id: "lua", name: "Lua", ext: ["lua"], load: old(() => import("@codemirror/legacy-modes/mode/lua"), "lua"), server: "lua", lsp: "lua" },
  { id: "zig", name: "Zig", ext: ["zig", "zon"], load: async () => (await import("@codemirror/lang-rust")).rust(), server: "zig", lsp: "zig" },
  { id: "r", name: "R", ext: ["r"], load: old(() => import("@codemirror/legacy-modes/mode/r"), "r") },
  { id: "julia", name: "Julia", ext: ["jl"], load: old(() => import("@codemirror/legacy-modes/mode/julia"), "julia") },
  { id: "elixir", name: "Elixir", ext: ["ex", "exs"], load: old(() => import("@codemirror/legacy-modes/mode/ruby"), "ruby") },
  { id: "erlang", name: "Erlang", ext: ["erl", "hrl"], load: old(() => import("@codemirror/legacy-modes/mode/erlang"), "erlang") },
  { id: "haskell", name: "Haskell", ext: ["hs"], load: old(() => import("@codemirror/legacy-modes/mode/haskell"), "haskell") },
  { id: "clojure", name: "Clojure", ext: ["clj", "cljs", "cljc", "edn"], load: old(() => import("@codemirror/legacy-modes/mode/clojure"), "clojure") },
  { id: "ocaml", name: "OCaml", ext: ["ml", "mli"], load: old(() => import("@codemirror/legacy-modes/mode/mllike"), "oCaml") },
  { id: "fsharp", name: "F#", ext: ["fs", "fsx", "fsi"], load: old(() => import("@codemirror/legacy-modes/mode/mllike"), "fSharp") },
  { id: "perl", name: "Perl", ext: ["pl", "pm"], load: old(() => import("@codemirror/legacy-modes/mode/perl"), "perl") },
  { id: "groovy", name: "Groovy", ext: ["groovy", "gradle"], names: ["jenkinsfile"], load: old(() => import("@codemirror/legacy-modes/mode/groovy"), "groovy") },
  { id: "vb", name: "Visual Basic", ext: ["vb", "vbs", "bas"], load: old(() => import("@codemirror/legacy-modes/mode/vb"), "vb") },
  { id: "shell", name: "Shell", ext: ["sh", "bash", "zsh", "fish"], names: [".bashrc", ".zshrc", ".profile", ".bash_profile", ".envrc"],
    load: old(() => import("@codemirror/legacy-modes/mode/shell"), "shell"), server: "shell", lsp: "shellscript" },
  { id: "powershell", name: "PowerShell", ext: ["ps1", "psm1", "psd1"], load: old(() => import("@codemirror/legacy-modes/mode/powershell"), "powerShell") },
  { id: "bat", name: "Batch", ext: ["bat", "cmd"] },
  { id: "sql", name: "SQL", ext: ["sql"], load: async () => (await import("@codemirror/lang-sql")).sql() },
  { id: "yaml", name: "YAML", ext: ["yml", "yaml"], names: [".clang-format", ".clangd"], load: async () => (await import("@codemirror/lang-yaml")).yaml(), server: "yaml", lsp: "yaml", prettier: "yaml" },
  { id: "toml", name: "TOML", ext: ["toml"], names: ["cargo.lock", "poetry.lock", "uv.lock"], load: old(() => import("@codemirror/legacy-modes/mode/toml"), "toml"), server: "toml", lsp: "toml" },
  { id: "xml", name: "XML", ext: ["xml", "svg", "xaml", "xsd", "xsl", "xslt", "plist", "csproj", "props", "targets", "resx", "vcxproj", "wxs"], load: async () => (await import("@codemirror/lang-xml")).xml() },
  { id: "ini", name: "Settings", ext: ["ini", "properties", "cfg", "conf", "env"], names: [".gitconfig", ".editorconfig", ".npmrc", ".env"],
    load: old(() => import("@codemirror/legacy-modes/mode/properties"), "properties") },
  { id: "ignore", name: "Ignore list", names: [".gitignore", ".dockerignore", ".npmignore", ".prettierignore", ".eslintignore", ".gitattributes"],
    load: old(() => import("@codemirror/legacy-modes/mode/properties"), "properties") },
  { id: "dockerfile", name: "Dockerfile", ext: ["dockerfile"], names: ["dockerfile", "containerfile"], load: old(() => import("@codemirror/legacy-modes/mode/dockerfile"), "dockerFile") },
  { id: "cmake", name: "CMake", ext: ["cmake"], names: ["cmakelists.txt"], load: old(() => import("@codemirror/legacy-modes/mode/cmake"), "cmake") },
  { id: "make", name: "Makefile", ext: ["mk"], names: ["makefile", "gnumakefile"], load: old(() => import("@codemirror/legacy-modes/mode/shell"), "shell") },
  { id: "nginx", name: "Nginx", names: ["nginx.conf"], load: old(() => import("@codemirror/legacy-modes/mode/nginx"), "nginx") },
  { id: "proto", name: "Protocol Buffers", ext: ["proto"], load: old(() => import("@codemirror/legacy-modes/mode/protobuf"), "protobuf") },
  { id: "graphql", name: "GraphQL", ext: ["graphql", "gql"], prettier: "graphql" },
  { id: "diff", name: "Diff", ext: ["diff", "patch"], load: old(() => import("@codemirror/legacy-modes/mode/diff"), "diff") },
  { id: "latex", name: "LaTeX", ext: ["tex", "sty", "bib"], load: old(() => import("@codemirror/legacy-modes/mode/stex"), "stex") },
  { id: "verilog", name: "Verilog", ext: ["v", "sv"], load: old(() => import("@codemirror/legacy-modes/mode/verilog"), "verilog") },
  { id: "text", name: "Plain text", ext: ["txt", "log"] },
];

const byId = new Map(LANGUAGES.map((l) => [l.id, l]));
const plain = byId.get("text")!;
const CHOSEN = "wmux.languages";
const nameOf = (path: string) => path.split(/[\\/]/).pop()?.toLowerCase() ?? "";

/** Language of a file: the one the user picked for its ending, else by name, else by a "#!" first line. */
export function languageFor(path: string, text = ""): CodeLanguage {
  const name = nameOf(path), ext = name.includes(".") ? name.split(".").pop()! : "";
  const picked = byId.get(chosen()[ext || name] ?? "");
  if (picked) return picked;
  const named = LANGUAGES.find((l) => l.names?.includes(name)) ?? (/^\.env(\.|$)/.test(name) ? byId.get("ini") : /^dockerfile\./.test(name) ? byId.get("dockerfile") : undefined);
  const found = named ?? LANGUAGES.find((l) => l.ext?.includes(ext));
  if (found) return found;
  const script = /^#!.*\b(python|node|deno|bun|bash|sh|zsh|ruby|perl|php|lua)/.exec(text.slice(0, 200))?.[1];
  return byId.get({ python: "python", node: "javascript", deno: "typescript", bun: "typescript", bash: "shell", sh: "shell", zsh: "shell", ruby: "ruby", perl: "perl", php: "php", lua: "lua" }[script ?? ""] ?? "") ?? plain;
}

function chosen(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(CHOSEN) ?? "{}") ?? {}; } catch { return {}; }
}
/** Remembers a language for every file with the same ending; null goes back to the usual one. */
export function chooseLanguage(path: string, id: string | null) {
  const name = nameOf(path), key = name.includes(".") ? name.split(".").pop()! : name, all = chosen();
  if (id) all[key] = id; else delete all[key];
  keep(CHOSEN, JSON.stringify(all));
  window.dispatchEvent(new CustomEvent("wmux:language-changed"));
}
export const languageIsChosen = (path: string) => { const name = nameOf(path); return !!chosen()[name.includes(".") ? name.split(".").pop()! : name]; };

/** Colours for code blocks inside Markdown. */
function fenceLanguage(info: string) {
  const name = info.toLowerCase().split(/[\s,{]/)[0];
  const alias = ({ js: "javascript", ts: "typescript", sh: "shell", bash: "shell", ps: "powershell", ps1: "powershell", py: "python", yml: "yaml", rs: "rust", "c++": "cpp", cs: "csharp" } as Record<string, string>)[name] ?? name;
  const found = byId.get(alias) ?? LANGUAGES.find((l) => l.ext?.includes(alias));
  if (!found?.load || found.id === "markdown") return null;
  return fences.get(found.id) ?? fences.set(found.id, describe(found)).get(found.id)!;
}
const fences = new Map<string, LanguageDescription>();
const describe = (l: CodeLanguage) => LanguageDescription.of({ name: l.name, load: async () => {
  const support = await l.load!();
  return support instanceof StreamLanguage ? new LanguageSupport(support) : support as LanguageSupport;
} });
