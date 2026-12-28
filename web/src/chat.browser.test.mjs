// Run from web/: node src/chat.browser.test.mjs. A failed chat in the whole app: where to continue, tab widths, Return to latest.
import assert from "node:assert/strict";
import { openApp } from "./test-desktop.mjs";

const R = "C:\\Repo", now = Date.now();
const signIn = (provider) => `Session expired\n\nSign in to ${provider} below, then try again.`;
const chat = (id, failed) => ({ id, title: `${id} with a title far longer than any tab in the strip can show`, folder: R, model: "Opus 5.5", provider: "Claude Code", permission: "Ask for approval",
  status: "error", files: [], conversation: [], turn: "", prompt: "Hello", queued: [], agentIds: [], showAgents: false, simulateLimit: false, unread: false, updated: now,
  messages: [...Array.from({ length: 40 }, (_, i) => ({ id: i + 1, role: i % 2 ? "assistant" : "user", text: `Line ${i + 1}`, at: now })), ...failed.map((provider, i) => ({ id: 100 + i, role: "system", text: signIn(provider), at: now }))] });
const tasks = { one: chat("one", ["Claude Code"]), both: chat("both", ["Codex", "Claude Code"]) };
const layout = { active: "w", workspaces: [{ id: "w", folders: [R], root: { type: "pane", id: "p", active: "s-one", surfaces: Object.keys(tasks).map((id) => ({ id: `s-${id}`, kind: "task", taskId: id })) }, focused: "p" }] };
const models = [["Opus 5.5", "Claude Code"], ["Sonnet 5.6", "Claude Code"], ["Sol 6.2", "Codex"]].map(([name, provider]) => ({ name, provider, id: name, efforts: ["medium"], effort: "medium" }));
const app = await openApp({
  files: { [`${R}\\a.txt`]: "a\n" },
  extra: `localStorage.setItem("wmux.tasks", ${JSON.stringify(JSON.stringify({ tasks, order: Object.keys(tasks) }))});
    localStorage.setItem("wmux.layouts", ${JSON.stringify(JSON.stringify(layout))});
    mock.answers.engine_send = ({ line }) => { if (JSON.parse(line).op === "meta") setTimeout(() => mock.emit("engine", ${JSON.stringify(JSON.stringify({ kind: "meta", models, permissions: ["Ask for approval"] }))}), 5); };`,
});
const { evaluate, wait, click } = app;
const seen = (text) => `[...document.querySelectorAll('button')].find(e=>e.offsetParent&&e.textContent.trim()===${JSON.stringify(text)})`;
const pick = () => evaluate(`${seen("Continue")}.parentElement.querySelector('button').textContent.trim()`);
try {
  await wait(`!!${seen("Continue")}`, "continue card");
  assert.match(await pick(), /^Sol 6\.2/, "another provider is suggested");
  const widths = await evaluate("[...document.querySelectorAll('.tab-fit')].filter(e=>e.offsetParent).map(e=>Math.round(e.getBoundingClientRect().width))");
  assert.ok(widths.length >= 2 && new Set(widths).size === 1, `tab widths ${widths}`);
  await click("#tab-s-both"); await wait(`!!${seen("Continue")}&&document.querySelector('#tab-s-both').ariaSelected==='true'`, "second chat");
  assert.match(await pick(), /^Sonnet 5\.6/, "a provider that needs a sign-in is not suggested");
  console.log("PASS continue suggestion, tab widths");

  const scroller = "[...document.querySelectorAll('.content-zoom.overflow-auto')].find(e=>e.offsetParent&&e.querySelector('.message'))";
  assert.equal(await evaluate(`!!${seen("Return to latest")}`), false);
  await evaluate(`(${scroller}.scrollTop=0,1)`); await wait(`!!${seen("Return to latest")}`, "return button");
  await click(`(${seen("Return to latest")})`); await wait(`!${seen("Return to latest")}`, "button goes");
  assert.ok(await evaluate(`(()=>{const e=${scroller};return e.scrollHeight-e.scrollTop-e.clientHeight<3})()`));
  assert.deepEqual(await evaluate("mock.errors"), []);
  console.log("PASS return to latest");
} finally { await app.close(); }
