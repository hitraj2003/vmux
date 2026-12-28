// Run from web/: node src/components/file-features.browser.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";

const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}\n`).join("");
const after = before.replace("line 2\n", "first change\n").replace("line 18\n", "second change\n");
const patch = "diff --git a/file.txt b/file.txt\n--- a/file.txt\n+++ b/file.txt\n@@ -2 +2 @@\n-line 2\n+first change\n@@ -18 +18 @@\n-line 18\n+second change\n";
const source = "export function total(price: number) { return price + 1; }\nconst wrong: number = 'bad';\nconst value = total(2);\n";
const html = `<!doctype html><html><body><div id="root" class="flex h-screen flex-col"></div><script type="module">
import React from 'react';
import {createRoot} from 'react-dom/client';
import {SettingsProvider} from '/src/settings/store.tsx';
import {ToastProvider} from '/src/components/toast.tsx';
import {FileViewer} from '/src/components/viewers.tsx';
import CodeEditor from '/src/components/code-editor.tsx';
import {DiffViewer} from '/src/components/diff-view.tsx';
import {History} from '/src/components/scm.tsx';
import {EditorView} from '@codemirror/view';
import '/src/styles.css';
const root=createRoot(document.getElementById('root'));
window.selectEditor = (anchor, head = anchor) => EditorView.findFromDOM(document.querySelector('.cm-editor')).dispatch({selection:{anchor,head}});
window.editorText = () => EditorView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString();
window.show=(kind)=>root.render(React.createElement(SettingsProvider,null,React.createElement(ToastProvider,null,
  kind==='editor' ? React.createElement(FileViewer,{folder:'C:/repo',path:'C:/repo/a.ts',onClose:()=>{}}) :
  kind==='inline' ? React.createElement(CodeEditor,{folder:'C:/repo',path:'C:/repo/a.ts',text:'const color = "blue";'}) :
  kind==='diff' ? React.createElement(DiffViewer,{folder:'C:/repo',path:'file.txt',staged:false,onClose:()=>{}}) :
  kind==='revision' ? React.createElement(DiffViewer,{folder:'C:/repo',path:'renamed.ts',staged:false,revision:{before:'parent',after:'commit',beforePath:'old.ts'},onClose:()=>{}}) :
  React.createElement(History,{folder:'C:/repo',refreshKey:0,onOpenCommitDiff:(path,revision)=>window.opened={path,revision}}))));
window.show('editor');
</script></body></html>`;
const mock = `(() => {
  const files=${JSON.stringify({ "C:/repo/a.ts": source, "C:/repo/b.ts": 'import {total} from "./a";\nconst answer = total(4);\n' })};
  window.mock={calls:[],errors:[],files};
  addEventListener('error',e=>mock.errors.push(e.message)); addEventListener('unhandledrejection',e=>mock.errors.push(String(e.reason)));
  window.__TAURI_INTERNALS__={invoke:async(command,args={})=>{
    mock.calls.push({command,args});
    if(command==='settings_read')return '{}';
    if(command==='plugin:event|listen')return 1;
    if(command==='engine_send'){
      const request=JSON.parse(args.line);
      if(request.op==='ask' && !mock.pauseInline) setTimeout(() => dispatchEvent(new CustomEvent('wmux:asked',{detail:{id:request.id,text:mock.inlineAnswer}})),20);
      return;
    }
    const fileKey=args.path ? Object.keys(files).find(path=>path.toLowerCase()===args.path.replaceAll('\\\\','/').toLowerCase()) : '';
    if(command==='read_text')return files[fileKey] ?? ${JSON.stringify(after)};
    if(command==='write_text'){files[fileKey||args.path.replaceAll('\\\\','/')]=args.text;return;}
    if(command==='list_files')return ['a.ts','b.ts'];
    if(command==='lsp_servers')return [];
    if(command==='read_files')return {files:args.paths.flatMap(path=>{const real=Object.keys(files).find(name=>name.toLowerCase()===path.replaceAll('\\\\','/').toLowerCase());return real?[{path,real:path,text:files[real]}]:[]}),dirs:[]};
    if(command==='git_show')return args.rev==='commit'?'new revision\\n':args.rev==='parent'?'old revision\\n':${JSON.stringify(before)};
    if(command==='git_diff')return ${JSON.stringify(patch)};
    if(command==='git_stage')return;
    if(command==='git_log')return Array.from({length:args.skip?1:151},(_,i)=>({hash:'commit'+(i+(args.skip||0)),short:'c'+i,author:'Author',when:'today',subject:'Change '+(i+(args.skip||0)),refs:'',parents:['parent']}));
    if(command==='git_commit_files')return 'R100\\0old.ts\\0renamed.ts\\0';
    return null;
  },transformCallback:()=>1,unregisterCallback:()=>{},metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}}};
})()`;
const server = await createServer({ configFile: resolve("vite.config.ts"), cacheDir: "node_modules/.vite-tests", server: { host: "127.0.0.1", port: 0 }, logLevel: "error", plugins: [{
  name: "file-feature-checks", configureServer(server) { server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/__file_features") return next();
    res.setHeader("Content-Type", "text/html"); res.end(await server.transformIndexHtml(req.url, html));
  }); },
}] });
await server.listen();
const profile = await mkdtemp(join(tmpdir(), "wmux-file-checks-"));
const chrome = spawn(process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe", ["--headless=new", "--disable-gpu", "--in-process-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
try {
  let next = 0, buffer = "", sessionId;
  const pending = new Map();
  chrome.stdio[4].setEncoding("utf8");
  chrome.stdio[4].on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const data = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      const call = pending.get(data.id);
      if (!call) continue;
      clearTimeout(call.timer); pending.delete(data.id);
      data.error ? call.reject(new Error(JSON.stringify(data.error))) : call.resolve(data.result);
    }
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 20000);
    pending.set(id, { resolve, reject, timer }); chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
  });
  const { targetId } = await cdp("Target.createTarget", { url: "about:blank" });
  ({ sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true }));
  const evaluate = async (expression) => {
    const result = await cdp("Runtime.evaluate", { expression: `(async()=>{return await (${expression})})()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async (expression, name) => {
    const end = Date.now() + 12000;
    while (Date.now() < end) { if (await evaluate(expression)) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
    throw new Error(`${name}: ${await evaluate("document.body.innerText")}\n${await evaluate("JSON.stringify(mock.errors)")}`);
  };
  const click = (text) => evaluate(`(()=>{const el=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)});if(!el)throw new Error('Missing button '+${JSON.stringify(text)});el.click()})()`);
  await cdp("Page.enable"); await cdp("Page.addScriptToEvaluateOnNewDocument", { source: mock });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1100, height: 850, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: server.resolvedUrls.local[0] + "__file_features" });
  await wait("!!document.querySelector('.cm-language-error')", "worker diagnostics");
  await wait("[...document.querySelectorAll('footer button')].some(e=>e.textContent==='1 error')", "problem count");
  await click("1 error");
  await wait("document.querySelector('section[aria-label=problems]')?.innerText.includes('TS2322')", "problem navigation");
  // Programmatic cursor placement uses CodeMirror's public EditorView lookup.
  await evaluate(`selectEditor(${source.indexOf("total")})`);
  const press = async (key, code, modifiers = 0) => { for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code, modifiers }); };
  await evaluate("document.querySelector('.cm-content').focus()");
  await press("F12", 123, 8); await wait("document.querySelector('section[aria-label=references]')?.innerText.includes('b.ts')", "semantic references");
  await evaluate("document.querySelector('.cm-content').focus()");
  await press("F2", 113); await wait("!!document.querySelector('input[aria-label=\"New symbol name\"]')", "rename dialog");
  await evaluate(`(()=>{const el=document.querySelector('input[aria-label="New symbol name"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'sum');el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await click("Preview"); await wait("document.querySelector('ul[aria-label=\"Files to change\"]')?.innerText.includes('b.ts')", "rename preview");
  await click("Rename"); await wait("document.querySelector('section[aria-label=edits]')?.innerText.includes('b.ts')", "cross-file buffer edits");
  assert.equal(await evaluate("mock.calls.filter(c=>c.command==='write_text').length"), 0);
  await click("Save all");
  await wait("mock.files['C:/repo/b.ts'].includes('sum')", "rename save");
  await evaluate("show('inline')");
  await wait("document.querySelector('.cm-content')?.innerText.includes('blue')", "inline editor loads");
  const selectColor = () => evaluate(`selectEditor(editorText().indexOf('blue'),editorText().indexOf('blue')+4)`);
  const button = label => evaluate(`document.querySelector('button[aria-label="'+${JSON.stringify(label)}+'"]').click()`);
  const openInline = async () => {
    await selectColor();
    await wait("[...document.querySelectorAll('button')].some(el=>el.innerText.includes('Edit with AI'))", "inline action appears");
    await evaluate("[...document.querySelectorAll('button')].find(el=>el.innerText.includes('Edit with AI')).click()");
    await wait("!!document.querySelector('input[aria-label^=How]')", "inline prompt");
    await evaluate(`(()=>{const el=document.querySelector('input[aria-label^=How]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'Change color');el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  };
  await openInline();
  await evaluate("mock.inlineAnswer='green'");
  await button("Rewrite");
  await wait("document.querySelector('[aria-label^=Proposed]')?.innerText==='green'", "inline proposal");
  assert.equal(await evaluate("editorText()"), 'const color = "blue";');
  await evaluate("mock.inlineAnswer='red'");
  await button("Try again");
  await wait("document.querySelector('[aria-label^=Proposed]')?.innerText==='red'", "inline retry");
  await click("Keep");
  await wait(`editorText()===${JSON.stringify('const color = "red";')}`, "inline proposal applied");
  await evaluate("show('editor')");
  await wait("document.querySelector('.cm-content')?.innerText.includes('export')", "switch editor fixtures");
  await evaluate("show('inline')");
  await wait("document.querySelector('.cm-content')?.innerText.includes('blue')", "fresh inline editor");
  await openInline();
  await evaluate("mock.pauseInline=true");
  await button("Rewrite");
  await wait("!!document.querySelector('button[aria-label=Stop]')", "inline edit working");
  await button("Stop");
  await wait("mock.calls.some(call=>call.command==='engine_send'&&JSON.parse(call.args.line).op==='cancel')", "inline edit sent cancel");
  assert.equal(await evaluate("editorText()"), 'const color = "blue";');
  console.log("PASS inline edit preview, retry, Keep, and Stop");
  await evaluate("show('diff')"); await wait("document.body.innerText.includes('first change')", "working diff");
  await evaluate("document.querySelector('button[aria-label=\"Next change\"]').click()"); await evaluate("document.querySelector('button[aria-label=\"Stage selected hunk\"]').click()");
  await wait("mock.calls.some(c=>c.command==='git_stage'&&c.args.hunk)", "stage selected hunk");
  assert.equal(await evaluate("mock.calls.find(c=>c.command==='git_stage').args.hunk.index"), 0);
  await evaluate("show('history')"); await wait("document.body.innerText.includes('Load older commits')", "history page");
  await click("Load older commits"); await wait("document.body.innerText.includes('Change 150')", "older than 150");
  assert.equal(await evaluate("mock.calls.filter(c=>c.command==='git_log').at(-1).args.skip"), 150);
  await evaluate("[...document.querySelectorAll('button')].find(e=>e.textContent.includes('Change 0')).click()");
  await wait("document.body.innerText.includes('renamed.ts')", "commit files"); await click("renamed.ts");
  assert.deepEqual(await evaluate("opened"), { path: "renamed.ts", revision: { before: "parent", after: "commit0", beforePath: "old.ts" } });
  await evaluate("show('revision')"); await wait("document.body.innerText.includes('new revision')", "revision diff");
  assert.ok(await evaluate("mock.calls.some(c=>c.command==='git_show'&&c.args.path==='old.ts'&&c.args.rev==='parent')"));
  assert.equal(await evaluate("!!document.querySelector('button[aria-label=\"Stage selected hunk\"]')"), false);
  assert.deepEqual(await evaluate("mock.errors"), []);
  const screenshot = await cdp("Page.captureScreenshot", { format: "png" });
  const screenshotPath = join(tmpdir(), "wmux-file-features.png");
  await writeFile(screenshotPath, Buffer.from(screenshot.data, "base64"));
  console.log(`PASS browser worker diagnostics, references, rename preview/save, hunk staging, history paging, rename revision diff; screenshot ${screenshotPath}`);
} finally {
  chrome.kill(); await server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}
