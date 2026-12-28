import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import ts from "typescript";

async function load(name) {
  let source = await readFile(new URL(name, import.meta.url), "utf8");
  source = source.replace('from "typescript"', `from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve("typescript")).href)}`);
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
}
const { languageProject } = await load("./file-language-project.ts");
const { commitFiles, patchHunks } = await load("./file-git.ts");
const libDir = new URL("../../node_modules/typescript/lib/", import.meta.url);
const libs = Object.fromEntries(await Promise.all((await readdir(libDir)).filter((name) => /^lib.*\.d\.ts$/.test(name)).map(async (name) => [`/typescript/lib/${name}`, await readFile(new URL(name, libDir), "utf8")])));
const files = {
  "C:/repo/a.ts": "export function total(price: number) { return price + 1; }\n",
  "C:/repo/b.ts": 'import { total } from "./a";\nconst amount: number = "wrong";\nconst value = total(2);\nconst word = "hello";\nword.\n',
};
const project = languageProject("C:/repo", files, libs);
const text = files["C:/repo/b.ts"], position = text.indexOf("total(2)");
const request = (method, extra = {}) => project.request({ method, path: "C:/repo/b.ts", position, documents: {}, ...extra });
assert.equal(request("definitions")[0].path.toLowerCase(), "c:/repo/a.ts");
assert.equal(request("references").length, 3);
assert.ok(request("problems").some((problem) => problem.code === 2322));
assert.match(request("hover").code, /total\(price: number\): number/);
assert.ok(request("completions", { position: text.length - 1 }).options.some((completion) => completion.label === "toUpperCase"));
const edits = request("rename", { name: "sum", path: "C:/repo/a.ts", position: files["C:/repo/a.ts"].indexOf("total") });
assert.equal(edits.length, 2);
assert.equal(edits.reduce((sum, edit) => sum + edit.changes.length, 0), 3);
assert.throws(() => request("rename", { name: "break" }), /valid JavaScript identifier/);
assert.ok(request("problems", { documents: { "C:/repo/b.ts": text.replace('"wrong"', "2") } }).every((problem) => problem.code !== 2322));
// Hints in the text, symbols of the folder, and the files a check of the whole folder reads.
const hinted = "export function area(width: number) { return width * 2; }\nconst size = area(3);\n";
const hints = request("hints", { path: "C:/repo/c.ts", position: 0, end: hinted.length, documents: { "C:/repo/c.ts": hinted } });
assert.deepEqual(hints.map((h) => [h.at, h.kind, h.text]), [[hinted.indexOf(") {") + 1, "type", ": number"], [hinted.indexOf(" = area"), "type", ": number"], [hinted.indexOf("3)"), "parameter", "width:"]]);
assert.equal(request("hints", { path: "C:/repo/c.ts", position: hinted.indexOf("const"), end: hinted.length }).length, 2);
const names = request("find", { name: "tot", path: "" });
assert.deepEqual(names.map((s) => [s.name, s.kind, s.line, s.column]), [["total", "function", 1, 17]]);
assert.equal(request("files", { path: "" }).length, 3);
assert.throws(() => request("problems", { path: "C:/repo/deleted.ts" }), "a file deleted during a folder check fails alone");
project.dispose();
{
  const some = languageProject("C:/part", { "C:/part/tsconfig.json": '{"include":["src"],"exclude":["src/old"]}', "C:/part/src/deep/a.ts": "", "C:/part/src/old/b.ts": "", "C:/part/dist/c.js": "" }, libs);
  assert.deepEqual(some.request({ method: "files", path: "", position: 0, documents: {} }), ["C:/part/src/deep/a.ts"]);
  some.dispose();
}
const js = languageProject("/repo", { "/repo/a.js": "const price = 2;\nprice();\n", "/repo/jsconfig.json": '{"compilerOptions":{"checkJs":true}}' }, libs);
assert.ok(js.request({ method: "problems", path: "/repo/a.js", position: 0, documents: {} }).some((problem) => problem.code === 2349));
js.dispose();
// Types of dependencies come from disk on demand: the project lists what it looked for, and a tsconfig that only points at another is followed.
{
  const disk = {
    "C:/work/app/node_modules/React-Like/package.json": '{"name":"react-like","types":"./types/index.d.ts"}',
    "C:/work/app/node_modules/React-Like/types/index.d.ts": 'export * from "./more"; export declare function make(count: number): string;',
    "C:/work/app/node_modules/React-Like/types/more.d.ts": "export declare const label: string;",
    "C:/work/app/node_modules/@types/globals/index.d.ts": "declare const VERSION: string;",
    "C:/work/app/node_modules/@types/globals/package.json": '{"name":"@types/globals","types":"index.d.ts"}',
    "C:/work/app/tsconfig.app.json": '{"extends":"./tsconfig.base.json","compilerOptions":{"noUnusedLocals":false}}',
    "C:/work/app/tsconfig.base.json": '{"compilerOptions":{"strict":true,"types":["globals"]}}',
  };
  const main = 'import { make, label } from "React-Like";\nexport const a: number = make(2);\nexport const b: string = label + VERSION;\nmake(\nla\n';
  const app = languageProject("C:/work/app", { "C:/work/app/Main.ts": main, "C:/work/app/tsconfig.json": '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}' }, libs, "C:/work");
  const at = (dir) => [...new Set(Object.keys(disk).filter((path) => path.toLowerCase().startsWith(dir.toLowerCase() + "/")).map((path) => path.slice(dir.length + 1)).filter((rest) => rest.includes("/")).map((rest) => rest.split("/")[0]))];
  const ask = (method, position = 0, extra = {}) => app.request({ method, path: "C:/work/app/Main.ts", position, documents: {}, ...extra });
  assert.ok(ask("problems").every((p) => p.code !== 2307), "a missing node_modules is not reported on every import");
  let rounds = 0;
  for (; rounds < 30; rounds++) {
    const { paths, dirs } = app.wanted();
    if (!paths.length && !dirs.length) break;
    assert.ok([...paths, ...dirs].every((path) => path.toLowerCase().startsWith("c:/work")), "nothing outside the workspace is read");
    const real = (path) => Object.keys(disk).find((name) => name.toLowerCase() === path.toLowerCase());
    app.add(paths.filter(real).map((path) => ({ path, real: real(path), text: disk[real(path)] })), dirs.filter((dir) => at(dir).length).map((dir) => [dir, at(dir)]));
  }
  assert.ok(rounds > 1 && rounds < 30, `types settle in ${rounds} rounds`);
  const found = ask("problems").filter((p) => p.severity === "error" && p.line < 4);
  assert.deepEqual(found.map((p) => [p.line, p.code]), [[2, 2322]], JSON.stringify(found));
  assert.equal(ask("definitions", main.indexOf("make(2)"))[0].path, "C:/work/app/node_modules/React-Like/types/index.d.ts");
  assert.ok(ask("completions", main.lastIndexOf("la") + 2).options.some((c) => c.label === "label"));
  assert.match(ask("signature", main.lastIndexOf("make(") + 5).label, /make\(count: number\): string/);
  assert.deepEqual(ask("symbols").map((s) => s.name), ["a", "b"]);
  app.dispose();
}
assert.deepEqual(commitFiles("R100\0old\tname.ts\0new\nname.ts\0A\0café.ts\0"), [
  { code: "R100", beforePath: "old\tname.ts", path: "new\nname.ts" }, { code: "A", beforePath: "café.ts", path: "café.ts" },
]);
assert.deepEqual(patchHunks("@@ -1 +1 @@\n-old\n+new\n@@ -9,0 +10,2 @@ fn\n+a\n+b\n"), [
  { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }, { oldStart: 9, oldCount: 0, newStart: 10, newCount: 2 },
]);
console.log("PASS TS/JS diagnostics, completion, hover, definitions, references, cross-file rename, unsaved snapshots, Git filenames/hunks");
