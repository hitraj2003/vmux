import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./terminal-tools.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { terminalText, terminalMatches, terminalLinks } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function buffer(rows, cols = 80) {
  const lines = rows.map(([text, isWrapped = false]) => {
    const cells = [...text].flatMap((chars) => chars === "界"
      ? [{ getChars: () => chars, getWidth: () => 2 }, { getChars: () => "", getWidth: () => 0 }]
      : [{ getChars: () => chars, getWidth: () => 1 }]);
    return { isWrapped, translateToString: (trim) => trim ? text.trimEnd() : text,
      getCell: (x) => cells[x] ?? { getChars: () => "", getWidth: () => 1 } };
  });
  return { cols, buffer: { active: { length: lines.length, getLine: (y) => lines[y] } } };
}

const wrapped = terminalText(buffer([["abcdef"], ["ghiabc", true]], 6));
assert.equal(wrapped[0].text, "abcdefghiabc");
assert.equal(terminalMatches(wrapped, "abc").length, 2);
assert.deepEqual(terminalMatches(wrapped, "fgh")[0], { start: { x: 5, y: 0, width: 1 }, end: { x: 1, y: 1, width: 1 } });
assert.equal(terminalMatches(wrapped, "missing").length, 0);
assert.equal(terminalMatches(wrapped, "").length, 0);
assert.equal(terminalMatches(terminalText(buffer([["A.B a.b axb"]])), "a.b").length, 2);
assert.equal(terminalMatches(terminalText(buffer([["界😀x"]])), "x")[0].start.x, 3);
assert.equal(terminalMatches(terminalText(buffer([["one"], ["two"]])), "onetwo").length, 0);

const cwd = "C:\\work";
const links = terminalLinks(terminalText(buffer([
  ["http://localhost:5173/ src/tax.ts:42:7"],
  ['at C:\\my project\\src\\tax.ts:42:7'],
  ['"C:\\my project\\tax.ts":4:2'],
  ['"C:\\my project\\tax.ts:4:2"'],
])), cwd);
assert.equal(links.length, 5);
assert.equal(links[0].url, "http://localhost:5173/");
assert.equal(links[1].path, "C:\\work\\src\\tax.ts");
assert.equal(links[1].line, 42);
assert.equal(links[1].column, 7);
assert.equal(links[2].path, "C:\\my project\\src\\tax.ts");
assert.equal(links[3].column, 2);
assert.equal(links[4].line, 4);
const url = buffer([["https://local"], ["host.test/hi", true]], 13);
assert.equal(terminalLinks(terminalText(url, 1), cwd)[0].url, "https://localhost.test/hi");
assert.equal(terminalLinks(terminalText(buffer([["javascript:alert(1)"]])), cwd).length, 0);
console.log("Terminal search/link checks passed.");
