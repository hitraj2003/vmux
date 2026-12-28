// Run from web/: node src/storage.browser.test.mjs. The whole app with a full storage, and closing a running chat; the engine is fake.
import assert from "node:assert/strict";
import { openApp } from "./test-desktop.mjs";

const R = "C:\\Repo";
const task = { id: "t", title: "Fix the form", folder: R, model: "Opus 5.6", provider: "Claude Code", permission: "Ask for approval", status: "idle", files: [], turn: "", prompt: "", queued: [], agentIds: [], showAgents: false, simulateLimit: false, unread: false, conversation: [], messages: [] };
const layout = { active: "w", workspaces: [{ id: "w", folders: [R], root: { type: "pane", id: "p", active: "s", surfaces: [{ id: "s", kind: "task", taskId: "t" }] }, focused: "p" }] };
const app = await openApp({
  files: { [`${R}\\a.txt`]: "a\n" }, settings: { "workspace.confirmCloseRunning": false },
  extra: `localStorage.setItem("wmux.tasks", ${JSON.stringify(JSON.stringify({ tasks: { t: task }, order: ["t"] }))});
    localStorage.setItem("wmux.layouts", ${JSON.stringify(JSON.stringify(layout))});
    localStorage.setItem("wmux.layouts.bak-v1", "x");
    Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    mock.sent = [];
    mock.answers.engine_send = ({ line }) => { const m = JSON.parse(line); mock.sent.push(m); const say = (o) => setTimeout(() => mock.emit("engine", JSON.stringify(o)), 5);
      if (m.op === "meta") say({ kind: "meta", models: [{ name: "Opus 5.6", provider: "Claude Code", id: "x", efforts: [] }], permissions: ["Ask for approval"] });
      if (m.op === "run") say({ id: m.id, kind: "started", provider: "Claude Code" }); };`,
});
const { evaluate, wait, click, press } = app;
try {
  await wait("!!document.querySelector('textarea')", "the app opens with a full storage");
  await new Promise((r) => setTimeout(r, 800)); // the delayed saves
  assert.ok(!(await evaluate("document.body.innerText")).includes("Vmux hit an error"));
  console.log("PASS a full storage does not stop the app");
  await click("textarea");
  await evaluate("document.execCommand('insertText', false, 'go')");
  await press("Enter");
  await wait("mock.sent.some(m=>m.op==='run')", "turn started");
  await click("button[aria-label='Close Fix the form']");
  await wait("mock.sent.some(m=>m.op==='close'&&m.id==='t')", "the engine hears that a running chat closed");
  console.log("PASS closing a running chat");
} finally { await app.close(); }
