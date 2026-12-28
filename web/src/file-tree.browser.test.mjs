// Run from web/: node src/file-tree.browser.test.mjs. The Files and Search views over an in-memory folder.
import assert from "node:assert/strict";
import { openApp } from "./test-desktop.mjs";

const R = "C:\\Repo";
const app = await openApp({ files: { [`${R}\\src\\main.ts`]: "export const answer = 42;\n", [`${R}\\src\\lib\\util.ts`]: "const answer = 1;\n", [`${R}\\readme.md`]: "# Repo\n", [`${R}\\zeta.txt`]: "z\n" },
  git: { [R]: { changes: [{ path: "src/main.ts", code: " M", added: 1, removed: 0 }] } } });
const { evaluate, wait, click, press, type, fill, button, row, drag } = app;
const files = () => evaluate("Object.keys(mock.files).sort()");
const has = (path) => wait(`!!document.querySelector(${JSON.stringify(row(path))})`, `${path} in the tree`);
const gone = (path) => wait(`!document.querySelector(${JSON.stringify(row(path))})`, `${path} gone from the tree`);
const tabs = () => evaluate("JSON.stringify([...document.querySelectorAll('[role=tab]')].map(t=>t.textContent))");
/** First line of the editor on screen; the other tabs stay mounted. */
const LINE = "([...document.querySelectorAll('.cm-line')].find(e=>e.offsetParent))";
const selected = (name) => wait(`[...document.querySelectorAll('[role=tab][aria-selected=true]')].some(t=>t.textContent.includes(${JSON.stringify(name)}))`, `${name} is the open tab`);
try {
  await wait("mock.calls.some(c=>c.command==='watch_folders'&&c.args.roots.length===1)", "folders are watched");
  await has(`${R}\\src`);
  // Keyboard: open a folder, walk into it, open a file.
  await click("[role=tree]");
  await press("Home"); await press("ArrowRight");
  await has(`${R}\\src\\main.ts`);
  await press("m"); await press("Enter");
  await wait("[...document.querySelectorAll('.cm-content')].find(e=>e.offsetParent)?.innerText.includes('answer = 42')", "file opens from the keyboard");
  console.log("PASS tree keyboard");

  // New file in the folder of the picked row, with folders in the name.
  await click(row(`${R}\\src`), { button: "right" });
  await click(button("New File…"));
  await wait("document.activeElement?.getAttribute('aria-label')==='File name'", "name box has the focus");
  await type("parts/new.ts"); await press("Enter");
  await wait("'C:\\\\Repo\\\\src\\\\parts\\\\new.ts' in mock.files", "file is created");
  await has(`${R}\\src\\parts\\new.ts`);
  await wait("[...document.querySelectorAll('[role=tab]')].some(t=>t.textContent.includes('new.ts'))", "new file opens");
  // A taken name keeps the box open with the reason.
  await click(button("New file"));
  await wait("document.activeElement?.getAttribute('aria-label')==='File name'");
  await type("new.ts"); await press("Enter");
  await wait("document.querySelector('[role=tree] [role=alert]')?.innerText.includes('already exists')", "taken name is explained");
  await press("Escape");
  console.log("PASS create");

  // Renaming keeps the tab and its unsaved text.
  await click(row(`${R}\\src\\main.ts`));
  await wait("[...document.querySelectorAll('.cm-content')].find(e=>e.offsetParent)?.innerText.includes('answer = 42')");
  await click(LINE); await press("End"); await type("// typed");
  await wait("Object.values(mock.backups).some(t=>t.includes('// typed'))", "unsaved text is backed up");
  await click(row(`${R}\\src\\main.ts`)); await press("F2");
  await wait("document.activeElement?.getAttribute('aria-label')?.startsWith('New name for')");
  assert.deepEqual(await evaluate("[document.activeElement.selectionStart,document.activeElement.selectionEnd]"), [0, 4], "the name is selected without its extension");
  await type("start"); await press("Enter");
  await has(`${R}\\src\\start.ts`); await gone(`${R}\\src\\main.ts`);
  await wait("[...document.querySelectorAll('[role=tab]')].some(t=>t.textContent.includes('start.ts'))", "tab follows the rename");
  await wait("[...document.querySelectorAll('.cm-content')].find(e=>e.offsetParent)?.innerText.includes('// typed')", "unsaved text follows the rename");
  await click(LINE); await press("Ctrl+s");
  await wait("mock.files['C:\\\\Repo\\\\src\\\\start.ts']?.includes('// typed')", "it saves under the new name");
  assert.ok(!(await files()).includes(`${R}\\src\\main.ts`));
  await wait("Object.keys(mock.backups).length===0", "saved files have no backup");
  console.log("PASS rename keeps unsaved text");

  // Cut and paste, then undo from the toast.
  await click(row(`${R}\\zeta.txt`)); await press("Ctrl+x");
  await click(row(`${R}\\src\\lib`)); await press("Ctrl+v");
  await wait("'C:\\\\Repo\\\\src\\\\lib\\\\zeta.txt' in mock.files", "moved by paste");
  await click(button("Undo"));
  await wait("'C:\\\\Repo\\\\zeta.txt' in mock.files", "move undone");
  await has(`${R}\\zeta.txt`);
  // Dragging a file onto a folder moves it.
  await drag(row(`${R}\\zeta.txt`), row(`${R}\\src`));
  await wait("'C:\\\\Repo\\\\src\\\\zeta.txt' in mock.files", "moved by drag");
  console.log("PASS move, undo, drag");

  // Several rows at once go to the Recycle Bin after a question.
  await click(row(`${R}\\src\\zeta.txt`)); await click(row(`${R}\\readme.md`), { modifiers: 2 });
  await press("Delete");
  await wait("document.querySelector('[role=dialog]')?.innerText.includes('Delete 2 items?')");
  await app.screenshot("vmux-files");
  await click(button("Move to Recycle Bin"));
  await gone(`${R}\\readme.md`);
  await wait("!document.querySelector('[role=dialog]')", "question closes");
  assert.deepEqual(await evaluate("mock.calls.find(c=>c.command==='trash_entries').args.paths.length"), 2);
  console.log("PASS delete");

  // An agent writes files: the tree, the open file and the git letters follow without a click.
  await click(row(`${R}\\src\\start.ts`)); await selected("start.ts");
  await evaluate("(()=>{mock.files['C:\\\\Repo\\\\agent.ts']='made';mock.files['C:\\\\Repo\\\\src\\\\start.ts']='written by an agent';mock.git['C:\\\\Repo'].changes=[{path:'agent.ts',code:'??',added:1,removed:0}];mock.changed('C:\\\\Repo\\\\agent.ts');mock.changed('C:\\\\Repo\\\\src\\\\start.ts')})()");
  await has(`${R}\\agent.ts`);
  await wait("[...document.querySelectorAll('.cm-content')].find(e=>e.offsetParent)?.innerText.includes('written by an agent')", "open file reloads");
  await wait(`document.querySelector(${JSON.stringify(row(`${R}\\agent.ts`))})?.textContent.endsWith('U')`, "git letter appears");
  console.log("PASS outside changes");

  // Closing a tab with unsaved text asks, and Don't save gives it up.
  await click(LINE); await press("End"); await type(" lost");
  await press("Ctrl+w");
  await wait("document.querySelector('[role=dialog]')?.innerText.includes('Save changes to start.ts?')", "close asks");
  await click(button("Don't save"));
  await wait("![...document.querySelectorAll('[role=tab]')].some(t=>t.textContent.includes('start.ts'))", "tab closes");
  assert.equal(await evaluate("mock.files['C:\\\\Repo\\\\src\\\\start.ts']"), "written by an agent");
  await wait("Object.keys(mock.backups).length===0", "given up text has no backup");
  console.log("PASS unsaved close");

  // Search, replace in all files, undo.
  await evaluate("(()=>{mock.files['C:\\\\Repo\\\\src\\\\lib\\\\util.ts']='const answer = 1;\\nanswer + answer;\\n';mock.files['C:\\\\Repo\\\\agent.ts']='answer'})()");
  await press("Ctrl+Shift+f");
  await fill("input[aria-label='Search in files']", "answer");
  await wait("document.body.innerText.includes('4 matches in 2 files')", "search counts");
  await click(button("Show replace"));
  await fill("input[aria-label='Replace with']", "reply");
  await wait("document.querySelector('[aria-label=\"Search results\"] ins')?.innerText==='reply'", "replace preview");
  await app.screenshot("vmux-search");
  await click(button("Replace all"));
  await wait("mock.files['C:\\\\Repo\\\\agent.ts']==='reply'", "replaced");
  const undo = "([...document.querySelectorAll('button')].filter(e=>e.textContent.trim()==='Undo'&&e.parentElement.innerText.includes('Replaced')).at(-1))";
  await wait(`!!${undo}`, "undo offered");
  await click(undo);
  await wait("mock.files['C:\\\\Repo\\\\agent.ts']==='answer'&&mock.files['C:\\\\Repo\\\\src\\\\lib\\\\util.ts'].includes('answer + answer')", "replace undone");
  console.log("PASS search and replace");
  assert.deepEqual(await evaluate("mock.errors"), [], await tabs());
} finally { await app.close(); }
