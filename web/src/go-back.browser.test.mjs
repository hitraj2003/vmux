// Run from web/: node src/go-back.browser.test.mjs. Going back to an earlier message in the whole app; the engine is fake.
import assert from "node:assert/strict";
import { openApp } from "./test-desktop.mjs";

const R = "C:\\Repo", now = Date.now() - 60000, id = (n) => String(n).repeat(32);
const review = (n, path) => ({ id: id(n), cut: false, decisions: {}, files: [{ path, created: false, hunks: [{ start: 1, lines: [{ type: "add", text: `turn ${n}` }] }] }] });
const task = { id: "t", title: "Fix the form", folder: R, model: "Opus 5.6", provider: "Claude Code", permission: "Ask for approval", status: "done", files: [], turn: "", prompt: "", queued: [], agentIds: [], showAgents: false, simulateLimit: false, unread: false, updated: now,
  conversation: [["User", "first"], ["Claude Code", "one"], ["User", "second"], ["Claude Code", "two"]],
  messages: [{ id: 1, role: "user", text: "first question", turns: 0, at: now }, { id: 2, role: "assistant", text: "one", at: now + 1 }, { id: 3, role: "review", text: "", at: now + 2, review: review(1, "a.txt") },
    { id: 4, role: "user", text: "second question", turns: 2, at: now + 3 }, { id: 5, role: "assistant", text: "two", at: now + 4 }, { id: 6, role: "review", text: "", at: now + 5, review: review(2, "b.txt") }] };
const layout = { active: "w", workspaces: [{ id: "w", folders: [R], root: { type: "pane", id: "p", active: "s", surfaces: [{ id: "s", kind: "task", taskId: "t" }] }, focused: "p" }] };
const app = await openApp({
  files: { [`${R}\\a.txt`]: "a\n" },
  extra: `localStorage.setItem("wmux.tasks", ${JSON.stringify(JSON.stringify({ tasks: { t: task }, order: ["t"] }))});
    localStorage.setItem("wmux.layouts", ${JSON.stringify(JSON.stringify(layout))});
    mock.asked = [];
    mock.answers.engine_send = ({ line }) => { const m = JSON.parse(line), say = (o) => setTimeout(() => mock.emit("engine", JSON.stringify(o)), 5);
      if (m.op === "meta") say({ kind: "meta", models: [{ name: "Opus 5.6", provider: "Claude Code", id: "x", efforts: [] }], permissions: ["Ask for approval"] });
      if (m.op === "run") mock.ran = m;
      if (m.op === "restore") { mock.asked.push(m);
        const names = { "${id(1)}": "a.txt", "${id(2)}": "b.txt", ["u".repeat(32)]: "b.txt" };
        const files = m.steps.map((s) => ({ name: names[s.review], path: "C:\\\\Repo\\\\" + names[s.review], reviews: [s.review], state: names[s.review] === "a.txt" ? (m.overwrite ? "restored" : "changed") : m.check ? "ready" : "restored" }));
        say({ id: m.id, kind: "restored", request: m.request, files, missing: 0, ...(m.check ? {} : { undo: "u".repeat(32) }) }); } };`,
});
const { evaluate, wait, click, press, button, screenshot } = app;
const dialog = "document.querySelector('[role=dialog]:not([data-exiting])')", box = "textarea:not([aria-label='Edit message'])", text = `document.querySelector("${box}").value.trim()`;
const inDialog = (name) => `([...document.querySelectorAll('[role=dialog] button')].find(e=>e.textContent.trim()===${JSON.stringify(name)}||e.getAttribute('aria-label')===${JSON.stringify(name)}))`;
try {
  await wait("document.body.innerText.includes('second question')", "chat");
  // Escape twice in an empty box lists the messages, newest first.
  await click(box); await press("Escape"); await press("Escape");
  await wait("document.querySelectorAll('#pick-list [role=option]').length===2", "message list");
  assert.match(await evaluate("document.querySelector('#pick-list [role=option]').textContent"), /^second question/);
  await press("Enter");
  await wait(`${dialog}?.innerText.includes('b.txt')&&!!${inDialog("Chat and files")}`, "what goes back");
  if (process.env.SHOTS) { await new Promise((r) => setTimeout(r, 400)); await screenshot("go-back"); }
  await click(inDialog("Chat and files"));
  await wait(`!${dialog}&&!document.body.innerText.includes('b.txt')`, "chat went back");
  assert.equal(await evaluate(text), "second question", "the message is back in the box");
  assert.deepEqual(await evaluate("mock.asked.map(m=>[!!m.check,m.steps.length])"), [[true, 1], [false, 1]]);
  if (process.env.SHOTS) await screenshot("went-back");
  console.log("PASS Escape twice, chat and files go back");

  await click(button("Undo"));
  await wait("document.body.innerText.includes('b.txt')", "undone");
  assert.deepEqual(await evaluate("mock.asked.at(-1).steps.map(s=>s.review)"), ["u".repeat(32)]);
  assert.equal(await evaluate(text), "", "the box is empty again");
  console.log("PASS undo");

  // A file changed by hand is kept unless asked.
  await evaluate("(document.querySelector('button[aria-label=\"Go back to before this message\"]').click(),1)");
  await wait(`${dialog}?.innerText.includes('changed after the agent')`, "hand edits named");
  assert.equal(await evaluate("mock.asked.at(-1).steps.length"), 2);
  await click(inDialog("Put these back too"));
  if (process.env.SHOTS) await screenshot("go-back-changed");
  await click(inDialog("Files only"));
  await wait(`!${dialog}&&document.body.innerText.includes('Files were put back.')`, "files only");
  assert.equal(await evaluate("mock.asked.at(-1).overwrite"), true);
  assert.ok(await evaluate("document.body.innerText.includes('second question')"), "the chat stays");

  // Chat only, by command; the next message keeps the old part as a version.
  await wait("!document.querySelector('[role=dialog]')", "dialog gone");
  await app.fill(box, "/rewind"); await press("Enter");
  await wait("document.querySelectorAll('#pick-list [role=option]').length===2", "list by command");
  await press("Enter"); await wait(`!!${inDialog("Chat only")}&&!${inDialog("Chat only")}.disabled`, "dialog");
  await click(inDialog("Chat only")); await wait(`!document.querySelector('[role=dialog]')&&${text}==='second question'`, "chat only");
  await app.fill(box, "another way"); await press("Enter");
  await wait("!!mock.ran&&document.body.innerText.includes('2/2')", "sent as a new version");
  assert.match(await evaluate("mock.ran.prompt"), /first[\s\S]*another way/);
  assert.equal(await evaluate("mock.ran.prompt.includes('second')||mock.ran.title!=='Fix the form'"), false);
  assert.deepEqual(await evaluate("mock.errors"), []);
  console.log("PASS hand edits, files only, chat only, new version");
} finally { await app.close(); }
