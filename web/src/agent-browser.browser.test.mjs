// Run from web/: node src/agent-browser.browser.test.mjs. An agent's tab while its browser is still being downloaded; the desktop is fake.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { openApp } from "./test-desktop.mjs";

const R = "C:\\Repo";
const task = { id: "t", title: "Check the page", folder: R, model: "Opus 5.6", provider: "Claude Code", permission: "God mode", status: "idle", files: [], turn: "", prompt: "", queued: [], agentIds: [], showAgents: false, simulateLimit: false, unread: false, conversation: [], messages: [] };
const layout = { active: "w", workspaces: [{ id: "w", folders: [R], root: { type: "pane", id: "p", active: "s", surfaces: [{ id: "s", kind: "task", taskId: "t" }] }, focused: "p" }] };
const app = await openApp({
  files: { [`${R}\\a.txt`]: "a\n" }, settings: {},
  extra: `localStorage.setItem("wmux.tasks", ${JSON.stringify(JSON.stringify({ tasks: { t: task }, order: ["t"] }))});
    localStorage.setItem("wmux.layouts", ${JSON.stringify(JSON.stringify(layout))});
    mock.browser = []; mock.results = [];
    mock.answers.engine_send = ({ line }) => { const m = JSON.parse(line); if (m.op === "browser_result") mock.results.push(m); };
    mock.answers.browser_open = (a) => { mock.browser.push("open " + a.agent); return new Promise((ok, no) => { mock.ready = ok; mock.fail = no; }); };
    mock.answers.browser_close = () => { mock.browser.push("close"); };
    mock.answers.browser_cdp = ({ method, params }) => { mock.browser.push(method);
      if (method === "Page.captureScreenshot") return JSON.stringify({ data: "/9j/" });
      if (method === "Page.getFrameTree") return JSON.stringify({ frameTree: { frame: { id: "f" } } });
      if (method === "Page.createIsolatedWorld") return JSON.stringify({ executionContextId: 1 });
      return JSON.stringify({ result: { value: { title: "Fixture", url: "http://localhost:1/", body: "[1] button Go", nextRef: 2 } } }); };
    mock.ask = (request, args) => mock.emit("engine", JSON.stringify({ kind: "browser", id: "t", request, tool: "browser_open", args }));`,
});
const { evaluate, wait, click } = app;
const text = "document.body.innerText";
try {
  await wait("!!document.querySelector('textarea')", "start");
  await evaluate("mock.ask('a', { url: 'http://localhost:1/' })");
  await wait(`${text}.includes('downloads the browser for agents')`, "the tab says what it waits for");
  assert.deepEqual(await evaluate("mock.browser"), ["open true"], "nothing asks a browser that is not there yet");
  assert.equal(await evaluate("!!document.querySelector('.text-destructive')&&/closed|error/i.test(document.querySelector('.text-destructive').innerText)"), false);
  await evaluate("mock.ready()");
  await wait("!!document.querySelector('img[alt=\"Agent page\"]')", "the page shows");
  await wait("mock.results.length===1&&!mock.results[0].result.isError", "the agent gets its page");
  assert.deepEqual(await evaluate("(b=>[b.innerText,!!b.querySelector('svg'),b.title])(document.querySelector('button[aria-label=\"Stop the agent\"]'))"), ["", true, "Stop the agent"]);
  if (process.env.SHOT) writeFileSync(process.env.SHOT, Buffer.from((await app.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
  console.log("PASS an agent tab waits for the browser download");
  await evaluate("mock.ask('b', { url: 'http://localhost:2/', new_tab: true })");
  await wait("mock.browser.filter(c=>c==='open true').length===2", "second tab");
  await evaluate("mock.fail('Could not download the agent browser.')");
  await wait("mock.results.length===2&&mock.results[1].result.isError&&mock.results[1].result.content[0].text.includes('Could not download')", "the agent hears why");
  await evaluate("mock.ask('c', { url: 'http://localhost:3/', new_tab: true })");
  await wait("mock.browser.filter(c=>c==='open true').length>=3", "third tab");
  await evaluate("mock.browser.length=0");
  await evaluate("[...document.querySelectorAll('[role=tab][aria-selected=true]')].map(t=>t.parentElement.querySelector('button[aria-label^=Close]')).filter(Boolean).at(-1).click()");
  await wait("mock.browser.includes('close')", "tab closed");
  await evaluate("(mock.browser.length=0,mock.ready(),1)");
  await wait("mock.browser.includes('close')", "a page that opens after its tab closed is closed too");
  assert.deepEqual(await evaluate("mock.errors"), []);
  console.log("PASS a failed download is reported, and a tab closed early leaves nothing behind");
} finally { await app.close(); }
