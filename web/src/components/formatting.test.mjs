// Run from web/: node src/components/formatting.test.mjs
import assert from "node:assert/strict";
import { createServer } from "vite";
const server = await createServer({ configFile: "vite.config.ts", server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
try {
  globalThis.BroadcastChannel = undefined; // It would keep Node running.
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.window ??= { addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false }) };
  const disk = {};
  globalThis.window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
    if (command === "read_files") return { files: args.paths.filter((p) => p in disk).map((path) => ({ path, real: path, text: disk[path] })), dirs: [] };
    if (command === "format_text") return args.path.endsWith(".rs") ? "fn main() {}\r\n" : null;
    return null;
  }, transformCallback: () => 0 };
  const { editorGlob, editorRules, detectIndent, formatCode } = await server.ssrLoadModule("/src/components/formatting.ts");
  const { editedText } = await server.ssrLoadModule("/src/components/file-language-service.ts");
  const { snippetOf, toUri, fromUri, offsetAt, positionAt } = await server.ssrLoadModule("/src/components/language-server.ts");

  for (const [glob, path, fits] of [["*", "a/b.ts", true], ["*.ts", "a/b.ts", true], ["*.{ts,tsx}", "x.tsx", true], ["*.{ts,tsx}", "x.js", false], ["src/*.ts", "src/a.ts", true], ["src/*.ts", "src/x/a.ts", false],
    ["src/**.ts", "src/x/a.ts", true], ["[Mm]akefile", "a/makefile", true], ["file{1..3}.txt", "file2.txt", true], ["file{1..3}.txt", "file4.txt", false], ["/top.md", "top.md", true]]) assert.equal(editorGlob(glob).test(path), fits, `${glob} ${path}`);
  disk["C:/r/.editorconfig"] = "root = true\n[*]\nindent_style = space\nindent_size = 4\ninsert_final_newline = true\n[*.md]\ntrim_trailing_whitespace = false\n";
  disk["C:/r/web/.editorconfig"] = "[*.ts]\nindent_size = 2 ; two\nend_of_line = crlf\n";
  assert.deepEqual(await editorRules("C:\\r", "C:\\r\\web\\a.ts"), { tabs: false, size: 2, eol: "\r\n", trim: undefined, finalNewline: true, width: undefined });
  assert.equal((await editorRules("C:\\r", "C:\\r\\a.md")).trim, false);

  assert.deepEqual(detectIndent("a\n  b\n    c\n  d\n"), { tabs: false, size: 2 });
  assert.deepEqual(detectIndent("a {\n\tb\n\t\tc\n}\n"), { tabs: true });
  assert.deepEqual(detectIndent("def a():\n    b\n    if c:\n        d\n"), { tabs: false, size: 4 });
  assert.equal(detectIndent("a\nb\n"), null);

  const ask = (path, text, extra = {}) => formatCode({ workspace: "C:\\p", path: `C:\\p\\${path}`, text, backend: null, tabs: false, tabSize: 2, ...extra });
  assert.equal(await ask("a.json", '{"a":1,\n"b":[1,2]}'), '{ "a": 1, "b": [1, 2] }\n');
  assert.equal(await ask("a.css", "a{color:red}"), "a {\n  color: red;\n}\n");
  assert.equal(await ask("a.rs", "fn main(){}"), "fn main() {}\n");
  await assert.rejects(ask("a.txt", "x"), /No formatter for Plain text/);
  // JavaScript needs Prettier in the project, or the language service.
  const backend = { name: "TypeScript", state: "ready", request: async ({ text }) => [{ path: "", text, changes: [{ start: 1, length: 0, newText: " " }] }] };
  assert.equal(await ask("a.ts", "a=1", { backend }), "a =1");
  disk["C:/p/.prettierrc"] = "semi: false\nsingleQuote: true\n";
  assert.equal(await ask("a.ts", 'const a = "x";', { backend }), "const a = 'x'\n");
  delete disk["C:/p/.prettierrc"];
  disk["C:/p/prettier.config.js"] = "export default {}";
  await assert.rejects(ask("a.ts", "a", { backend }), /prettier\.config\.js/);

  assert.equal(editedText("abc", [{ start: 0, length: 1, newText: "x" }, { start: 2, length: 1, newText: "" }, { start: 2, length: 0, newText: "-" }]), "xb-");
  assert.throws(() => editedText("abc", [{ start: 0, length: 2, newText: "" }, { start: 1, length: 1, newText: "" }]), /Overlapping/);
  assert.equal(snippetOf("println!(\"$1\", ${2:value})$0"), "println!(\"${1}\", ${2:value})${}");
  assert.equal(snippetOf("${1|one,two|} \\$x"), "${1:one} $x");
  assert.equal(fromUri(toUri("C:\\a b\\c#.rs")), "C:\\a b\\c#.rs");
  assert.equal(fromUri("file:///c%3A/x/y.py"), "C:\\x\\y.py");
  assert.equal(offsetAt("ab\ncd\n", { line: 1, character: 1 }), 4);
  assert.deepEqual(positionAt("ab\ncd\n", 4), { line: 1, character: 1 });
  console.log("PASS editorconfig, indentation, formatters, edits, snippets, file addresses");
} finally { await server.close(); }
