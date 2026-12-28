// Run from web/: node src/old-chats.browser.test.mjs. The list of old chats when a folder is opened; the desktop is fake.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { openApp } from "./test-desktop.mjs";

const R = "C:\\Repo";
const layout = { active: "w", workspaces: [{ id: "w", folders: [R], root: { type: "pane", id: "p", active: "s", surfaces: [{ id: "s", kind: "start" }] }, focused: "p" }] };
const sessions = Array.from({ length: 65 }, (_, i) => ({ provider: i % 5 ? "Claude Code" : "Codex", id: `id${i}`, title: `Old chat ${i}`,
  updated: Date.now() / 1000 - i * 3600, source: i % 2 ? "Terminal" : "Vmux" }));
const app = await openApp({ files: { [`${R}\\a.txt`]: "a\n" },
  extra: `localStorage.setItem("wmux.layouts", ${JSON.stringify(JSON.stringify(layout))});
    mock.answers.engine_send = ({ line }) => { const m = JSON.parse(line); if (m.op === "history") { mock.history = m; setTimeout(() => mock.emit("engine", JSON.stringify({ kind: "history", id: m.id, more: true, messages: [
      { role: "user", text: "Why is the total wrong?", at: "2026-12-16T12:00:00Z" }, { role: "assistant", text: "The tax was **added twice**.\\n\\nI fixed it in \`total.ts\`." }, { role: "user", text: "Thanks, add a test" }, { role: "assistant", text: "Added \`total.test.ts\`." }] })), 50); }
    if (m.op === "sessions") setTimeout(() => mock.emit("engine", JSON.stringify({ kind: "sessions", folder: m.folder, sessions: ${JSON.stringify(sessions)} })), 50); };` });
const { evaluate, wait, click } = app;
const list = `document.querySelector('section[aria-label="Claude Code and Codex sessions"]')`;
const rows = `${list}.querySelectorAll("li").length`;
const last = `[...${list}.querySelectorAll("button")].at(-1)`;
try {
  await wait(`${list} && ${rows} === 8`, "the newest eight");
  assert.match(await evaluate(`${list}.innerText`), /Claude Code, Terminal/);
  assert.equal(await evaluate(`${last}.innerText`), "Show all 65");
  await evaluate(`${last}.click()`);
  await wait(`${rows} === 65`, "all of them");
  if (process.env.SHOT) writeFileSync(process.env.SHOT, Buffer.from((await app.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
  await click(`section[aria-label="Claude Code and Codex sessions"] input`); await app.type("chat 41");
  await wait(`${rows} === 1`, "search");
  await evaluate(`${list}.querySelector("input").select()`); await app.type("nothing like it");
  await wait(`${list}.innerText.includes("No matches.")`, "no matches");
  await evaluate(`${last}.click()`); await wait(`${rows} === 8`, "fewer again");
  await evaluate(`${last}.click()`); await wait(`${rows} === 65`, "the search is cleared");
  await evaluate(`${list}.querySelectorAll("li button")[41].click()`);
  await wait(`document.body.innerText.includes('Continuing Claude Code session "Old chat 41"')`, "an old chat opens");
  await wait(`document.body.innerText.includes("Thanks, add a test")`, "its messages");
  assert.deepEqual(await evaluate("[mock.history.provider, mock.history.session, mock.history.folder]"), ["Claude Code", "id41", R]);
  const text = await evaluate("document.body.innerText"), order = ["Older messages are not shown", "Why is the total wrong?", "added twice", "Thanks, add a test", "Added total.test.ts", "Continuing Claude Code session"].map((t) => text.indexOf(t));
  assert.ok(order[0] >= 0 && order.every((at, i) => !i || at > order[i - 1]), `in order: ${order}`);
  if (process.env.SHOT_CHAT) writeFileSync(process.env.SHOT_CHAT, Buffer.from((await app.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
  console.log("PASS old chats: eight, all, search, open with its messages");
} finally { await app.close(); }
