import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("./tasks.ts", import.meta.url), "utf8").replace(/^import .*from "\.\.\/api";\r?\n/m, "");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { resolveCompoundTasks } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const task = (label, command = "", dependsOn, dependsOrder = "sequence") => ({ label, command, dependsOn, dependsOrder, source: "tasks.json" });
const run = (tasks) => {
  const resolved = resolveCompoundTasks(tasks).at(-1);
  assert.equal(resolved.problem, undefined);
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", resolved.command], { encoding: "utf8", timeout: 30000 });
  assert.ifError(result.error);
  return result;
};

test("missing, cyclic and ambiguous dependencies disable compound tasks", () => {
  assert.match(resolveCompoundTasks([task("all", "", ["missing"])])[0].problem, /Missing dependency/);
  assert.match(resolveCompoundTasks([task("a", "", ["b"]), task("b", "", ["a"])])[0].problem, /Dependency cycle/);
  assert.match(resolveCompoundTasks([task("a", "echo a"), task("a", "echo b"), task("all", "", ["a"])]).at(-1).problem, /Ambiguous/);
});
test("sequence runs dependencies before its own command", () => {
  const result = run([task("a", "Write-Output 'first'"), task("b", "Write-Output 'second'"), task("all", "Write-Output 'last'", ["a", "b"])]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /first\s+second\s+last/);
});
test("failed native dependency stops sequence before later commands", () => {
  const result = run([task("bad", `& '${process.execPath.replaceAll("'", "''")}' -e 'process.exit(3)'`), task("all", "Write-Output 'must not run'", ["bad"])]);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /must not run/);
  assert.match(result.stderr, /Task failed: bad/);
});
test("parallel waits for dependencies and prevents own command on failure", () => {
  const result = run([task("a", "Write-Output 'parallel a'"), task("b", "Write-Output 'parallel b'"), task("all", "Write-Output 'last'", ["a", "b"], "parallel")]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /parallel a/); assert.match(result.stdout, /parallel b/);
  assert.ok(result.stdout.indexOf("last") > result.stdout.indexOf("parallel b"));
  const failed = run([task("bad", "throw 'broken dependency'"), task("b", "Write-Output 'fine'"), task("all", "Write-Output 'must not run'", ["bad", "b"], "parallel")]);
  assert.notEqual(failed.status, 0);
  assert.doesNotMatch(failed.stdout, /must not run/);
});
