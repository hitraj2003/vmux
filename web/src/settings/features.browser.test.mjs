// Run from web/: node src/settings/features.browser.test.mjs. Chrome + mocked Tauri.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";

const folders = Array.from({length: 7}, (_, i) => `C:\\Project${i + 1}`);
const now = Date.now();
const tasks = Object.fromEntries(folders.map((folder, i) => [`task${i}`, {
  id: `task${i}`, title: `Vmux chat ${i + 1}`, folder, model: "Opus 5.5", provider: "Claude Code", permission: "Ask",
  status: "done", messages: [{id: 1, role: "user", text: "Previous prompt"}, {id: 2, role: "assistant", text: "Previous reply"}],
  files: [], conversation: [["user", "Previous prompt"], ["assistant", "Previous reply"]], turn: "", prompt: "",
  queued: [], agentIds: [], showAgents: false, simulateLimit: false, unread: false, updated: now - i * 1000,
  native: {provider: "Claude Code", id: `native${i}`, turns: 2},
}]));
const workspaces = folders.map((folder, i) => ({ id: `workspace${i}`, name: `Workspace ${i + 1}`, folders: i ? [folder] : [folder, folders[1]],
  lastFolder: i ? folder : folders[1], focused: `pane${i}`, area: {pane: `files${i}`, open: true},
  root: {type: "split", id: `split${i}`, dir: "row", sizes: [.6, .4], children: [
    {type: "pane", id: `pane${i}`, active: `chat${i}`, surfaces: [{id: `chat${i}`, kind: "task", taskId: `task${i}`}]},
    {type: "pane", id: `files${i}`, active: `file${i}`, surfaces: [{id: `file${i}`, kind: "file", path: "saved.ts", viewer: "edit", keep: true}]},
  ]},
}));
const mock = `(() => {
  const folders = ${JSON.stringify(folders)};
  if (!sessionStorage.seeded) {
    localStorage.clear();
    localStorage.setItem('wmux.layouts', ${JSON.stringify(JSON.stringify({active: workspaces[0].id, workspaces}))});
    localStorage.setItem('wmux.tasks', ${JSON.stringify(JSON.stringify({tasks, order: Object.keys(tasks)}))});
    localStorage.setItem('wmux.recent', JSON.stringify(folders.map((path, i) => ({path, opened: Date.now() - i * 1000}))));
    localStorage.setItem('wmux.lastFolder', folders[1]);
    localStorage.setItem('wmux.view', JSON.stringify({rail: true}));
    sessionStorage.seeded = '1';
  }
  const callbacks = new Map(), listeners = new Map(); let next = 1;
  const state = window.__mock = {calls: [], picks: [], errors: []};
  addEventListener('error', e => state.errors.push(e.message));
  addEventListener('unhandledrejection', e => state.errors.push(String(e.reason)));
  const emit = state.emit = event => { for (const [id, name] of listeners) if (name === 'engine') callbacks.get(id)?.({payload: JSON.stringify(event)}); };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener: (_event, id) => listeners.delete(id)};
  window.__TAURI_INTERNALS__ = {
    metadata: {currentWindow: {label: 'main'}, currentWebview: {label: 'main'}},
    transformCallback(fn) { const id = next++; callbacks.set(id, fn); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args = {}) {
      state.calls.push({command, args});
      if (command === 'plugin:event|listen') { listeners.set(args.handler, args.event); return args.handler; }
      if (command === 'plugin:dialog|open') return state.picks.shift() ?? null;
      if (command === 'settings_read') return JSON.stringify({'appearance.reduceMotion':true, 'editor.markdownView':'preview'});
      if (command === 'launch_folder') return '';
      if (command === 'read_text') return 'export const restored = true;';
      if (command === 'list_dir' || command === 'shell_profiles') return [];
      if (command === 'git_status') return {repo:true, branch:'local-branch', ahead:0, behind:0, changes:[]};
      if (command === 'engine_send') {
        const request = JSON.parse(args.line);
        if (request.op === 'meta') setTimeout(() => emit({kind:'meta', models:[{name:'Opus 5.5',provider:'Claude Code'}, {name:'Sol',provider:'Codex'}], permissions:['Ask']}), 10);
        if (request.op === 'sessions') setTimeout(() => emit({kind:'sessions', folder:request.folder, sessions:[
          {id:'claude-'+request.folder, provider:'Claude Code', title:'Disk Claude '+request.folder, updated:${now / 1000 - 500}},
          {id:'codex-'+request.folder, provider:'Codex', title:'Disk Codex '+request.folder, updated:${now / 1000 - 600}},
          {id:'native'+folders.indexOf(request.folder), provider:'Claude Code', title:'Duplicate native session', updated:${now / 1000}},
        ]}), 10);
        if (request.op === 'skills') setTimeout(() => emit({kind:'skills', folder:request.folder, skills:[]}), 10);
        if (request.op === 'run') setTimeout(() => { emit({kind:'session', id:request.id, session:'new-'+request.id}); emit({kind:'output', id:request.id, text:'Mock reply'}); emit({kind:'done',id:request.id,error:''}); }, 30);
      }
      return null;
    }
  };
})()`;

const server = await createServer({configFile: resolve("vite.config.ts"), server:{host:"127.0.0.1",port:0}, logLevel:"error"});
await server.listen();
const profile = await mkdtemp(join(tmpdir(), "wmux-features-"));
const chrome = spawn(process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe", [
  "--headless=new", "--disable-gpu", "--in-process-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank",
], {windowsHide:true, stdio:["ignore","ignore","pipe","pipe","pipe"]});
try {
  let next = 1, buffer = "", stderr = "", sessionId;
  chrome.stderr.on("data", chunk => { stderr += chunk; });
  const pending = new Map();
  chrome.stdio[4].setEncoding("utf8");
  chrome.stdio[4].on("data", chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const value = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      const waiter = pending.get(value.id);
      if (!waiter) continue;
      clearTimeout(waiter.timeout); pending.delete(value.id);
      value.error ? waiter.reject(new Error(JSON.stringify(value.error))) : waiter.accept(value.result);
    }
  });
  const cdp = (method,params={}) => new Promise((accept,reject) => {
    const id=next++, timeout=setTimeout(()=>reject(new Error(`CDP timeout: ${method}\n${stderr.slice(-1000)}`)),20000);
    pending.set(id,{accept,reject,timeout});chrome.stdio[3].write(JSON.stringify({id,method,params,...(sessionId ? {sessionId} : {})})+'\0');
  });
  const {targetId} = await cdp("Target.createTarget", {url:"about:blank"});
  ({sessionId} = await cdp("Target.attachToTarget", {targetId,flatten:true}));
  const evaluate = async expression => {
    const result = await cdp("Runtime.evaluate", {expression:`(async()=>{const value=await (${expression}); try{return JSON.parse(JSON.stringify(value) ?? 'null')}catch{return null}})()`,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async (expression,label) => {
    const end=Date.now()+15000;
    while(Date.now()<end) {if(await evaluate(expression)) return;await new Promise(accept=>setTimeout(accept,100));}
    throw new Error(`Timeout: ${label}\n${await evaluate('document.body.innerText.slice(-2500)')}\n${await evaluate('JSON.stringify(__mock.errors)')}`);
  };
  const click = selector => evaluate(`(() => { const target = document.querySelector(${JSON.stringify(selector)}); if (!target) throw new Error("Missing target: " + ${JSON.stringify(selector)}); target.focus?.(); target.click(); })()`);
  const clickText = (selector,text) => evaluate(`(() => { const target = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e=>e.textContent.trim()===${JSON.stringify(text)}); if(!target) throw new Error("Missing target: " + ${JSON.stringify(selector)} + " exact text " + ${JSON.stringify(text)}); target.click(); })()`);
  const input = (selector,value) => evaluate(`(()=>{const el=Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el=>el.getClientRects().length);Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const home = '[aria-label="Home"]';
  const section = title => `${home} section[aria-label="Recent ${title}"]`;
  const goHome = async () => {await click('button[title="Home"]');await wait(`!!document.querySelector('${home}')`,"Home returns");};
  const sendText = async (selector,text) => {await input(selector,text);await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el=>el.getClientRects().length).focus()`);await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});};
  const runs = () => evaluate(`__mock.calls.filter(c=>c.command==='engine_send').map(c=>JSON.parse(c.args.line)).filter(c=>c.op==='run')`);
  await cdp("Page.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument",{source:mock});
  await cdp("Emulation.setDeviceMetricsOverride",{width:1600,height:1100,deviceScaleFactor:1,mobile:false});
  await cdp("Page.navigate",{url:server.resolvedUrls.local[0]});
  await wait(`!!document.querySelector('${home}') && !!document.querySelector('${section("chats")} li')`,"Home startup and recents");
  await wait(`JSON.parse(localStorage.getItem('wmux.layouts')).active===null`,"Home saved as active");

  const shortcut = async (key, code, ctrlKey = true, shiftKey = false) => evaluate(`(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); return (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)},code:${JSON.stringify(code)},ctrlKey:${ctrlKey},shiftKey:${shiftKey},bubbles:true,cancelable:true})); })()`);
  const palette = async query => {
    await shortcut('k','KeyK');
    await wait(`!!document.querySelector('[aria-label="Search commands"]')`, 'palette opens');
    await input('[aria-label="Search commands"]', query);
    await wait(`document.querySelector('[data-palette] [role="option"]')?.textContent.toLowerCase().includes(${JSON.stringify(query === 'thme' ? 'theme' : query.toLowerCase())})`, 'palette result');
  };
  const runFirst = async () => { await shortcut('Enter','Enter',false); await wait(`!document.querySelector('[data-palette]')`, 'palette closes'); };
  const detail = 'FULL ERROR BEGIN\n' + 'very-long-token-'.repeat(80) + '\nFULL ERROR END';
  await evaluate(`(() => { for(let i=0;i<6;i++) __mock.emit({kind:'agent_action', id:'failure'+i, ok:false, text:'Failure '+i+' '+${JSON.stringify(detail)}}); })()`);
  await wait(`JSON.parse(localStorage.getItem('wmux.notifications') ?? '[]').length===6`, 'six durable errors');
  await wait(`!document.querySelector('ol[aria-live] li')`, 'toasts expire');
  await click('button[aria-label="Notifications"]');
  await wait(`document.querySelectorAll('[aria-label="Notification history"] li').length===6`, 'all errors retained');
  assert.match(await evaluate(`document.querySelector('[aria-label="Notification history"]').textContent`), /FULL ERROR BEGIN/);
  assert.match(await evaluate(`document.querySelector('[aria-label="Notification history"]').textContent`), /FULL ERROR END/);
  await cdp('Page.reload');
  // Page.reload returns before the old document is gone, so wait for the new page's rail.
  await new Promise(resolve => setTimeout(resolve, 500));
  await wait(`!!document.querySelector('${home}') && !!document.querySelector('button[aria-label="Notifications"]')`, 'reload home');
  await click('button[aria-label="Notifications"]');
  await wait(`document.querySelectorAll('[aria-label="Notification history"] li').length===6`, 'history survives reload');
  await click('[aria-label="Notification history"] button[aria-label="Dismiss Agent setting failed"]');
  await wait(`JSON.parse(localStorage.getItem('wmux.notifications')).length===5`, 'dismiss saved');
  console.log('PASS six complete errors survive expiry/reload; explicit dismissal persists');

  await palette('thme');
  await runFirst();
  const recent = await evaluate(`JSON.parse(localStorage.getItem('wmux.recentCommands'))[0]`);
  await shortcut('k','KeyK');
  await wait(`document.querySelector('[data-palette] [role="option"]')?.id.includes(${JSON.stringify(recent)})`, 'recent first');
  await shortcut('Escape','Escape',false);
  await wait(`!document.querySelector('[data-palette]')`, 'palette dismissed');
  console.log('PASS fuzzy palette and recent command ranking');

  await palette('Customize layout'); await runFirst();
  await wait(`!!document.querySelector('[aria-label="View preset name"]')`, 'layout dialog');
  await input('[aria-label="View preset name"]','Review');
  await clickText('[role="dialog"] button','Save current view');
  await clickText('[role="dialog"] button','Icon bar');
  await input('[aria-label="View preset name"]','Terminal');
  await clickText('[role="dialog"] button','Save current view');
  await click('[aria-label="Apply Review"]');
  await wait(`JSON.parse(localStorage.getItem('wmux.view')).icons===true`, 'first preset applied');
  await click('[aria-label="Apply Terminal"]');
  await wait(`JSON.parse(localStorage.getItem('wmux.view')).icons===false`, 'second preset applied');
  await clickText('[role="dialog"] button','Done');
  const layouts = await evaluate(`JSON.parse(localStorage.getItem('wmux.layouts')).workspaces.map(w=>w.root)`);
  await cdp('Page.reload'); await new Promise(resolve => setTimeout(resolve, 500)); await wait(`!!document.querySelector('${home}') && !!document.querySelector('button[aria-label="Notifications"]')`, 'reload presets');
  await palette('Customize layout'); await runFirst();
  await wait(`!!document.querySelector('[aria-label="Apply Review"]')`, 'presets restored');
  await click('[aria-label="Apply Review"]');
  await wait(`JSON.parse(localStorage.getItem('wmux.view')).icons===true`, 'preset applied after reload');
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('wmux.layouts')).workspaces.map(w=>w.root)`), layouts);
  await click('[aria-label="Delete Terminal"]');
  await wait(`JSON.parse(localStorage.getItem('wmux.viewPresets')).length===1`, 'delete preset saved');
  await clickText('[role="dialog"] button','Done');
  console.log('PASS named views save/apply/delete across reload without tab changes');

  await palette('Keyboard shortcuts'); await runFirst();
  await wait(`!!document.querySelector('[aria-label="Record shortcut for Command palette"]')`, 'keybindings page');
  await click('[aria-label="Record shortcut for Command palette"]');
  await shortcut('y','KeyY',true,true);
  await wait(`JSON.parse(localStorage.getItem('wmux.keybindings') ?? '{}').palette?.[0]==='Ctrl+Shift+Y'`, 'remap saved');
  await shortcut('k','KeyK');
  assert.equal(await evaluate(`!!document.querySelector('[data-palette]')`),false);
  await shortcut('y','KeyY',true,true);
  await wait(`!!document.querySelector('[data-palette]')`, 'remapped palette executes');
  await shortcut('Escape','Escape',false); await wait(`!document.querySelector('[data-palette]')`, 'close remapped palette');
  await click('[aria-label="Record shortcut for Close tab"]');
  await shortcut('y','KeyY',true,true);
  await wait(`document.body.textContent.includes('Already used by Command palette')`, 'conflict feedback');
  await shortcut('Escape','Escape',false);
  await cdp('Page.reload'); await new Promise(resolve => setTimeout(resolve, 500));
  await wait(`!!document.querySelector('${home}') && !!document.querySelector('button[aria-label="Notifications"]')`, 'reload keybindings');
  await shortcut('y','KeyY',true,true); await wait(`!!document.querySelector('[data-palette]')`, 'remap survives restart');
  await input('[aria-label="Search commands"]','Keyboard shortcuts'); await runFirst();
  await wait(`!!document.querySelector('[aria-label="Reset Command palette"]')`, 'return keybindings');
  await click('[aria-label="Reset Command palette"]');
  await shortcut('k','KeyK'); await wait(`!!document.querySelector('[data-palette]')`, 'default binding reset');
  await shortcut('Escape','Escape',false); await wait(`!document.querySelector('[data-palette]')`, 'close palette');
  console.log('PASS recorded binding executes, old binding stops, conflict feedback, reload persistence, reset');
  const screenshot=await cdp('Page.captureScreenshot',{format:'png'});
  assert.ok(screenshot.data.length>1000);
  assert.deepEqual(await evaluate('__mock.errors'), []);
  console.log('PASS completed UI screenshot; no browser errors');
} finally {
  chrome.kill(); await server.close();
  const target=resolve(profile),temporary=resolve(tmpdir());
  if(target.startsWith(temporary+"\\wmux-features-") || target.startsWith(temporary+"/wmux-features-")) await rm(target,{recursive:true,force:true,maxRetries:10,retryDelay:200}).catch(()=>{});
}
