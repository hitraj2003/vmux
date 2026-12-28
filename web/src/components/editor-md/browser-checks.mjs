// Run from web/: node src/components/editor-md/browser-checks.mjs [--baseline].
// Uses the installed Vite server and local Chrome; no extra test dependencies.
import {createServer} from 'vite';
import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import assert from 'node:assert/strict';

const baseline = process.argv.includes('--baseline');
const port = 5193, debugPort = 9233;
const server = await createServer({server: {host: '127.0.0.1', port, strictPort: true}});
await server.listen();
const profile = await mkdtemp(join(tmpdir(), 'wmux-editor-'));
assert.equal(dirname(resolve(profile)), resolve(tmpdir()));
assert.ok(basename(profile).startsWith('wmux-editor-'));
const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
], {stdio: 'ignore', windowsHide: true});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
const pending = new Map();
let id = 0, failed = 0;
try {
  let targets;
  for (let i = 0; i < 100; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json(); break; }
    catch { await pause(100); }
  }
  if (!targets) throw new Error('Chrome debugger did not start');
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {socket.onopen = resolve; socket.onerror = reject;});
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error))); else waiter.resolve(message.result);
    }
  };
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, {resolve, reject}); socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  const load = async (path = 'C:\\workspace\\test.md') => {
    await cdp('Page.navigate', {url: `http://127.0.0.1:${port}/src/components/editor-md/checks.html?path=${encodeURIComponent(path)}`});
    for (let i = 0; i < 200; i++) {
      if (await evaluate('!!window.testEditor && !!document.querySelector(".cm-content")')) return;
      await pause(50);
    }
    throw new Error('Editor did not mount');
  };
  const set = (text, from = text.length, to = from) => evaluate(`testEditor.set(${JSON.stringify(text)},${from},${to})`);
  const snapshot = () => evaluate('testEditor.snapshot()');
  const key = async (key, modifiers = 0, code = key) => {
    const virtualKey = {BracketLeft: 219, BracketRight: 221}[code] || (/^Key[A-Z]$/.test(code) ? code.charCodeAt(3) : 0);
    await cdp('Input.dispatchKeyEvent', {type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode: virtualKey,
      ...(key === 'Enter' && !modifiers ? {text: '\r'} : {})});
    await cdp('Input.dispatchKeyEvent', {type: 'keyUp', key, code, modifiers});
    await pause(25);
  };
  const type = async text => {
    for (const ch of text) {
      await cdp('Input.dispatchKeyEvent', {type: 'keyDown', key: ch, text: ch});
      await cdp('Input.dispatchKeyEvent', {type: 'keyUp', key: ch});
    }
    await pause(50);
  };
  const check = async (name, run) => {
    try { await run(); console.log(`PASS ${name}`); }
    catch (error) { failed++; console.log(`FAIL ${name}: ${error.message}`); }
  };
  const expectText = async expected => assert.equal((await snapshot()).text, expected);
  await load();
  await pause(500); // The Markdown language loads a moment after the editor shows.
  await check('1 bullet continuation + empty exit', async () => {
    await set('- item'); await key('Enter'); await expectText('- item\n- ');
    await key('Enter'); await expectText('- item\n');
  });
  await check('1 ordered continuation + following renumber', async () => {
    await set('1. one\n2. two', 6); await key('Enter'); await expectText('1. one\n2. \n3. two');
  });
  await check('1 checked task continuation + empty exit', async () => {
    await set('- [x] item'); await key('Enter'); await expectText('- [x] item\n- [ ] ');
    await key('Enter'); await expectText('- [x] item\n');
  });
  await check('2 Tab + Shift Tab selected items', async () => {
    await set('- one\n- two', 0, 11); await key('Tab'); await expectText('  - one\n  - two');
    await key('Tab', 8); await expectText('- one\n- two');
  });
  await check('3 bold toggle', async () => {
    await set('word', 0, 4); await key('b', 2, 'KeyB'); await expectText('**word**');
    await key('b', 2, 'KeyB'); await expectText('word');
  });
  await check('3 italic toggle', async () => {
    await set('word', 0, 4); await key('i', 2, 'KeyI'); await expectText('_word_');
    await key('i', 2, 'KeyI'); await expectText('word');
  });
  await check('3 link toggle', async () => {
    await set('word', 0, 4); await key('k', 2, 'KeyK'); await expectText('[word]()');
    await key('k', 2, 'KeyK'); await expectText('word');
  });
  await check('3 task toggle selected lines', async () => {
    await set('- [ ] one\n- [x] two', 0, 19); await key('Enter', 2); await expectText('- [x] one\n- [ ] two');
  });
  await check('3 strike toggle', async () => {
    await set('word', 0, 4); await key('X', 10, 'KeyX'); await expectText('~~word~~');
    await key('X', 10, 'KeyX'); await expectText('word');
  });
  await check('4 URL paste over selection', async () => {
    await set('word', 0, 4);
    await evaluate(`(() => { const data = new DataTransfer(); data.setData('text/plain', 'https://example.com');
      testEditor.view().contentDOM.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true})); })()`);
    await expectText('[word](https://example.com)');
  });
  for (const [open, close] of [['**', '**'], ['`', '`'], ['[', ']'], ['(', ')']]) {
    await check(`5 pair ${open} + skip close`, async () => {
      await set(''); await type(open); await expectText(open + close);
      await type('word' + close); await expectText(open + 'word' + close);
      assert.equal((await snapshot()).to, open.length + 4 + close.length);
    });
  }
  await check('6 wikilink completion markdown first', async () => {
    await set(''); await type('[['); await pause(700);
    const result = await snapshot();
    assert.ok(result.completions.length >= 4, JSON.stringify(result));
    assert.match(result.completions[0], /Alpha|Beta/);
    assert.match(result.completions[1], /Alpha|Beta/);
    await key('Enter'); await expectText('[[Beta]]');
  });
  await check('6 heading completion', async () => {
    await set('[[notes/Alpha'); await type('#'); await pause(700);
    assert.deepEqual((await snapshot()).completions, ['Alpha', 'Details']);
    await key('ArrowDown'); await key('Enter'); await expectText('[[notes/Alpha#Details]]');
  });
  await check('7 heading fold keys + gutter', async () => {
    await set('# Title\nbody\n## Child\nchild body\n# Next\nnext body', 0);
    await key('{', 10, 'BracketLeft'); assert.equal((await snapshot()).folds, 1);
    await key('}', 10, 'BracketRight'); assert.equal((await snapshot()).folds, 0);
    await pause(150);
    await evaluate(`(() => { const element = [...document.querySelectorAll('.cm-foldGutter .cm-gutterElement')].find(e => e.textContent.trim() === '⌄');
      if (!element) throw new Error(document.querySelector('.cm-foldGutter').outerHTML);
      element.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true})); })()`);
    assert.equal((await snapshot()).folds, 1);
  });
  await check('8 save + find + inline edit + undo + file links', async () => {
    await set('[word](other.md)', 1, 5); await key('s', 2, 'KeyS'); assert.equal((await snapshot()).saves, 1);
    await key('f', 2, 'KeyF'); assert.ok((await snapshot()).search); await key('Escape');
    await key('i', 1, 'KeyI'); assert.ok((await snapshot()).inline); await key('Escape');
    await evaluate(`window.openedFile = ''; window.addEventListener('wmux:open-file', e => window.openedFile = e.detail, {once: true});
      document.querySelector('[data-wmux-file-link]').dispatchEvent(new MouseEvent('click', {ctrlKey: true, bubbles: true, cancelable: true}))`);
    assert.equal(await evaluate('window.openedFile'), 'C:\\workspace\\other.md');
    await set('word', 0, 4); await key('b', 2, 'KeyB'); await key('z', 2, 'KeyZ'); await expectText('word');
  });
  await load('C:\\workspace\\test.js');
  await check('8 non-Markdown unchanged', async () => {
    await set('word', 0, 4); await key('b', 2, 'KeyB'); await expectText('word');
    await set(''); await type('**'); await expectText('**');
    await set('- item'); await key('Enter'); await expectText('- item\n');
  });
  console.log(`${baseline ? 'BASELINE' : 'FINAL'}: ${failed} failed`);
  if (!baseline && failed) process.exitCode = 1;
} finally {
  socket?.close(); chrome.kill(); await server.close();
  await pause(500);
  await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}).catch(() => {});
}
