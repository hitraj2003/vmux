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
assert.match(request("hover").text, /total\(price: number\): number/);
assert.ok(request("completions", { position: text.length - 1 }).some((completion) => completion.label === "toUpperCase"));
const edits = request("rename", { name: "sum", path: "C:/repo/a.ts", position: files["C:/repo/a.ts"].indexOf("total") });
assert.equal(edits.length, 2);
assert.equal(edits.reduce((sum, edit) => sum + edit.changes.length, 0), 3);
assert.throws(() => request("rename", { name: "break" }), /valid JavaScript identifier/);
assert.ok(request("problems", { documents: { "C:/repo/b.ts": text.replace('"wrong"', "2") } }).every((problem) => problem.code !== 2322));
project.dispose();
const js = languageProject("/repo", { "/repo/a.js": "const price = 2;\nprice();\n" }, libs);
assert.ok(js.request({ method: "problems", path: "/repo/a.js", position: 0, documents: {} }).some((problem) => problem.code === 2349));
js.dispose();
assert.deepEqual(commitFiles("R100\0old\tname.ts\0new\nname.ts\0A\0café.ts\0"), [
  { code: "R100", beforePath: "old\tname.ts", path: "new\nname.ts" }, { code: "A", beforePath: "café.ts", path: "café.ts" },
]);
assert.deepEqual(patchHunks("@@ -1 +1 @@\n-old\n+new\n@@ -9,0 +10,2 @@ fn\n+a\n+b\n"), [
  { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }, { oldStart: 9, oldCount: 0, newStart: 10, newCount: 2 },
]);
console.log("PASS TS/JS diagnostics, completion, hover, definitions, references, cross-file rename, unsaved snapshots, Git filenames/hunks");
