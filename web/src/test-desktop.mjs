// Runs the whole app in headless Chrome over an in-memory desktop: files, git and engine calls are all fake.
// Used by the *.browser.test.mjs files; not a test itself.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";

/** Runs in the page before the app. Paths are Windows paths; a folder exists when a file is in it or it was made. */
function desktop({ folders, files, settings, git, extra }) {
  localStorage.setItem("wmux.layouts", JSON.stringify({ active: "w", workspaces: [{ id: "w", folders, root: { type: "pane", id: "p", active: "start", surfaces: [{ id: "start", kind: "start" }] }, focused: "p" }] }));
  localStorage.setItem("wmux.view", JSON.stringify({ rail: false, icons: true }));
  const callbacks = new Map(), listeners = new Map(), made = new Set(), backups = {};
  let next = 1;
  const mock = window.mock = { files, git, made, backups, calls: [], errors: [], answers: {}, emit(name, payload) { for (const [id, event] of listeners) if (event === name) callbacks.get(id)?.({ payload }); } };
  addEventListener("error", (e) => mock.errors.push(e.message));
  addEventListener("unhandledrejection", (e) => mock.errors.push(String(e.reason)));
  const low = (p) => p.replaceAll("/", "\\").toLowerCase();
  const find = (p) => Object.keys(files).find((f) => low(f) === low(p));
  const isDir = (p) => [...made].some((d) => low(d) === low(p) || low(d).startsWith(`${low(p)}\\`)) || Object.keys(files).some((f) => low(f).startsWith(`${low(p)}\\`));
  const exists = (p) => !!find(p) || isDir(p);
  const parent = (p) => p.slice(0, p.lastIndexOf("\\")), base = (p) => p.slice(p.lastIndexOf("\\") + 1);
  const under = (p) => Object.keys(files).filter((f) => low(f) === low(p) || low(f).startsWith(`${low(p)}\\`));
  mock.changed = (path, more = {}) => { const root = folders.find((f) => low(path).startsWith(`${low(f)}\\`)) ?? folders[0]; mock.emit("files-changed", { root, paths: [path], many: false, git: false, ...more }); };
  const move = (from, to) => { for (const f of under(from)) { files[to + f.slice(from.length)] = files[f]; delete files[f]; } for (const d of [...made]) if (low(d) === low(from) || low(d).startsWith(`${low(from)}\\`)) { made.delete(d); made.add(to + d.slice(from.length)); } };
  const full = (root, p) => (/^[a-z]:/i.test(p) ? p : `${root}\\${p}`).replaceAll("/", "\\");
  const pattern = (q) => new RegExp((q.word ? "\\b" : "") + (q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) + (q.word ? "\\b" : ""), q.case ? "g" : "gi");
  const commands = {
    settings_read: ({ folder }) => (folder ? "{}" : JSON.stringify(mock.settings ?? settings)),
    settings_write: ({ folder, text }) => { if (!folder) mock.settings = JSON.parse(text); return ""; },
    list_dir: ({ path }) => {
      const names = new Map();
      for (const f of [...Object.keys(files), ...[...made].map((d) => `${d}\\`)]) if (low(f).startsWith(`${low(path)}\\`)) {
        const rest = f.slice(path.length + 1), name = rest.split("\\")[0];
        if (name) names.set(name, rest.includes("\\") || names.get(name));
      }
      return [...names].map(([name, dir]) => ({ name, path: `${path}\\${name}`, dir: !!dir })).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
    },
    list_files: ({ root }) => under(root).map((f) => f.slice(root.length + 1)),
    read_text: ({ root, path }) => { const f = find(full(root, path)); if (!f) throw "The system cannot find the file specified. (os error 2)"; return files[f]; },
    read_files: ({ root, paths, dirs = [] }) => ({
      files: paths.flatMap((path) => { const real = find(full(root, path)); return real ? [{ path, real, text: files[real] }] : []; }),
      dirs: dirs.filter((dir) => isDir(full(root, dir))).map((dir) => [dir, commands.list_dir({ path: full(root, dir) }).filter((e) => e.dir).map((e) => e.name)]),
    }),
    write_text: ({ root, path, text, expected }) => { const f = find(full(root, path)) ?? full(root, path); if (expected != null && files[f] !== expected) throw "File changed on disk. Reload or explicitly overwrite."; files[f] = text; },
    create_file: ({ root, path, text }) => { files[full(root, path)] ??= text; },
    create_entry: ({ parent: dir, name, dir: folder }) => { const at = `${dir}\\${name.replaceAll("/", "\\")}`; if (exists(at)) throw `${name} already exists here.`; if (folder) made.add(at); else files[at] = ""; return at; },
    move_entry: ({ from, to }) => { if (low(from) !== low(to) && exists(to)) throw `${base(to)} already exists there.`; move(from, to); return to; },
    copy_entry: ({ from, into }) => { const dir = into ?? parent(from), dot = base(from).lastIndexOf("."), stem = dot > 0 ? base(from).slice(0, dot) : base(from), ext = dot > 0 ? base(from).slice(dot) : ""; const to = [base(from), `${stem} copy${ext}`, `${stem} copy 2${ext}`].map((n) => `${dir}\\${n}`).find((p) => !exists(p)); for (const f of under(from)) files[to + f.slice(from.length)] = files[f]; return to; },
    trash_entries: ({ paths }) => { for (const p of paths) { under(p).forEach((f) => delete files[f]); made.delete(p); } },
    backup_write: ({ path, text }) => { if (text == null) delete backups[low(path)]; else backups[low(path)] = text; },
    backup_read: ({ path }) => backups[low(path)] ?? null,
    search_files: ({ root, query }) => {
      const found = [];
      let total = 0;
      for (const f of under(root)) {
        const matches = [];
        files[f].split(/\r?\n/).forEach((line, i) => { for (const m of line.matchAll(pattern(query))) { matches.push({ line: i + 1, column: m.index + 1, before: line.slice(0, m.index), text: m[0], after: line.slice(m.index + m[0].length), replaced: query.replace }); total++; } });
        if (matches.length && (!query.include || low(f).includes(low(query.include)))) found.push({ path: f.slice(root.length + 1), matches });
      }
      return { files: found, total, truncated: false };
    },
    replace_files: ({ root, query, paths }) => paths.map((path) => { const f = find(full(root, path)), before = files[f]; let count = 0; files[f] = before.replace(pattern(query), () => { count++; return query.replace; }); return { path, before, after: files[f], count }; }),
    git_status: ({ root }) => ({ repo: true, branch: "main", ahead: 0, behind: 0, changes: [], ...(git[root] ?? {}) }),
    git_show: ({ root, path }) => mock.head?.[full(root, path)] ?? "",
    git_branches: () => [], git_log: () => [], shell_profiles: () => [], editor_projects: () => [], lsp_servers: () => [], format_text: () => null, git_blame: () => null, launch_folder: () => "", settings_path: () => "",
    engine_send: ({ line }) => {
      const request = JSON.parse(line), send = (event) => setTimeout(() => mock.emit("engine", JSON.stringify(event)), 5);
      if (request.op === "meta") send({ kind: "meta", models: [{ name: "Opus 5.5", provider: "Claude" }], permissions: ["Ask for approval"] });
      if (request.op === "sessions") send({ kind: "sessions", folder: request.folder, sessions: [] });
      if (request.op === "skills") send({ kind: "skills", folder: request.folder, skills: [] });
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event, id) => listeners.delete(id) };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback(fn) { const id = next++; callbacks.set(id, fn); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args = {}) {
      mock.calls.push({ command, args });
      if (command === "plugin:event|listen") { listeners.set(args.handler, args.event); return args.handler; }
      if (mock.answers[command]) return mock.answers[command](args);
      return commands[command] ? commands[command](args) : null;
    },
  };
  if (extra) new Function("mock", extra)(mock);
}

const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, F1: 112, F2: 113, F3: 114, F5: 116, F8: 119, F12: 123, " ": 32 };

export async function openApp({ folders = ["C:\\Repo"], files = {}, settings = {}, git = {}, width = 1500, height = 950, extra = "" } = {}) {
  const server = await createServer({ configFile: resolve("vite.config.ts"), cacheDir: "node_modules/.vite-tests", server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await server.listen();
  const profile = await mkdtemp(join(tmpdir(), "vmux-check-"));
  const chrome = spawn(process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
    ["--headless=new", "--disable-gpu", "--in-process-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank"],
    { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const close = async () => { chrome.kill(); await server.close(); await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }).catch(() => {}); };
  try {
    let next = 0, buffer = "", sessionId, dragStarted;
    const pending = new Map();
    chrome.stdio[4].setEncoding("utf8");
    chrome.stdio[4].on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\0")) >= 0) {
        const data = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        if (data.method === "Input.dragIntercepted") dragStarted?.(data.params.data);
        const call = pending.get(data.id);
        if (!call) continue;
        clearTimeout(call.timer); pending.delete(data.id);
        data.error ? call.reject(new Error(JSON.stringify(data.error))) : call.resolve(data.result);
      }
    });
    const cdp = (method, params = {}) => new Promise((accept, reject) => {
      const id = ++next, timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 20000);
      pending.set(id, { resolve: accept, reject, timer }); chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
    const { targetId } = await cdp("Target.createTarget", { url: "about:blank" });
    ({ sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true }));
    const evaluate = async (expression) => {
      const result = await cdp("Runtime.evaluate", { expression: `(async()=>{const value=await (${expression});return value instanceof Node?true:value})()`, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(`${result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails)}\nin ${expression.slice(0, 300)}`);
      return result.result.value;
    };
    const screenshot = async (name) => { const shot = await cdp("Page.captureScreenshot", { format: "png" }), path = join(process.env.SHOTS ?? tmpdir(), `${name}.png`); await writeFile(path, Buffer.from(shot.data, "base64")); return path; };
    const wait = async (expression, label = expression, time = 10000) => {
      const end = Date.now() + time;
      while (Date.now() < end) { if (await evaluate(expression)) return; await new Promise((done) => setTimeout(done, 50)); }
      const path = await screenshot("vmux-failed");
      throw new Error(`Timeout: ${label}\n${(await evaluate("document.body.innerText")).slice(0, 2500)}\nfocus: ${await evaluate("document.activeElement?.outerHTML.slice(0, 160)")}\nerrors: ${await evaluate("JSON.stringify(mock.errors)")}\n${path}`);
    };
    const box = async (selector) => {
      const at = await evaluate(`(()=>{const e=typeof ${JSON.stringify(selector)}==='string'&&(${selector.startsWith("(") ? selector : `document.querySelector(${JSON.stringify(selector)})`});if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      if (!at) throw new Error(`Missing ${selector}`);
      return at;
    };
    /** Real mouse click. Selectors that start with "(" are JavaScript that returns the element. */
    const click = async (selector, { button = "left", count = 1, modifiers = 0 } = {}) => {
      const at = await box(selector);
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      for (let i = 1; i <= count; i++) { await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button, clickCount: i, modifiers }); await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button, clickCount: i, modifiers }); }
    };
    /** Real key press, like "Ctrl+Shift+F". */
    const press = async (stroke) => {
      const parts = stroke.split("+"), key = parts.pop() || "+", mods = (parts.includes("Alt") ? 1 : 0) | (parts.includes("Ctrl") ? 2 : 0) | (parts.includes("Shift") ? 8 : 0);
      const letter = /^[a-z]$/i.test(key), code = letter ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : ({ "`": "Backquote", "/": "Slash", ".": "Period", ",": "Comma", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", " ": "Space" })[key] ?? key;
      const shown = letter ? (parts.includes("Shift") ? key.toUpperCase() : key.toLowerCase()) : key;
      const text = !(mods & 3) && shown.length === 1 ? shown : key === "Enter" && !(mods & 3) ? "\r" : undefined;
      const event = { key: shown, code, modifiers: mods, windowsVirtualKeyCode: KEYS[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : undefined) };
      await cdp("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text ? { text } : {}) });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    };
    const type = (text) => cdp("Input.insertText", { text });
    const fill = async (selector, text) => { await click(selector); await press("Ctrl+a"); if (text) await type(text); else await press("Delete"); };
    const button = (text) => `([...document.querySelectorAll('button,[role=menuitem],[role=option]')].find(e=>e.offsetParent&&(e.textContent.trim()===${JSON.stringify(text)}||e.getAttribute('aria-label')===${JSON.stringify(text)}||e.querySelector('span')?.textContent.trim()===${JSON.stringify(text)})))`;
    /** Drags one element onto another. The page gets real drag events; Chrome's own drag loop is not used, it is unreliable without a window. */
    const drag = async (from, to, modifiers = 0) => {
      await cdp("Input.setInterceptDrags", { enabled: true });
      const got = new Promise((accept, reject) => { dragStarted = accept; setTimeout(() => reject(new Error(`No drag from ${from}`)), 5000); });
      got.catch(() => {});
      const start = await box(from);
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...start, button: "left", clickCount: 1 });
      for (const by of [4, 9, 15]) await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x + by, y: start.y, button: "left", buttons: 1 });
      const data = await got, end = await box(to);
      for (const kind of ["dragEnter", "dragOver", "dragOver", "drop"]) await cdp("Input.dispatchDragEvent", { type: kind, ...end, data, modifiers });
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...end, button: "left", clickCount: 1 });
      await cdp("Input.setInterceptDrags", { enabled: false });
    };
    const row = (path) => `[role=treeitem][data-key=${JSON.stringify(path.toLowerCase())}]`;
    await cdp("Page.enable");
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${desktop})(${JSON.stringify({ folders, files, settings: { theme: "minimal", mode: "light", "appearance.reduceMotion": true, ...settings }, git, extra })})` });
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp("Page.navigate", { url: server.resolvedUrls.local[0] });
    await wait("!!document.querySelector('div[aria-label=Home]')", "app start", 30000);
    await click("[aria-label='Recent workspaces'] li button");
    await wait("!!document.querySelector('[role=tree]')||!!document.querySelector('[aria-label^=Files]')", "workspace opens");
    return { cdp, evaluate, wait, click, press, type, fill, button, row, box, drag, screenshot, close };
  } catch (e) { await close(); throw e; }
}
