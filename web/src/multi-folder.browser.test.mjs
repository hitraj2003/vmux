// Run: node src/multi-folder.browser.test.mjs (Chrome installed; all shell commands are mocked).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";

const alpha = "C:\\Alpha", beta = "C:\\Beta";
const legacy = { active: "old", custom: "preserved", workspaces: [{ id: "old", folder: alpha, saved: true,
  root: { type: "pane", id: "p-old", active: "start", surfaces: [{ id: "start", kind: "start" }] }, focused: "p-old" }] };
const saved = [{ ...legacy.workspaces[0], id: "saved", name: "Saved project", focused: "p-saved",
  root: { type: "pane", id: "p-saved", active: "saved-start", surfaces: [{ id: "saved-start", kind: "start" }] } }];
const mock = `(() => {
  const alpha = ${JSON.stringify(alpha)}, beta = ${JSON.stringify(beta)};
  if (!sessionStorage.seeded) {
    localStorage.clear();
    localStorage.setItem('wmux.layouts', ${JSON.stringify(JSON.stringify(legacy))});
    localStorage.setItem('wmux.savedWorkspaces', ${JSON.stringify(JSON.stringify(saved))});
    localStorage.setItem('wmux.view', JSON.stringify({rail: true, icons: true}));
    sessionStorage.seeded = '1';
  }
  const callbacks = new Map(), listeners = new Map(); let next = 1;
  const state = window.__mock = {calls: [], picks: [], errors: []};
  addEventListener('error', e => state.errors.push(e.message));
  addEventListener('unhandledrejection', e => state.errors.push(String(e.reason)));
  const emit = event => { for (const [id, name] of listeners) if (name === 'engine') callbacks.get(id)?.({payload: JSON.stringify(event)}); };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener: (_event, id) => listeners.delete(id)};
  window.__TAURI_INTERNALS__ = {
    metadata: {currentWindow: {label: 'main'}, currentWebview: {label: 'main'}},
    transformCallback(fn) { const id = next++; callbacks.set(id, fn); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args = {}) {
      state.calls.push({command, args});
      if (command === 'plugin:event|listen') { listeners.set(args.handler, args.event); return args.handler; }
      if (command === 'plugin:dialog|open') return state.picks.shift() ?? null;
      if (command === 'settings_read') return JSON.stringify({theme:'minimal', mode:'light', 'appearance.reduceMotion':true, 'editor.markdownView':'preview'});
      if (command === 'launch_folder') return '';
      if (command === 'list_dir') return [{name:'note.md', path:args.root + '\\\\note.md', dir:false}];
      if (command === 'list_files') return ['note.md', 'target.md'];
      if (command === 'read_text') return args.path.endsWith('target.md') ? '# Target' : '# Note\\n[[target]]\\n[Sibling](target.md)';
      if (command === 'git_status') return {repo:true, branch:args.root === alpha ? 'main-alpha' : 'main-beta', ahead:0, behind:0,
        changes:[{path:'note.md', code:' M', added:1, removed:0}]};
      if (command === 'git_branches') return [{name:'feature', remote:false, current:false, upstream:''}];
      if (command === 'git_show') return '# Original';
      if (command === 'shell_profiles') return [];
      if (command === 'engine_send') {
        const request = JSON.parse(args.line);
        if (request.op === 'meta') setTimeout(() => emit({kind:'meta', models:[{name:'Sol',provider:'Codex'}], permissions:['Ask']}), 10);
        if (request.op === 'sessions') setTimeout(() => emit({kind:'sessions', folder:request.folder, sessions:[]}), 10);
        if (request.op === 'skills') setTimeout(() => emit({kind:'skills', folder:request.folder, skills:[]}), 10);
        if (request.op === 'references') setTimeout(() => emit({kind:'references', id:request.id, hits:[{path:'note.md',line:2,text:'needle '+request.folder}],total:1}), request.folder === alpha ? 40 : 10);
      }
      return null;
    }
  };
})()`;

const server = await createServer({ configFile: resolve("vite.config.ts"), server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const profile = await mkdtemp(join(tmpdir(), "wmux-folders-"));
const chrome = spawn(process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe", [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
let socket;
try {
  const port = await new Promise((accept, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error(`Chrome did not start: ${output.slice(-300)}`)), 15000);
    chrome.once("error", reject);
    chrome.stderr.on("data", chunk => { output += chunk; const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(output); if (match) { clearTimeout(timeout); accept(Number(match[1])); } });
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(target => target.type === "page").webSocketDebuggerUrl);
  await new Promise((accept, reject) => { socket.addEventListener("open", accept, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let next = 1;
  const pending = new Map();
  socket.addEventListener("message", event => {
    const value = JSON.parse(event.data);
    if (value.id && pending.has(value.id)) { const {accept, reject, timeout} = pending.get(value.id); clearTimeout(timeout); pending.delete(value.id); value.error ? reject(new Error(JSON.stringify(value.error))) : accept(value.result); }
  });
  const cdp = (method, params = {}) => new Promise((accept, reject) => {
    const id = next++, timeout = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 20000);
    pending.set(id, {accept, reject, timeout}); socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async expression => {
    const result = await cdp("Runtime.evaluate", { expression: `(async()=>{const value=await (${expression}); if (value instanceof Node) return true; try{return JSON.parse(JSON.stringify(value) ?? 'null')}catch{return null}})()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async (expression, label) => {
    const end = Date.now() + 20000;
    while (Date.now() < end) { if (await evaluate(expression)) return; await new Promise(accept => setTimeout(accept, 100)); }
    throw new Error(`Timeout: ${label}\n${await evaluate('document.body.innerText.slice(-3000)')}\n${await evaluate('JSON.stringify(window.__mock?.errors)')}`);
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const input = (selector, value) => evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const key = (value, modifiers = 0, code = value) => cdp("Input.dispatchKeyEvent", {type:"keyDown", key:value, code, modifiers, windowsVirtualKeyCode:value.length === 1 ? value.toUpperCase().charCodeAt(0) : undefined});
  const storage = () => evaluate(`JSON.parse(localStorage.getItem('wmux.layouts'))`);
  await cdp("Page.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument", {source: mock});
  await cdp("Emulation.setDeviceMetricsOverride", {width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await cdp("Page.navigate", {url: server.resolvedUrls.local[0]});
  await wait(`!!document.querySelector('div[aria-label="Home"]')`, "Home startup");
  await evaluate(`document.querySelector('[aria-label="Recent workspaces"] li button').click()`);
  await wait(`!!document.querySelector('[aria-label="Add folder to workspace"]')`, "legacy workspace renders");
  let layout = await storage();
  assert.deepEqual(layout.workspaces[0].folders, [alpha]);
  assert.equal(layout.workspaces[0].name, "Alpha");
  assert.equal(layout.custom, "preserved");
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('wmux.layouts.bak-v1'))`), legacy);
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('wmux.savedWorkspaces.bak-v1'))`), saved);
  assert.deepEqual((await evaluate(`JSON.parse(localStorage.getItem('wmux.savedWorkspaces'))`))[0].folders, [alpha]);
  console.log("PASS legacy layouts and saved workspaces migrate; original backups preserved");

  await evaluate(`document.querySelector('[title$="Double-click to rename"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await wait(`document.querySelector('[aria-label="Workspace name"]')`, "rename input");
  await input('[aria-label="Workspace name"]', "Two roots");
  await evaluate(`document.querySelector('[aria-label="Workspace name"]').dispatchEvent(new FocusEvent('focusout',{bubbles:true}))`);
  await wait(`document.title.includes('Two roots')`, "renamed title");
  assert.match(await evaluate('document.querySelector(".titlebar").textContent'), /Two roots/);
  console.log("PASS workspace rename updates sidebar and titlebar");

  await evaluate(`__mock.picks.push(${JSON.stringify(beta)})`);
  await click('[aria-label="Add folder to workspace"]');
  await wait(`document.querySelectorAll('section[aria-label^="Files in "]').length === 2`, "two tree roots");
  await wait(`JSON.parse(localStorage.getItem('wmux.layouts')).workspaces[0].folders.length === 2`, "saved folder addition");
  const betaTree = `section[aria-label=${JSON.stringify("Files in " + beta)}]`;
  await click(`${betaTree} button[aria-expanded]`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(betaTree + " button[aria-expanded]")}).getAttribute('aria-expanded')`), "false");
  await click(`${betaTree} button[aria-expanded]`);
  console.log("PASS add folder; two independent collapsible tree roots");

  await key('e', 2, 'KeyE');
  await wait(`document.querySelector('[aria-label="Go to file"] input')`, "Go to file");
  await input('input[aria-label="Go to file"]', "note");
  await wait(`document.querySelector('[role="dialog"][aria-label="Go to file"]').textContent.includes('Beta /')`, "file results across roots");
  const filesText = await evaluate(`document.querySelector('[role="dialog"][aria-label="Go to file"]').textContent`);
  assert.match(filesText, /Alpha \/ note.md/); assert.match(filesText, /Beta \/ note.md/);
  await key('Escape');
  await key('f', 2 | 8, 'KeyF');
  await wait(`document.querySelector('input[aria-label="Search in files"]')`, "Search view");
  await input('input[aria-label="Search in files"]', "needle");
  await wait(`document.body.innerText.includes('Alpha / note.md') && document.body.innerText.includes('Beta / note.md')`, "search results across roots");
  console.log("PASS Go to file and text search show both folder names, including duplicate filenames");

  await key('g', 2 | 8, 'KeyG');
  await wait(`document.querySelectorAll('section[aria-label^="Source control in "]').length === 2`, "two repositories");
  assert.match(await evaluate('document.body.innerText'), /main-alpha/);
  assert.match(await evaluate('document.body.innerText'), /main-beta/);
  // Several background reads: nothing in the Changes view may be added, removed or moved.
  const reads = `__mock.calls.filter(c=>c.command==='git_status').length`, readsBefore = await evaluate(reads);
  await evaluate(`(() => { const view=document.querySelector('section[aria-label="Source control in Beta"]').parentElement; window.__moved=0;
    new MutationObserver(list=>{window.__moved+=list.length}).observe(view,{childList:true,subtree:true,characterData:true}); })()`);
  await wait(`${reads}>=${readsBefore + 4}`, "background git reads");
  await new Promise(accept => setTimeout(accept, 300));
  assert.equal(await evaluate(`window.__moved`), 0);
  console.log("PASS background git reads leave the Changes view still");
  const branchButton = 'section[aria-label="Source control in Beta"] button[title="Switch branch"]';
  const branchInput = 'input[aria-label="Filter branches"]';
  const menuFits = `(() => { const r=document.querySelector('${branchInput}').closest('.surface-raised').getBoundingClientRect();
    const x=r.left+r.width/2; const shown=y=>!!document.elementFromPoint(x,y)?.closest('.surface-raised');
    return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth&&r.height>60&&shown(r.top+4)&&shown(r.bottom-4); })()`;
  for (const height of [1000, 420, 300]) {
    await cdp("Emulation.setDeviceMetricsOverride", {width:1600,height,deviceScaleFactor:1,mobile:false});
    await evaluate(`document.querySelector('${branchButton}').scrollIntoView({block:'end'})`);
    await click(branchButton);
    await wait(`document.querySelector('${branchInput}') && document.querySelector('#branch-option-0')`, "branch picker");
    await wait(menuFits, `branch menu fits a ${height} px window`);
    await click(branchButton);
    await wait(`!document.querySelector('${branchInput}')`, "branch picker closes");
  }
  await cdp("Emulation.setDeviceMetricsOverride", {width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  console.log("PASS branch menu stays inside the window at every height");
  await click(branchButton);
  await wait(`document.querySelector('input[placeholder^="Branch name"]')`, "branch picker");
  await evaluate(`Array.from(document.querySelectorAll('button')).find(e => e.textContent.trim()==='feature').click()`);
  await wait(`__mock.calls.some(c=>c.command==='git_switch' && c.args.root===${JSON.stringify(beta)})`, "repo-specific branch selection");
  console.log("PASS repository sections and branch switching use correct roots");

  await key('t', 2, 'KeyT');
  await wait(`document.querySelector('button[aria-label="Task folder: Alpha"]')`, "task folder chip");
  await click('button[aria-label="Task folder: Alpha"]');
  await evaluate(`Array.from(document.querySelectorAll('[role="option"]')).find(e=>e.textContent.includes('Beta')).click()`);
  await wait(`document.querySelector('button[aria-label="Task folder: Beta"]')`, "selected task folder");
  await wait(`JSON.parse(localStorage.getItem('wmux.layouts')).workspaces[0].lastFolder===${JSON.stringify(beta)}`, "last folder saved");
  await key('j', 2, 'KeyJ');
  await wait(`__mock.calls.some(c=>c.command==='term_open')`, "terminal starts");
  assert.equal(await evaluate(`__mock.calls.find(c=>c.command==='term_open').args.cwd`), beta);
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="Terminal location"]')`), false);
  await evaluate(`[...document.querySelectorAll('button[aria-label^="Project and branch: "]')].find(e=>e.offsetParent).click()`);
  await wait(`document.querySelector('[aria-label="Terminal location"]')`, "project and branch panel");
  await evaluate(`[...document.querySelectorAll('[aria-label="Terminal location"] button')].find(e=>e.offsetParent&&e.textContent.includes('Beta')).click()`);
  await wait(`[...document.querySelectorAll('[role="menuitem"]')].some(e=>e.textContent.includes('Alpha'))`, "project menu");
  await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.includes('Alpha')).click()`);
  await wait(`__mock.calls.filter(c=>c.command==='term_open').length===2`, "second terminal");
  assert.equal(await evaluate(`__mock.calls.filter(c=>c.command==='term_open')[1].args.cwd`), alpha);
  await wait(`!document.querySelector('[aria-label="Terminal location"]')`, "panel closes after a choice");
  await evaluate(`[...document.querySelectorAll('button[aria-label^="Project and branch: "]')].find(e=>e.offsetParent).click()`);
  await wait(`document.querySelector('[aria-label="Terminal location"]')`, "project and branch panel");
  const places = `[...document.querySelectorAll('[aria-label="Terminal location"]')].filter(e=>e.offsetParent).map(e=>e.textContent)`;
  await wait(`(${places})[0]==='Alphamain-alpha'`, "terminal shows its folder and branch");
  await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent.startsWith('1: ')).click()`);
  await wait(`/^Beta(main-beta|feature)$/.test((${places})[0])`, "the other terminal shows its own branch");
  await key('Escape', 0, 'Escape');
  await wait(`!document.querySelector('[aria-label="Terminal location"]')`, "Escape closes the panel");
  console.log("PASS each terminal shows the folder and branch it started in");
  console.log("PASS task folder chip persists; terminal chip chooses each new shell root");

  await key('e', 2 | 8, 'KeyE');
  await wait(`document.querySelector(${JSON.stringify(betaTree + " button[aria-expanded]")})`, "file roots visible");
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-pane] h2')].some(e=>e.offsetParent&&e.textContent==='Files')`), true);
  assert.equal(await evaluate(`[...document.querySelectorAll('[role="tab"]')].some(e=>e.textContent==='Files')`), false);
  console.log("PASS the work area is a sidebar with a title, not tabs");
  // Sizes the user sets: terminal panel and work area.
  const bars = { dock: '[role="separator"][aria-orientation="horizontal"]', area: '[role="separator"][aria-label="Resize adjacent panes"][aria-orientation="vertical"]' };
  const visible = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.offsetParent)`;
  const sizes = () => evaluate(`(() => { const size=(e,axis)=>e&&Math.round(e.getBoundingClientRect()[axis]);
    return {dock:size(${visible(bars.dock)}?.nextElementSibling,'height'), area:size(${visible(bars.area)}?.nextElementSibling,'width')}; })()`);
  const settled = () => new Promise(accept => setTimeout(accept, 500));
  await wait(`!!${visible(bars.area)}`, "work area visible"); await settled();
  const start = await sizes();
  for (const [bar, name] of [[bars.dock, "ArrowUp"], [bars.dock, "ArrowUp"], [bars.area, "ArrowLeft"], [bars.area, "ArrowLeft"]])
    await evaluate(`${visible(bar)}.dispatchEvent(new KeyboardEvent('keydown',{key:'${name}',shiftKey:true,bubbles:true,cancelable:true}))`);
  await settled();
  const chosen = await sizes();
  for (const part of ["dock", "area"]) assert.ok(chosen[part] > start[part], `${part} resized: ${JSON.stringify({start, chosen})}`);
  const backHome = () => evaluate(`document.querySelector('button[aria-label="Home"], button[title^="Home"]').click()`);
  await backHome();
  await wait(`!!document.querySelector('div[aria-label="Home"]')`, "Home again"); await settled();
  await evaluate(`[...document.querySelectorAll('[aria-label="Recent workspaces"] li button')].find(e=>e.textContent.includes('Two roots')).click()`);
  await wait(visible(bars.area) + ' !== undefined', "workspace again"); await settled();
  assert.deepEqual(await sizes(), chosen, "sizes after switching pages");
  await key('j', 2, 'KeyJ'); await wait(`!${visible(bars.dock)}`, "terminal panel closed");
  await key('j', 2, 'KeyJ'); await wait(`!!${visible(bars.dock)}`, "terminal panel open"); await settled();
  assert.deepEqual(await sizes(), chosen, "sizes after closing and opening the terminal panel");
  await cdp("Page.reload"); await settled();
  await wait(`!!document.querySelector('[aria-label="Recent workspaces"] li button') || !!${visible(bars.area)}`, "after restart");
  if (!await evaluate(`!!${visible(bars.area)}`)) await evaluate(`[...document.querySelectorAll('[aria-label="Recent workspaces"] li button')].find(e=>e.textContent.includes('Two roots')).click()`);
  await wait(`!!${visible(bars.area)}&&!!${visible(bars.dock)}`, "workspace after restart"); await settled();
  assert.deepEqual(await sizes(), chosen, "sizes after a restart");
  console.log("PASS terminal and work area keep their sizes after switching, reopening and restarting");
  // Right-click pastes once, even when the clipboard answers late and the button was pressed again meanwhile.
  await evaluate(`navigator.clipboard.readText = () => new Promise(done => setTimeout(() => done("pasted-text"), 300))`);
  const pastes = `__mock.calls.filter(c=>c.command==='term_write'&&c.args.data.includes('pasted-text')).length`;
  const rightClick = `[...document.querySelectorAll('.terminal-host > div')].find(e=>e.offsetParent).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`;
  await evaluate(`[${rightClick},${rightClick},${rightClick}]`);
  await wait(`${pastes}>0`, "paste"); await settled();
  assert.equal(await evaluate(pastes), 1);
  await evaluate(rightClick); await settled();
  assert.equal(await evaluate(pastes), 2);
  console.log("PASS right-click pastes exactly once");

  // A file picked in the tree opens beside it; the tree keeps its place and its width.
  const saved1 = async () => (await storage()).workspaces[0];
  const list = node => node.type === "pane" ? [node] : node.children.flatMap(list);
  await key('e', 2 | 8, 'KeyE');
  await wait(`[...document.querySelectorAll(${JSON.stringify(betaTree)}+' *')].some(e=>e.offsetParent&&e.childElementCount===0&&e.textContent==='note.md')`, "file in tree");
  const beforeOpen = await sizes();
  await evaluate(`[...document.querySelectorAll(${JSON.stringify(betaTree)}+' *')].find(e=>e.offsetParent&&e.childElementCount===0&&e.textContent==='note.md').click()`);
  await settled(); await settled();
  let ws = await saved1(), fileAt = list(ws.root).find(p => p.surfaces.some(s => s.kind === "file" && s.tree));
  assert.ok(fileAt && fileAt.id !== ws.area.pane, "file opened outside the work area");
  assert.ok(await evaluate(`!!document.querySelector(${JSON.stringify(betaTree)})?.offsetParent`), "tree still shown");
  assert.deepEqual(await sizes(), beforeOpen);
  console.log("PASS a file opens beside the file list, which stays as it was");

  const activeOf = async () => list((await saved1()).root).find(p => p.id === fileAt.id).active;
  const first = await activeOf();
  await evaluate(`document.activeElement?.blur()`);
  await key('Tab', 2, 'Tab'); await settled();
  assert.notEqual(await activeOf(), first, "Ctrl+Tab");
  await key('Tab', 2 | 8, 'Tab'); await settled();
  assert.equal(await activeOf(), first, "Ctrl+Shift+Tab");
  console.log("PASS Ctrl+Tab and Ctrl+Shift+Tab change tabs");

  // Glass reaches the panes, not only their borders.
  const oldTheme = await evaluate(`document.documentElement.dataset.theme`);
  await evaluate(`document.documentElement.dataset.theme='glass'`); await settled();
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.app-shell .surface')].filter(e=>e.offsetParent&&!/\\/ 0?\\.\\d+\\)|, 0?\\.\\d+\\)/.test(getComputedStyle(e).backgroundColor)).map(e=>e.className+' '+getComputedStyle(e).backgroundColor)`), []);
  await evaluate(`document.querySelector('nav[aria-label="Workspaces"] li').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:200,clientY:60}))`); await settled();
  assert.match(await evaluate(`getComputedStyle(document.querySelector('[role="menu"]').closest('.surface-raised')).backdropFilter`), /blur/);
  if (process.env.SHOT) (await import("node:fs")).writeFileSync(process.env.SHOT, Buffer.from((await cdp("Page.captureScreenshot",{format:"png"})).data,"base64"));
  await key('Escape'); await evaluate(`document.documentElement.dataset.theme=${JSON.stringify(oldTheme)}`);
  // The divider is the whole gap above the terminal panel, not a third of it.
  assert.equal(await evaluate(`(()=>{const d=[...document.querySelectorAll('[aria-label="Resize terminal panel"]')].find(e=>e.offsetParent);const r=d.getBoundingClientRect();return Math.round(d.nextElementSibling.getBoundingClientRect().top-d.previousElementSibling.getBoundingClientRect().bottom-r.height)})()`), 0);
  console.log("PASS glass panes are see-through and menus blur the page");
  await evaluate(`document.querySelector(${JSON.stringify(betaTree + " button[aria-expanded]")}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:700,clientY:200}))`);
  await evaluate(`Array.from(document.querySelectorAll('[role="menuitem"]')).find(e=>e.textContent.includes("Remove Folder from Workspace")).click()`);
  await wait(`document.querySelectorAll('section[aria-label^="Files in "]').length===1`, "folder removed");
  await wait(`JSON.parse(localStorage.getItem('wmux.layouts')).workspaces[0].folders.length===1`, "removal saved");
  assert.equal(await evaluate(`__mock.calls.filter(c=>/delete|remove_file|remove_dir/.test(c.command)).length`), 0);
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('wmux.layouts.bak-v1'))`), legacy);
  console.log("PASS remove folder keeps files and migration backup intact");
  assert.deepEqual(await evaluate('__mock.errors'), []);
  console.log("PASS no browser errors");
} finally {
  socket?.close();
  chrome.kill();
  await server.close();
  // Only this test's freshly created Chrome profile may be removed.
  const target = resolve(profile), temporary = resolve(tmpdir());
  if (target.startsWith(temporary + "\\wmux-folders-") || target.startsWith(temporary + "/wmux-folders-")) await rm(target, {recursive:true,force:true,maxRetries:10,retryDelay:200}).catch(() => {});
}
