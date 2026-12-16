import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const { outputText } = ts.transpileModule(readFileSync(new URL("../../store.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { reducer, newTask, saveState, loadState } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("tool diagnostics merge across events and survive restart", () => {
  const task = newTask({ id: "test", title: "Test", folder: "C:\\workspace", model: "Sol 6.2", permission: "Ask", showAgents: false });
  let state = { tasks: { test: task }, order: ["test"] };
  const input = "command with long path ".repeat(50);
  const output = "Unicode λ\nActual failure with full details\n";
  state = reducer(state, { type: "events", events: [{ id: "test", kind: "tool", call: "one", tool: "Bash", state: "input-available", detail: "command…", input }] });
  state = reducer(state, { type: "events", events: [{ id: "test", kind: "tool", call: "one", tool: "Bash", state: "output-error", error: "Exit code -1", output, truncated: true, logPath: "C:\\logs\\one.txt" }] });
  const storage = new Map();
  globalThis.localStorage = { setItem: (key, value) => storage.set(key, value), getItem: (key) => storage.get(key) ?? null };
  saveState(state);
  const restored = loadState().tasks.test.messages[0].tool;
  assert.equal(restored.input, input);
  assert.equal(restored.output, output);
  assert.equal(restored.detail, "command…");
  assert.equal(restored.truncated, true);
  assert.equal(restored.logPath, "C:\\logs\\one.txt");
});
