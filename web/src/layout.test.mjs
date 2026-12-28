// Run: node src/layout.test.mjs. No browser or native filesystem commands needed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./layout.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
const layout = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const alpha = "C:\\Alpha", beta = "C:\\Beta";
const file = { id: "file", kind: "file", path: "note.md", keep: true };
const diff = { id: "diff", kind: "diff", path: "note.md", staged: true };
const terminal = { id: "terminal", kind: "terminal", session: "live-shell" };
const task = { id: "chat", kind: "task", taskId: "existing-chat" };
const browser = { id: "browser", kind: "browser", url: "https://example.com" };
const workspace = { id: "legacy", folder: alpha, saved: true, custom: "kept", focused: "pane",
  root: { type: "pane", id: "pane", active: "chat", surfaces: [file, diff, terminal, task, browser] } };
const originalLayouts = JSON.stringify({ active: "legacy", custom: 42, workspaces: [workspace] });
const originalSaved = JSON.stringify([workspace, { ...workspace, id: "another", name: "Separate workspace" }]);
let items, writes;
const reset = () => {
  items = new Map([["wmux.layouts", originalLayouts], ["wmux.savedWorkspaces", originalSaved]]);
  writes = [];
  globalThis.localStorage = { getItem: key => items.get(key) ?? null, setItem: (key, value) => { writes.push(key); items.set(key, value); } };
};

reset();
const migrated = layout.loadLayouts();
const migratedSaved = layout.loadSaved();
assert.equal(items.get("wmux.layouts.bak-v1"), originalLayouts);
assert.equal(items.get("wmux.savedWorkspaces.bak-v1"), originalSaved);
assert.ok(writes.indexOf("wmux.layouts.bak-v1") < writes.indexOf("wmux.layouts"));
assert.ok(writes.indexOf("wmux.savedWorkspaces.bak-v1") < writes.indexOf("wmux.savedWorkspaces"));
assert.equal(migrated.custom, 42);
assert.equal(migrated.active, "legacy");
assert.deepEqual(migrated.workspaces[0].folders, [alpha]);
assert.equal(migrated.workspaces[0].custom, "kept");
assert.equal(migrated.workspaces[0].name, "Alpha");
assert.equal("folder" in migrated.workspaces[0], false);
assert.deepEqual(layout.findPane(migrated.workspaces[0].root, "pane").surfaces, workspace.root.surfaces);
assert.equal(migratedSaved.length, 2);
assert.equal(migratedSaved[1].name, "Separate workspace");
assert.deepEqual(layout.loadLayouts(), migrated);
assert.deepEqual(layout.loadSaved(), migratedSaved);
assert.equal(items.get("wmux.layouts.bak-v1"), originalLayouts);
console.log("PASS lossless migration of both stores, independent IDs, backup ordering, repeated loads");

reset();
layout.loadSaved();
assert.equal(items.get("wmux.layouts.bak-v1"), originalLayouts);
assert.equal(items.get("wmux.savedWorkspaces.bak-v1"), originalSaved);
assert.equal(items.get("wmux.layouts"), originalLayouts);
console.log("PASS saved workspaces can migrate before layouts without changing their backup");

let multi = layout.addFolder(migrated.workspaces[0], beta);
assert.deepEqual(multi.folders, [alpha, beta]);
assert.equal(layout.addFolder(multi, "c:/beta/"), multi);
multi = { ...multi, lastFolder: beta };
assert.equal(layout.workspaceFolder(multi), beta);
assert.equal(layout.fileFolder(multi, "note.md"), alpha);
assert.equal(layout.fileFolder(multi, "c:/beta/note.md"), beta);
assert.equal(layout.fileFolder(multi, "C:\\Betamax\\note.md"), alpha);
assert.equal(layout.fileFolder({ folders: [alpha, alpha + "\\nested"] }, alpha + "\\nested\\note.md"), alpha + "\\nested");
assert.equal(layout.surfaceFolder(multi, file), alpha);
assert.equal(layout.surfaceFolder(multi, terminal), alpha);
const removed = layout.removeFolder(multi, "c:/alpha/");
assert.deepEqual(removed.folders, [beta]);
const surfaces = layout.findPane(removed.root, "pane").surfaces;
for (const id of ["file", "diff", "terminal", "browser"]) assert.equal(surfaces.find(s => s.id === id).folder, alpha);
assert.deepEqual(surfaces.find(s => s.id === "chat"), task);
assert.equal(surfaces.find(s => s.id === "terminal").session, "live-shell");
assert.equal(layout.removeFolder(removed, beta), removed);
assert.equal(layout.removeFolder(multi, "C:\\Missing"), multi);
assert.equal(layout.workspaceFolder(layout.removeFolder(multi, beta)), alpha);
assert.equal(layout.newWorkspace(beta).name, "Beta");
console.log("PASS folder add/remove, last-used default, nested roots, existing files/chats/shells retained");

reset();
items.set("wmux.layouts", "{invalid json");
assert.deepEqual(layout.loadLayouts(), { workspaces: [], active: null });
assert.equal(items.get("wmux.layouts.bak-v1"), "{invalid json");
reset();
const before = new Map(items);
globalThis.localStorage.setItem = () => { throw new Error("Quota exceeded"); };
assert.throws(layout.loadLayouts, /Quota exceeded/);
assert.deepEqual(items, before);
reset();
globalThis.localStorage.setItem = (key, value) => {
  if (!key.endsWith(".bak-v1")) throw new Error("Quota exceeded");
  items.set(key, value);
};
assert.equal(layout.loadLayouts().workspaces[0].id, "legacy");
assert.equal(layout.loadSaved().length, 2);
assert.equal(items.get("wmux.layouts"), originalLayouts);
assert.equal(items.get("wmux.savedWorkspaces"), originalSaved);
console.log("PASS unreadable storage preserved; failed writes retain original data and loaded workspaces");

{
  let w = layout.fixArea(layout.newWorkspace(alpha));
  const split = w.root;
  w = layout.fixArea({ ...w, root: layout.setSizes(w.root, split.id, [0.7, 0.3]) });
  const tab = layout.findPane(w.root, w.area.pane).surfaces[0];
  w = layout.fixArea(layout.closeSurface(w, w.area.pane, tab.id));
  assert.equal(w.area, null);
  w = layout.fixArea(layout.openArea(w, layout.newSurface.side("files"), false));
  assert.ok(Math.abs(w.root.sizes[1] - 0.3) < 1e-9, JSON.stringify(w.root.sizes));
  // A browser needs more room than a list; each keeps its own width.
  const area = () => w.root.sizes[1] / (w.root.sizes[0] + w.root.sizes[1]);
  w = layout.fixArea(layout.openArea(w, layout.newSurface.browser(), false));
  assert.ok(Math.abs(area() - 0.45) < 1e-9, String(area()));
  w = layout.fixArea({ ...w, root: layout.setSizes(w.root, w.root.id, [0.4, 0.6]) });
  w = layout.fixArea(layout.openArea(w, layout.newSurface.side("search"), false));
  assert.ok(Math.abs(area() - 0.3) < 1e-9, String(area()));
  w = layout.fixArea(layout.openArea(w, layout.newSurface.browser(), false));
  assert.ok(Math.abs(area() - 0.6) < 1e-9, String(area()));
  // A layout saved before widths were recorded keeps the one on screen.
  const { areaKind, areaShare, listShare, ...old } = w;
  w = layout.fixArea({ ...old, root: layout.setSizes(w.root, w.root.id, [0.6, 0.4]) });
  assert.ok(Math.abs(area() - 0.4) < 1e-9, String(area()));
  console.log("PASS work area closed for good opens again at the size the user set");
}
