// Run from web/: node src/store.test.mjs
import assert from "node:assert/strict";
import { createServer } from "vite";
const server = await createServer({ configFile: "vite.config.ts", cacheDir: "node_modules/.vite-units", optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false }, appType: "custom", logLevel: "error" });
try {
  globalThis.BroadcastChannel = undefined;
  const kept = new Map();
  let room = Infinity;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => { if (value.length > room) throw new Error("QuotaExceededError"); kept.set(key, value); },
  } });
  globalThis.window ??= { addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false }) };
  const store = await server.ssrLoadModule("/src/store.ts");
  const { loadState, saveState } = store;
  const task = (id, updated) => ({ id, title: id, folder: "C:\\Repo", status: "idle", model: "Opus 5.6", permission: "Ask", created: 1, updated, messages: [
    { id: `${id}1`, role: "user", text: "hello" }, { id: `${id}2`, role: "assistant", text: "", tool: { call: "c", tool: "Bash", state: "output-available", output: "x".repeat(100_000) } }] });
  const state = { tasks: { old: task("old", 1), new: task("new", 2) }, order: ["new", "old"] };
  const outputs = () => { const { tasks } = JSON.parse(kept.get("wmux.tasks")); return ["old", "new"].map((id) => tasks[id].messages[1].tool.output.length); };

  assert.equal(saveState(state), true);
  assert.deepEqual(outputs(), [100_000, 100_000]);
  room = 150_000;
  assert.equal(saveState(state), true);
  assert.deepEqual(outputs(), [2000, 100_000], "the newest chat keeps its output");
  assert.equal(state.tasks.old.messages[1].tool.output.length, 100_000, "the open chats are not changed");
  room = 20_000;
  assert.equal(saveState(state), true);
  assert.deepEqual(outputs(), [2000, 2000]);
  const last = kept.get("wmux.tasks");
  room = 100;
  assert.equal(saveState(state), false, "says so when nothing fits");
  assert.equal(kept.get("wmux.tasks"), last, "the last saved chats stay");

  room = Infinity;
  assert.equal(loadState().tasks.old.messages[0].text, "hello");
  kept.set("wmux.tasks", "{broken");
  assert.deepEqual(loadState(), { tasks: {}, order: [] });
  assert.equal(kept.get("wmux.tasks.bad"), "{broken", "unreadable chats are kept");
  console.log("PASS chats that no longer fit, unreadable chats");

  // Going back: the chat, the files, or both, and Undo.
  const { reducer, laterReviews, newTask } = store;
  const review = (id, path) => ({ id, files: [{ path }], cut: false, decisions: {} });
  const talk = [["User", "one"], ["Claude", "1"], ["User", "two"], ["Claude", "2"]];
  const parent = { ...newTask({ id: "p", title: "p", folder: "C:/r", model: "Opus 5.6", permission: "", showAgents: false }), status: "done", agentIds: ["c"], conversation: talk, native: { provider: "Claude", id: "s", turns: 4 },
    messages: [{ id: 901, role: "user", text: "one", turns: 0, at: 1 }, { id: 902, role: "review", text: "", at: 2, review: review("r1", "a") }, { id: 903, role: "user", text: "two", turns: 2, at: 3 }, { id: 904, role: "review", text: "", at: 6, review: review("r2", "a") }] };
  const child = { ...newTask({ id: "c", title: "c", folder: "C:/r", model: "Opus 5.6", permission: "", showAgents: false, parentId: "p" }), messages: [{ id: 905, role: "review", text: "", at: 5, review: review("r3", "b") }] };
  const start = { tasks: { p: parent, c: child }, order: ["p"] };
  assert.deepEqual(laterReviews(start, parent, 903).map((x) => x.review.id), ["r3", "r2"], "agents of the chat count, in order");
  const marks = [{ task: "c", review: "r3", path: "b" }, { task: "p", review: "r2", path: "a", before: "accepted" }];
  const back = reducer(start, { type: "back", id: "p", message: 903, undo: "u1", marks });
  assert.deepEqual([back.tasks.p.messages.length, back.tasks.p.conversation.length, back.tasks.p.native], [2, 2, undefined]);
  assert.equal(back.tasks.c.messages[0].review.decisions.b, "rejected", "the card says the file was put back");
  const further = reducer(back, { type: "back", id: "p", message: 901, undo: "u2", marks: [] });
  assert.deepEqual([further.tasks.p.messages.length, further.tasks.p.back.undo, further.tasks.p.back.tail.map((m) => m.id)], [0, ["u1", "u2"], [901, 902, 903, 904]]);
  const undone = reducer(further, { type: "forward", id: "p" });
  assert.deepEqual([undone.tasks.p.messages.map((m) => m.id), undone.tasks.p.conversation, undone.tasks.p.native.id, undone.tasks.p.back], [[901, 902, 903, 904], talk, "s", undefined]);
  assert.deepEqual([undone.tasks.c.messages[0].review.decisions.b, undone.tasks.p.messages[3].review.decisions.a], ["pending", "accepted"]);
  const sent = reducer(back, { type: "user", id: "p", text: "two again" }).tasks.p, fork = sent.forks[sent.messages[2].fork];
  assert.deepEqual([sent.messages.length, sent.back, fork.at, fork.versions[0].messages.map((m) => m.id), fork.versions[0].conversation], [3, undefined, 1, [903, 904], talk], "the old part is another version");
  const swapped = reducer({ ...start, tasks: { ...start.tasks, p: sent } }, { type: "version", id: "p", message: sent.messages[2].id, at: 0 }).tasks.p;
  assert.deepEqual([swapped.messages.map((m) => m.id), swapped.conversation], [[901, 902, 903, 904], talk]);
  console.log("PASS going back, further back, undo, and the old part as a version");
} finally { await server.close(); }
