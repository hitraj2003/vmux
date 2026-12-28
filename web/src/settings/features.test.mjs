// Run from web/: node src/settings/features.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import ts from "typescript";
const require = createRequire(import.meta.url);
const files = new Map();
globalThis.localStorage = { getItem: key => files.get(key) ?? null, setItem: (key, value) => files.set(key, value) };
async function moduleAt(path) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
  const output = outputText.replace('from "react"', `from "${pathToFileURL(require.resolve("react")).href}"`);
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}
const layout = await moduleAt("../layout.ts");
const surfaces = [layout.newSurface.start(), layout.newSurface.file("C:/test.ts"), { ...layout.newSurface.terminal(), session: "old", startup: "old command" }, layout.newSurface.browser(), layout.newSurface.diff("test.ts", true), layout.newSurface.task("task"), layout.newSurface.settings("agents"), layout.newSurface.worker("worker"), layout.newSurface.side("files")];
for (const surface of surfaces) {
  const pane = layout.newPane(surface);
  pane.surfaces.push(layout.newSurface.start());
  const workspace = { id: "test", folders: ["C:/"], root: pane, focused: pane.id };
  const closed = layout.closeSurface(workspace, pane.id, surface.id);
  assert.equal(closed.closed.length, 1);
  const reopened = layout.reopenSurface(JSON.parse(JSON.stringify(closed)));
  const restored = layout.findPane(reopened.root, pane.id).surfaces[0];
  if (surface.kind === "terminal") {
    assert.notEqual(restored.id, surface.id);
    assert.equal(restored.session, undefined);
    assert.equal(restored.startup, undefined);
  } else assert.deepEqual(restored, ["file", "diff", "browser"].includes(surface.kind) ? { ...surface, folder: "C:/" } : surface);
  assert.equal(reopened.closed.length, 0);
  assert.equal(reopened.focused, pane.id);
}
let ws = layout.newWorkspace("C:/test");
for (let i = 0; i < 35; i++) {
  const surface = layout.newSurface.file(`file${i}`);
  ws = { ...ws, root: layout.addSurface(ws.root, ws.focused, surface) };
  ws = layout.closeSurface(ws, ws.focused, surface.id);
}
assert.equal(ws.closed.length, 30);
assert.equal(layout.closeSurface(ws, ws.focused, "missing"), ws);
const pane = layout.newPane(layout.newSurface.file("only.ts"));
ws = { id: "gone", folders: ["C:/"], root: pane, focused: pane.id };
ws = layout.reopenSurface(layout.closeSurface(ws, pane.id, pane.active));
assert.ok(layout.findSurface(ws.root, s => s.kind === "file"));
console.log("PASS all surface types, tab index, serialized recovery, fresh terminal, missing pane, bounded stack");
const { rankCommands } = await moduleAt("./palette-ranking.ts");
const commands = [{ id: "theme", label: "Theme", group: "Appearance" }, { id: "themes", label: "Theme settings", group: "Settings" }, { id: "other", label: "Other", group: "Actions", aliases: ["color"] }];
assert.equal(rankCommands(commands, "thme", [])[0].id, "theme");
assert.equal(rankCommands(commands, "theme", ["themes"])[0].id, "theme");
assert.equal(rankCommands(commands, "color", [])[0].id, "other");
assert.equal(rankCommands(commands, "", ["other"])[0].id, "other");
assert.equal(rankCommands([...commands, { id: "advanced", label: "Theme settings advanced", group: "Settings" }], "Theme Settings", ["advanced"])[0].id, "themes");
assert.equal(rankCommands(Array.from({ length: 60 }, (_, i) => ({ id: String(i), label: "Command", group: "Actions" })), "", []).length, 60);
console.log("PASS fuzzy, multiword, aliases, exact priority, recent ranking, no result cap");
const bindings = await moduleAt("./keybindings.ts");
const event = { key: "y", code: "KeyY", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false };
assert.equal(bindings.setBinding("reopen", "Ctrl+Shift+Y"), "");
assert.equal(bindings.bindingCommand(event).id, "reopen");
assert.match(bindings.setBinding("close", "Ctrl+Shift+Y"), /Already used/);
assert.match(bindings.setBinding("close", "W"), /Ctrl or Alt/);
assert.equal(bindings.setBinding("close", "Ctrl+Shift+T"), "");
assert.match(bindings.setBinding("reopen"), /Reset conflicts/);
assert.equal(bindings.setBinding("close"), "");
assert.equal(bindings.setBinding("reopen"), "");
assert.deepEqual(bindings.bindingKeys("reopen"), ["Ctrl+Shift+T"]);
assert.deepEqual(JSON.parse(files.get("wmux.keybindings")), {});
assert.equal(bindings.setBinding("reopen", "Ctrl+Shift+Y"), "");
globalThis.localStorage.setItem = () => { throw new Error("quota"); };
assert.match(bindings.setBinding("reopen", "Ctrl+Shift+Z"), /Could not save/);
assert.deepEqual(bindings.bindingKeys("reopen"), ["Ctrl+Shift+Y"]);
console.log("PASS command execution, conflicts, reset, persistence, storage failure preserves binding");
