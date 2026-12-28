// Run: node src/home.browser.test.mjs. Chrome + mocked Tauri, no provider processes.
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
        if (request.op === 'auth_status') setTimeout(() => emit({kind:'auth', id:'', providers:[{provider:'Claude Code',installed:true,signed_in:false},{provider:'Codex',installed:true,signed_in:true}]}), 10);
        if (request.op === 'skills') setTimeout(() => emit({kind:'skills', folder:request.folder, skills:[]}), 10);
        if (request.op === 'run' && !state.holdTurns) setTimeout(() => { emit({kind:'session', id:request.id, session:'new-'+request.id}); emit({kind:'output', id:request.id, text:'Mock reply'}); emit({kind:'done',id:request.id,error:''}); }, 30);
        if (request.op === 'cancel') setTimeout(() => emit({kind:'done', id:request.id, error:'', stopped:true}), 30);
        if (request.op === 'attach') setTimeout(() => emit({kind:'attached', id:request.id, path:request.folder+'/.vmux/attachments/'+request.name, error:''}), 10);
        if (request.op === 'workers' && sessionStorage.workerFixture) setTimeout(() => {
          emit({...JSON.parse(sessionStorage.workerFixture),restored:true});
          emit({kind:'worker_log',worker:'worker-restart',text:${JSON.stringify("codex\nRestored worker reply\n")}});
          emit({kind:'worker_done',worker:'worker-restart',status:{status:'done',code:0}});
        }, 30);
      }
      return null;
    }
  };
})()`;

const server = await createServer({configFile: resolve("vite.config.ts"), server:{host:"127.0.0.1",port:0,hmr:false}, optimizeDeps:{include:["@tauri-apps/plugin-dialog"]}, logLevel:"error"});
await server.listen();
const profile = await mkdtemp(join(tmpdir(), "wmux-home-"));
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
    throw new Error(`Timeout: ${label}\n${await evaluate('document.body.innerText.slice(-2500)')}\n${JSON.stringify(await evaluate('({errors:__mock.errors,picks:__mock.picks,pickerCalls:__mock.calls.filter(call=>call.command.startsWith("plugin:dialog"))})'))}`);
  };
  const click = selector => evaluate(`(() => { const target = document.querySelector(${JSON.stringify(selector)}); if (!target) throw new Error("Missing target: " + ${JSON.stringify(selector)}); target.click(); })()`);
  const clickText = (selector,text) => evaluate(`(() => { const target = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e=>e.textContent.trim()===${JSON.stringify(text)}); if(!target) throw new Error("Missing target: " + ${JSON.stringify(selector)} + " exact text " + ${JSON.stringify(text)}); target.click(); })()`);
  const input = (selector,value) => evaluate(`(()=>{const el=Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el=>el.getClientRects().length);Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const home = 'div[aria-label="Home"]';
  const section = title => `${home} section[aria-label="Recent ${title}"]`;
  const goHome = async () => {await click('button[title="Home"]');await wait(`!!document.querySelector('${home}')`,"Home returns");};
  const sendText = async (selector,text) => {await input(selector,text);await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el=>el.getClientRects().length).focus()`);await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});};
  const runs = () => evaluate(`__mock.calls.filter(c=>c.command==='engine_send').map(c=>JSON.parse(c.args.line)).filter(c=>c.op==='run')`);
  await cdp("Page.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument",{source:mock});
  await cdp("Emulation.setDeviceMetricsOverride",{width:1600,height:1100,deviceScaleFactor:1,mobile:false});
  await cdp("Page.navigate",{url:server.resolvedUrls.local[0]});
  await wait(`!!document.querySelector('${home}') && !!document.querySelector('${section("chats")} li')`,"Home startup and recents");
  assert.equal(await evaluate(`import('/src/engine.ts').then(engine => engine.pickFolder())`), null);
  await wait(`JSON.parse(localStorage.getItem('wmux.layouts')).active===null`,"Home saved as active");
  for(const title of ["workspaces","chats","folders"]) assert.equal(await evaluate(`document.querySelectorAll('${section(title)} li').length`),5);
  assert.equal(await evaluate(`document.querySelectorAll('.cm-editor').length`),0);
  assert.equal(await evaluate(`__mock.calls.filter(c=>c.command==='read_text' && c.args.path?.endsWith('saved.ts')).length`),0);
  const initial = await evaluate(`JSON.parse(localStorage.getItem('wmux.layouts'))`);
  const codexFollowUp = await evaluate(`(async () => {
    const { followUp, nativeResume } = await import('/src/store.ts');
    const task = {
      permission: 'Ask for approval', sandbox: false,
      native: { provider: 'Codex', id: 'codex-existing', turns: 2 },
      conversation: [['User', 'Earlier question'], ['Codex', 'Earlier reply']],
    };
    return { resume: nativeResume(task, 'Codex'), prompt: followUp(task, 'Continue', [], 'Codex') };
  })()`);
  assert.deepEqual(codexFollowUp, { resume: { provider: "Codex", id: "codex-existing" }, prompt: "Continue" });
  // Claude Code sends a failure as its reply and as the error: the chat shows it once. Other text it wrote stays.
  const failures = await evaluate(`(async () => {
    const { reducer, newTask } = await import('/src/store.ts');
    const run = (text, error) => {
      const task = newTask({ id: 't', title: 't', folder: 'C:/x', model: 'Opus 5.5', permission: 'Ask for approval', showAgents: false });
      const state = { tasks: { t: task }, order: ['t'], selected: 't' };
      return reducer(state, { type: 'events', events: [{ id: 't', kind: 'output', text }, { id: 't', kind: 'done', error }] }).tasks.t.messages.map((m) => m.role + ': ' + m.text);
    };
    return [run('Session expired', 'Session expired\\n\\nSign in to Claude Code below, then try again.'), run('Half an answer', 'Session expired')];
  })()`);
  assert.deepEqual(failures, [["system: Session expired\n\nSign in to Claude Code below, then try again."], ["assistant: Half an answer", "system: Session expired"]]);
  assert.deepEqual(initial.workspaces[0].root.sizes,[.6,.4]);
  assert.equal(initial.workspaces[0].root.children[1].surfaces.some(s=>s.id==='file0'),true);
  assert.notEqual(initial.workspaces[0].root.children[1].active,'file0');
  assert.match(await evaluate(`document.querySelector('${section("workspaces")} li').innerText`),/2 folders, 0 agents running/);
  assert.equal(await evaluate(`document.querySelector('${home} button[aria-label="Task folder: Project2"]')?.title`),folders[1]);
  assert.match(await evaluate(`document.querySelector('${home}').innerText`),/local-branch/);
  assert.doesNotMatch(await evaluate(`document.querySelector('${home}').innerText`),/New folder/);
  console.log("PASS startup Home; five per list; named multi-folder workspaces; no mounted editors; saved tabs retained; last folder and local branch");

  // The mock engine does not list "Ask for approval", like an engine that has not answered yet.
  assert.deepEqual(await evaluate(`(()=>{const b=document.querySelector('${home} button[aria-label="Permissions: Ask for approval"]');return [b.textContent,!!b.querySelector('svg'),b.scrollWidth<=b.clientWidth]})()`),["",true,true]);
  console.log("PASS permission button stays an icon when the engine does not list the mode");

  const row = `${home} [data-sign-in="Claude Code"]`;
  await wait(`!!document.querySelector('${row}')`,"sign-in shown when a login is missing");
  assert.equal(await evaluate(`!!document.querySelector('${home} [data-sign-in="Codex"]')`),false);
  await clickText(`${row} button`,"Sign in to Claude");
  await wait(`document.querySelector('${row}').innerText.includes('Starting the sign-in')`,"sign-in progress");
  assert.ok(await evaluate(`__mock.calls.some(c=>c.command==='engine_send'&&c.args.line==='{"op":"login","provider":"Claude Code"}')`));
  const sent = (line) => evaluate(`__mock.calls.some(c=>c.command==='engine_send'&&c.args.line===${JSON.stringify(JSON.stringify(line))})`);
  await evaluate(`__mock.emit({kind:'login_link',id:'login:Claude Code',provider:'Claude Code',url:'https://claude.ai/oauth/test'})`);
  await wait(`document.querySelector('${row}').innerText.includes('Copy link')`,"sign-in link");
  await clickText(`${row} button`,"Open sign-in page");
  assert.ok(await sent({op:"login_open",provider:"Claude Code"}));
  await evaluate(`document.querySelector('${row} input').focus()`);
  await cdp("Input.insertText",{text:"abc#1"});
  await clickText(`${row} button`,"Submit code");
  assert.ok(await sent({op:"login_code",code:"abc#1",provider:"Claude Code"}));
  if (process.env.SIGN_IN_SHOT) (await import("node:fs")).writeFileSync(process.env.SIGN_IN_SHOT, Buffer.from((await cdp("Page.captureScreenshot",{format:"png"})).data,"base64"));
  await clickText(`${row} button`,"Cancel");
  assert.ok(await evaluate(`__mock.calls.some(c=>c.command==='engine_send'&&c.args.line==='{"op":"cancel","id":"login:Claude Code"}')`));
  await evaluate(`__mock.emit({kind:'login',id:'login:Claude Code',provider:'Claude Code',error:'Sign-in failed here.',stopped:false})`);
  await wait(`document.querySelector('${row} [role="alert"]')?.textContent==='Sign-in failed here.'`,"sign-in error");
  await clickText(`${row} button`,"Sign in to Claude");
  await evaluate(`__mock.emit({kind:'login',id:'login:Claude Code',provider:'Claude Code',error:'',stopped:false})`);
  await wait(`!document.querySelector('${row}')`,"sign-in row leaves after success");
  console.log("PASS sign-in row: progress, link, code, cancel, error, success");

  for(const [title,label] of [["workspaces","Workspace 3"],["chats","Vmux chat 3"],["folders","Project3"]]) {
    await click(`${section(title)} button[aria-label="Pin ${label}"]`);
    await wait(`document.querySelector('${section(title)} li').textContent.includes('${label}')`,"pin moves first");
  }
  await cdp("Page.reload");
  await wait(`!!document.querySelector('${home}')`,"Home after reload");
  for(const [title,label] of [["workspaces","Workspace 3"],["chats","Vmux chat 3"],["folders","Project3"]])
    await wait(`document.querySelector('${section(title)} li')?.textContent.includes('${label}')`,"pins persist");
  assert.equal((await evaluate(`JSON.parse(localStorage.getItem('wmux.pinned'))`)).length,3);
  console.log("PASS pin order persists across reload for all three lists");

  for(const [title,query,label] of [["workspaces","Workspace 7","Workspace 7"],["chats","Disk Codex","Disk Codex"],["folders","Project7","Project7"]]) {
    await click(`${home} button[aria-label="View all recent ${title}"]`);
    await wait(`!!document.querySelector('[aria-label="Search recent ${title}"]')`,"full search opens");
    assert.ok(await evaluate(`document.querySelectorAll('[role="dialog"] li').length>5`));
    await input(`[aria-label="Search recent ${title}"]`,query);
    await wait(`Array.from(document.querySelectorAll('[role="dialog"] li')).every(e=>e.textContent.includes('${label}'))`,"search filters full list");
    assert.ok(await evaluate(`document.querySelectorAll('[role="dialog"] li').length>0`));
    await input(`[aria-label="Search recent ${title}"]`,"no-match-xyz");
    await wait(`document.querySelector('[role="dialog"]').textContent.includes('No matches.')`,"search empty state");
    await clickText('[role="dialog"] button',"Close");
    await wait(`!document.querySelector('[role="dialog"]')`,"full list closes");
  }
  console.log("PASS all View all dialogs search beyond five rows and show empty results");

  await clickText(`${section("workspaces")} li button > span > span`,"Workspace 1");
  await wait(`!document.querySelector('${home}')`,"workspace opens");
  assert.ok(await evaluate(`document.body.innerText.includes('Previous reply')`));
  await sendText('.app-col.flex textarea[aria-label="Message"]',"Continue native chat");
  await wait(`__mock.calls.some(c=>c.command==='engine_send' && JSON.parse(c.args.line).prompt==='Continue native chat')`,"native follow-up runs");
  assert.equal((await runs()).at(-1).resume.id,"native0");
  await wait(`!document.querySelector('.app-col.flex button[aria-label="Stop"]')`,"mock turn done");
  await clickText('[role="tab"] span',"saved.ts");
  await wait(`document.querySelectorAll('.cm-editor').length===1`,"saved file mounts only after click");
  await goHome();
  await wait(`!document.querySelector('[role="dialog"]')`, "Home dialogs finish closing");
  console.log("PASS workspace restores chats; follow-up resumes same native backend session; editor mounts on click");

  for(const provider of ["Claude","Codex"]) {
    await click(`${home} button[aria-label="View all recent chats"]`);
    await input('[aria-label="Search recent chats"]',`Disk ${provider} ${folders[6]}`);
    await wait(`document.querySelector('[role="dialog"] li')?.textContent.includes(${JSON.stringify(`Disk ${provider} ${folders[6]}`)})`,"disk search result");
    await click('[role="dialog"] li button');
    await wait(`!document.querySelector('${home}')`,"disk session opens");
    const before=(await runs()).length;
    await sendText('.app-col.flex textarea[aria-label="Message"]',`Continue disk ${provider}`);
    await wait(`__mock.calls.filter(c=>c.command==='engine_send' && JSON.parse(c.args.line).op==='run').length>${before}`,"disk follow-up runs");
    assert.equal((await runs()).at(-1).resume.id,`${provider.toLowerCase()}-${folders[6]}`);
    await goHome();
  }
  console.log("PASS disk Claude Code and Codex chats resume original session ids");

  const before=(await runs()).length;
  await evaluate(`(() => {
    const composer=document.querySelector('${home} textarea').closest('.surface-raised');
    const picked=new DataTransfer(); picked.items.add(new File(['picked text'],'picked.txt'));
    const input=composer.querySelector('input[type=file]'); input.files=picked.files;
    input.dispatchEvent(new Event('change',{bubbles:true}));
    const dropped=new DataTransfer(); dropped.items.add(new File(['dropped text'],'dropped.txt'));
    composer.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dropped}));
  })()`);
  await wait(`document.querySelector('${home} [aria-label=Attachments]')?.innerText.includes('picked.txt') && document.querySelector('${home} [aria-label=Attachments]')?.innerText.includes('dropped.txt') && __mock.calls.filter(c=>c.command==='engine_send'&&JSON.parse(c.args.line).op==='attach').length===2`,"picked and dropped attachments");
  await evaluate("__mock.holdTurns = true");
  await sendText(`${home} textarea`,"Brand new Home session");
  await wait(`__mock.calls.filter(c=>c.command==='engine_send' && JSON.parse(c.args.line).op==='run').length>${before}`,"Home composer starts task");
  const started=(await runs()).at(-1);
  assert.equal(started.folder,folders[6]);
  assert.equal(started.resume,undefined);
  assert.match(started.prompt,/\.vmux\/attachments\/picked\.txt/);
  assert.match(started.prompt,/\.vmux\/attachments\/dropped\.txt/);
  assert.equal(await evaluate(`!!document.querySelector('${home}')`),false);
  const composer = 'textarea[placeholder="Message is queued until this turn ends."]';
  await wait(`!!document.querySelector(${JSON.stringify(composer)})`, "running composer");
  await sendText(composer,"First queued reply");
  await sendText(composer,"Second queued reply");
  const queued = `(JSON.parse(localStorage.getItem('wmux.tasks'))?.tasks[${JSON.stringify(started.id)}]?.queued ?? []).map(item=>item.text)`;
  await wait(`[...document.querySelectorAll('button')].some(button=>button.ariaLabel?.startsWith('Move "Second queued reply"'))`, "queue rendered");
  assert.deepEqual(await evaluate(`(() => { window.dispatchEvent(new Event("pagehide")); return ${queued}; })()`), ["First queued reply", "Second queued reply"]);
  await wait(`(${queued}).length===2`, "both replies queued");
  await evaluate(`[...document.querySelectorAll('button')].find(button=>button.ariaLabel?.startsWith('Move "Second queued reply"')).focus()`);
  await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"ArrowUp",code:"ArrowUp",windowsVirtualKeyCode:38});
  await wait(`(${queued})[0]==='Second queued reply'`, "keyboard queue reorder");
  await click('button[aria-label="Edit"]');
  await input('input[aria-label="Edit queued message"]',"Edited queued reply");
  await evaluate(`document.querySelector('input[aria-label="Edit queued message"]').focus()`);
  await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
  await wait(`(${queued})[0]==='Edited queued reply'`, "queued edit saved");
  await click('button[aria-label="Send now"]');
  await wait(`__mock.calls.some(call=>call.command==='engine_send' && JSON.parse(call.args.line).prompt?.endsWith('Edited queued reply'))`,"send now stopped the turn and sent the edited reply");
  await evaluate(`(() => { __mock.holdTurns=false; __mock.emit({kind:'done',id:${JSON.stringify(started.id)},error:'',stopped:true}); })()`);
  await wait(`JSON.parse(localStorage.getItem('wmux.tasks'))?.tasks[${JSON.stringify(started.id)}]?.status==='done'`,"queue task stopped");
  console.log("PASS queue reorder, edit, and Send now");
  await evaluate(`(() => {
    const id=${JSON.stringify(started.id)};
    __mock.emit({kind:'spent',id,input:10,cached:20,output:30});
    __mock.emit({kind:'spent',id,input:1,cached:2,output:3,cost:0.02});
  })()`);
  await wait(`[...document.querySelectorAll('[title]')].some(el=>el.title.includes('Spent in this task: 66 tokens'))`,"provider usage summed and shown");
  await goHome();
  await wait(`!document.querySelector('[role="dialog"]')`, "Home is ready for folder actions");
  await click(`${section("folders")} button[aria-label="Remove Project3 from recent"]`);
  await wait(`!document.querySelector('${section("folders")} button[aria-label="Remove Project3 from recent"]')`,"remove recent folder");
  await evaluate(`__mock.picks.push(${JSON.stringify('C:\\Added')})`);
  await clickText(`${section("folders")} button`,"Open folder");
  await wait(`JSON.parse(localStorage.getItem('wmux.layouts')).workspaces.some(w=>w.folders.some(path=>path.replaceAll(String.fromCharCode(92), '/')==='C:/Added'))`,"Add folder keeps workspace");
  await goHome();
  await evaluate(`__mock.picks.push(${JSON.stringify('C:\\Fresh')})`);
  await clickText(`${section("workspaces")} button`,"New workspace");
  await wait(`JSON.parse(localStorage.getItem('wmux.layouts')).workspaces.some(w=>w.folders.some(path=>path.replaceAll(String.fromCharCode(92), '/')==='C:/Fresh'))`,"New workspace action");
  await goHome();
  await clickText(`${section("workspaces")} li button > span > span`,"Workspace 7");
  const worker = {kind:"worker",worker:"worker-restart",meta:{provider:"codex",model:"Sol 6.2",cwd:folders[6],title:"Worker restart fixture",parentTask:"task6"},prompt:"Check the fixture"};
  await evaluate(`(() => { const worker=${JSON.stringify(worker)}; sessionStorage.workerFixture=JSON.stringify(worker); __mock.emit(worker); })()`);
  await wait(`document.querySelector('aside[aria-label="Delegated agents"]')?.innerText.includes('Worker restart fixture')`,"initial delegated worker sidebar");
  await wait(`JSON.parse(localStorage.getItem('wmux.agentSide'))?.workspace6?.ids.includes('worker-restart')`,"worker sidebar persisted");
  await cdp("Page.reload");
  await wait(`!!document.querySelector('${home}')`,"Home after restarting worker fixture");
  await clickText(`${section("workspaces")} li button > span > span`,"Workspace 7");
  await wait(`document.querySelector('aside[aria-label="Delegated agents"]')?.innerText.includes('Restored worker reply')`,"delegated worker transcript restored");
  assert.match(await evaluate(`document.querySelector('aside[aria-label="Delegated agents"]').innerText`),/delegated from Vmux chat 7/);
  await goHome();
  console.log("PASS delegated worker sidebar and transcript restore after reload");
  const screenshot=await cdp("Page.captureScreenshot",{format:"png"});
  assert.ok(screenshot.data.length>1000);
  const { checkAuditContrast } = await import("./audit-contrast.browser.mjs");
  await checkAuditContrast(evaluate, wait);
  assert.deepEqual(await evaluate('__mock.errors'),[]);
  console.log("PASS Home Enter starts fresh task in last-used folder; remove recent; Add folder; New workspace; screenshot; no browser errors");
} finally {
  chrome.kill(); await server.close();
  const target=resolve(profile),temporary=resolve(tmpdir());
  if(target.startsWith(temporary+"\\wmux-home-") || target.startsWith(temporary+"/wmux-home-")) await rm(target,{recursive:true,force:true,maxRetries:10,retryDelay:200}).catch(()=>{});
}
