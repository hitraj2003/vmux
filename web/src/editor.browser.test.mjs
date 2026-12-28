// Run from web/: node src/editor.browser.test.mjs. The file editor in the whole app over an in-memory folder.
import assert from "node:assert/strict";
import { openApp } from "./test-desktop.mjs";

const R = "C:\\Repo";
const MAIN = "import { total } from \"./util\";\n\nexport function price(count: number) {\n  return total(count);\n}\nconst wrong: number = \"x\";\n";
const LONG = `class Shop {\n  open() {\n${Array.from({ length: 120 }, (_, i) => `    const item${i} = ${i};`).join("\n")}\n  }\n}\nconst b10 = 1;\nconst b9 = 1;\nconst b2 = 1;\n`;
const app = await openApp({
  files: { [`${R}\\main.ts`]: MAIN, [`${R}\\util.ts`]: "// helpers\n\n\n\n\n\n\n\n\n\n\n\nexport function total(count: number) {\n  return count * 2;\n}\n", [`${R}\\tsconfig.json`]: "{\"compilerOptions\":{\"strict\":true}}",
    [`${R}\\long.ts`]: LONG, [`${R}\\a.json`]: "{\"b\":1,\"c\":[1,2]}", [`${R}\\tool.rs`]: "fn main() {\n    helper();   \n}\n\nfn helper() {}", [`${R}\\merge.txt`]: "top\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> branch\nend\n", [`${R}\\.editorconfig`]: "[*.rs]\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n" },
  extra: `mock.head = {"C:\\\\Repo\\\\main.ts": ${JSON.stringify(MAIN.replace("return total(count);", "return 1;"))}};
    mock.sent=[]; mock.answers.lsp_servers=()=>[{language:"rust",program:"rust-analyzer",found:true,install:"rustup component add rust-analyzer"}];
    mock.answers.lsp_start=({id})=>{mock.lsp=id;};
    mock.answers.lsp_send=({id,message})=>{const m=JSON.parse(message);mock.sent.push(m);const say=(o)=>setTimeout(()=>mock.emit("lsp-"+id,JSON.stringify({jsonrpc:"2.0",...o})),5);
      if(m.method==="initialize")say({id:m.id,result:{capabilities:{completionProvider:{triggerCharacters:[":"],resolveProvider:true},hoverProvider:true,definitionProvider:true,inlayHintProvider:true,workspaceSymbolProvider:true}}});
      if(m.method==="textDocument/inlayHint")say({id:m.id,result:[{position:{line:4,character:9},label:[{value:": unit"}],kind:1,paddingLeft:true}]});
      if(m.method==="workspace/symbol")say({id:m.id,result:[{name:"helper",kind:12,location:{uri:"file:///C:/Repo/tool.rs",range:{start:{line:4,character:3},end:{line:4,character:9}}}}]});
      if(m.method==="textDocument/didOpen")say({method:"textDocument/publishDiagnostics",params:{uri:m.params.textDocument.uri,diagnostics:[{range:{start:{line:1,character:4},end:{line:1,character:10}},severity:2,source:"rustc",code:"dead",message:"careful"}]}});
      if(m.method==="textDocument/completion")say({id:m.id,result:{isIncomplete:false,items:[{label:"println!",kind:3,insertTextFormat:2,insertText:"println!(\\"\${1:text}\\")$0"}]}});
      if(m.method==="completionItem/resolve")say({id:m.id,result:{...m.params,documentation:{kind:"markdown",value:"Prints a **line**."}}});
      if(m.method==="textDocument/definition")say({id:m.id,result:{uri:m.params.textDocument.uri,range:{start:{line:4,character:3},end:{line:4,character:9}}}});
    };`,
});
const { evaluate, wait, click, press, type, button } = app;
const ED = "([...document.querySelectorAll('.cm-editor')].find(e=>e.offsetParent))";
const text = () => evaluate(`${ED}.querySelector('.cm-content').cmTile.view.state.doc.toString()`);
const VIEW = `${ED}.querySelector('.cm-content').cmTile.view`;
const cursor = async (line, column = 1) => { await evaluate(`(()=>{const v=${VIEW},at=v.state.doc.line(${line}).from+${column}-1;v.dispatch({selection:{anchor:at},scrollIntoView:true});v.focus()})()`); };
const status = (part) => wait(`[...document.querySelectorAll('footer button')].some(e=>e.offsetParent&&e.textContent.includes(${JSON.stringify(part)}))`, `status shows ${part}`);
const open = async (name) => { await press("Ctrl+p"); await wait("document.activeElement?.getAttribute('aria-label')==='Go to file'", "go to file"); await type(name); await wait(`[...document.querySelectorAll('#goto-results [role=option]')][0]?.textContent.includes(${JSON.stringify(name.split(":")[0])})`, `${name} is found`);
  await press("Enter"); await wait(`${ED}&&[...document.querySelectorAll('[role=tab][aria-selected=true]')].some(t=>t.textContent.includes(${JSON.stringify(name.split(":")[0])}))`, `${name} opens`); await wait("!document.querySelector('[role=dialog]')", "dialog closes"); };
const tab = (name) => wait(`[...document.querySelectorAll('[role=tab][aria-selected=true]')].some(t=>t.textContent.includes(${JSON.stringify(name)}))`, `${name} is the open tab`);
try {
  // The file list is a sidebar, and opening a file does not move its rows, so a double click hits one file.
  const place = () => evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(app.row(`${R}\\util.ts`))}).getBoundingClientRect();return[Math.round(r.top),Math.round(r.width)]})()`);
  const before = await place();
  assert.ok(before[1] < 340, `tree is ${before[1]} px wide`);
  await click(app.row(`${R}\\util.ts`), { count: 2 }); await wait("[...document.querySelectorAll('[role=tab][aria-selected=true]')].some(t=>t.textContent.includes('util.ts'))", "double click opens the file");
  assert.deepEqual(await place(), before);
  await open("main.ts");
  await status("1 error"); await status("Spaces: 2"); await status("LF");
  await wait(`!!${ED}.querySelector('.cm-change-mod')`, "changed line is marked");
  await click(`(${ED}.querySelector('.cm-change-mod'))`);
  await wait("document.querySelector('.cm-old-lines')?.textContent.includes('return 1;')", "old text shows");
  await app.screenshot("editor-change");
  await click(button("Revert"));
  assert.match(await text(), /return 1;/);
  await press("Ctrl+z");
  assert.equal(await text(), MAIN);
  console.log("PASS status line, git marks, revert");

  // Definition in another file, then back.
  await cursor(4, 11); await press("F12");
  await tab("util.ts"); await status("Ln 13");
  await press("Alt+ArrowLeft"); await tab("main.ts"); await status("Ln 4");
  await press("Alt+ArrowRight"); await tab("util.ts");
  await press("Alt+ArrowLeft"); await tab("main.ts");
  await cursor(4, 11); await press("Shift+F12");
  await wait("document.querySelector('section[aria-label=references]')?.innerText.includes('util.ts')", "references by file");
  await press("Escape");
  console.log("PASS definition, back and forward, references");

  // Names and types in the text, which are not part of it.
  await wait(`${ED}.querySelector('.cm-hint')`, "hints in the text");
  assert.equal(await text(), MAIN);
  await app.screenshot("editor-hints");

  // Problems of the whole folder, by file.
  await press("Ctrl+Shift+m"); await click(button("Whole folder"));
  await wait("document.querySelector('section[aria-label=problems]')?.innerText.includes('main.ts')&&!document.querySelector('section[aria-label=problems] [role=status]')", "folder is checked");
  await app.screenshot("editor-folder-problems");
  await click(button("This file")); await press("Ctrl+Shift+m");
  await click(`${ED}.querySelector('.cm-content')`);

  // A name in another file of the folder.
  await press("Ctrl+Alt+o"); await wait("document.activeElement?.getAttribute('aria-label')==='Go to symbol in folder'", "folder symbols"); await type("tota");
  await wait("[...document.querySelectorAll('#pick-list [role=option]')].some(e=>e.textContent.includes('util.ts:13'))", "symbol of another file");
  await app.screenshot("editor-folder-symbols");
  await press("Enter"); await tab("util.ts"); await status("Ln 13"); await wait("!document.querySelector('[role=dialog]')", "dialog closes");
  await open("main.ts");
  console.log("PASS hints, folder problems, folder symbols");

  // Suggestions add the missing import.
  await cursor(2); await type("tot");
  await wait("[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(e=>e.textContent.includes('total'))", "suggestions");
  await press("Escape"); await press("Ctrl+z");
  await cursor(1); await press("Ctrl+Shift+o");
  await wait("[...document.querySelectorAll('#pick-list [role=option]')].some(e=>e.textContent.includes('price'))", "symbols");
  await wait("document.activeElement?.getAttribute('role')==='combobox'", "symbol box has the focus"); await type("price"); await press("Enter"); await status("Ln 3"); await wait("!document.querySelector('[role=dialog]')", "dialog closes");
  await press("Ctrl+g"); await wait("document.activeElement?.getAttribute('role')==='combobox'"); await type("6"); await press("Enter"); await status("Ln 6");
  await open("util.ts:14"); await status("Ln 14");
  await open("main.ts");
  console.log("PASS suggestions, symbols, lines");

  // Search boxes are already empty when they get the focus, so fast typing never adds to the last search.
  await evaluate("(window.seen=[],document.addEventListener('focusin',(e)=>{if(e.target.matches('input[role=combobox]'))seen.push(e.target.value)},true),1)");
  for (const key of ["Ctrl+p", "Ctrl+Shift+p"]) for (let i = 0; i < 2; i++) {
    await press(key); await wait("document.activeElement?.matches('input[role=combobox]')", `${key} opens`);
    await wait("document.activeElement.value===''"); await type("main"); await wait("document.activeElement.value==='main'"); await press("Escape"); await wait("!document.querySelector('[role=dialog]')", "dialog closes");
  }
  assert.deepEqual(await evaluate("seen.filter(Boolean)"), []);
  console.log("PASS search boxes open empty");

  // The agent gets a reference to the lines.
  await evaluate(`(()=>{const v=${VIEW};v.dispatch({selection:{anchor:v.state.doc.line(3).from,head:v.state.doc.line(5).to}});v.focus()})()`);
  await press("Ctrl+l");
  await wait("[...document.querySelectorAll('textarea')].some(e=>e.value.includes('@main.ts lines 3-5'))", "selection is in the chat");
  await open("main.ts");
  await click(`(${ED}.querySelector('.cm-line'))`, { button: "right" });
  await wait("document.querySelector('[role=menu]')?.innerText.includes('Go to Definition')", "right-click menu");
  await app.screenshot("editor-menu"); await press("Escape");
  console.log("PASS chat reference, menu");

  // Formatting.
  await open("a.json"); await press("Shift+Alt+f");
  await wait(`${ED}.innerText.includes('"b": 1')`, "JSON is formatted");
  assert.equal(await text(), "{ \"b\": 1, \"c\": [1, 2] }\n");
  await press("Ctrl+s"); await wait("mock.files['C:\\\\Repo\\\\a.json'].includes('\"b\": 1')", "saved");

  // Conflicts.
  await open("merge.txt"); await wait("!!document.querySelector('.cm-conflict-bar')", "conflict buttons");
  await app.screenshot("editor-conflict");
  await click(button("Keep both")); assert.equal(await text(), "top\nmine\ntheirs\nend\n");
  console.log("PASS formatting, merge conflicts");

  // A language server starts only after a yes.
  await open("tool.rs"); await status("Start rust-analyzer");
  assert.equal(await evaluate("mock.calls.some(c=>c.command==='lsp_start')"), false);
  await click("([...document.querySelectorAll('footer button')].find(e=>e.offsetParent&&e.textContent==='Start rust-analyzer'))");
  await click(button("Start rust-analyzer in This Folder"));
  await status("1 warning");
  await cursor(2, 6); await press("F12"); await status("Ln 5");
  await wait(`${ED}.querySelector('.cm-hint')?.textContent===': unit'`, "server hint");
  await press("Ctrl+Alt+o"); await wait("document.activeElement?.getAttribute('aria-label')==='Go to symbol in folder'"); await type("help");
  await wait("[...document.querySelectorAll('#pick-list [role=option]')].some(e=>e.textContent.includes('tool.rs:5'))", "server symbol"); await press("Escape"); await wait("!document.querySelector('[role=dialog]')", "dialog closes");
  await cursor(4); await type("pri");
  await wait("[...document.querySelectorAll('.cm-tooltip-autocomplete li')].some(e=>e.textContent.includes('println!'))", "server suggestions");
  await wait("document.querySelector('.cm-completionInfo')?.textContent.includes('Prints a line.')", "server help text");
  await new Promise((done) => setTimeout(done, 150)); // The list ignores Enter for a moment after it opens.
  await press("Enter");
  await wait(`${ED}.innerText.includes('println!("text")')`, "snippet goes in");
  await press("Ctrl+s");
  await wait("mock.files['C:\\\\Repo\\\\tool.rs'].endsWith('fn helper() {}\\n')&&!/ +\\n/.test(mock.files['C:\\\\Repo\\\\tool.rs'])", "saved with .editorconfig rules");
  assert.ok(await evaluate("mock.sent.some(m=>m.method==='textDocument/didSave')"));
  console.log("PASS language server");

  // Find bar: count, options, replace.
  await open("long.ts");
  await cursor(1); await press("Ctrl+f"); await type("item1");
  const found = "document.querySelector('.cm-find-count')?.textContent";
  await wait(`${found}==='1 of 31'`, "matches are counted");
  await press("Enter"); await wait(`${found}==='2 of 31'`, "Enter goes to the next");
  await press("Shift+Enter"); await wait(`${found}==='1 of 31'`, "Shift+Enter goes back");
  await press("Alt+w"); await wait(`${found}==='1 of 1'`, "whole words");
  await press("Alt+w"); await press("Alt+r"); await press("Ctrl+a"); await type("item(1");
  await wait(`${found}==='Not a valid expression'`, "a broken expression says so");
  await press("Ctrl+a"); await type("item1\\d$"); await wait(`${found}==='No results'`, "no results");
  await press("Alt+r"); await press("Ctrl+a"); await type("item119");
  await press("Ctrl+h"); await wait("document.activeElement?.getAttribute('aria-label')==='Replace'", "Ctrl+H goes to replace");
  await type("last"); await wait(`${found}==='1 of 1'`, "one left"); await app.screenshot("editor-find");
  await press("Enter"); assert.match(await text(), /const last = 119;/);
  await press("Escape"); await wait("!document.querySelector('.cm-find')", "Escape closes the bar");
  console.log("PASS find and replace bar");

  // Sticky scroll and the symbol in the path.
  await cursor(60, 8); await wait(`${ED}.querySelectorAll('.cm-sticky-line').length===2`, "two blocks stay in view");
  assert.deepEqual(await evaluate(`[...${ED}.querySelectorAll('.cm-sticky-text')].map(e=>e.textContent)`), ["class Shop {", "  open() {"]);
  const crumb = "[...document.querySelectorAll('nav[aria-label=\"File path\"]')].find(e=>e.offsetParent)?.textContent";
  await wait(`${crumb}?.endsWith('long.tsShopopen')`, "the path ends with the symbols");
  await app.screenshot("editor-sticky");
  // Moving up never leaves the cursor under the pinned lines.
  for (let i = 0; i < 30; i++) await press("ArrowUp");
  assert.ok(await evaluate(`(()=>{const v=${VIEW},s=v.dom.querySelector('.cm-sticky').getBoundingClientRect();return v.coordsAtPos(v.state.selection.main.head).top>=s.bottom-1})()`), "the cursor stays visible");
  await click(`(${ED}.querySelectorAll('.cm-sticky-line')[1])`); await status("Ln 2, Col 1");

  // Growing the selection, and commands for lines.
  const picked = () => evaluate(`${VIEW}.state.sliceDoc(${VIEW}.state.selection.main.from,${VIEW}.state.selection.main.to)`);
  await cursor(60, 13); await press("Shift+Alt+ArrowRight"); assert.equal(await picked(), "item57");
  await press("Shift+Alt+ArrowRight"); assert.equal(await picked(), "const item57 = 57;");
  await press("Shift+Alt+ArrowLeft"); assert.equal(await picked(), "item57");
  await press("Shift+Alt+ArrowLeft"); assert.equal(await picked(), "");
  const command = (name) => evaluate(`window.dispatchEvent(new CustomEvent('wmux:editor-command',{detail:{command:${JSON.stringify(name)}}}))`);
  await evaluate(`(()=>{const v=${VIEW};v.dispatch({selection:{anchor:v.state.doc.line(125).from,head:v.state.doc.length}});v.focus()})()`);
  await command("sort-lines"); assert.match(await text(), /const b2 = 1;\nconst b9 = 1;\nconst b10 = 1;\n$/);
  await cursor(125, 8); await command("uppercase"); assert.match(await text(), /const B2 = 1;\n/);
  await command("join-lines"); assert.match(await text(), /const B2 = 1; const b9 = 1;\n/);
  console.log("PASS sticky scroll, symbol path, selection and line commands");

  // Changed on disk while edited: the difference shows, line by line.
  await evaluate("mock.files['C:\\\\Repo\\\\long.ts']='class Other {\\n'+mock.files['C:\\\\Repo\\\\long.ts'].split('\\n').slice(1).join('\\n'),mock.changed('C:\\\\Repo\\\\long.ts')");
  await click(button("Compare")); await wait("document.querySelector('[role=dialog]')?.innerText.includes('class Other {')&&/unchanged lines/.test(document.querySelector('[role=dialog]').innerText)", "the difference shows");
  await app.screenshot("editor-compare");
  await click("([...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent==='Close'))"); await wait("!document.querySelector('[role=dialog]')", "the comparison closes");
  await click(button("Overwrite")); await wait("[...document.querySelectorAll('[role=dialog] button')].some(b=>b.textContent==='Overwrite')", "asks first");
  // Nothing of the editor shines through a dialog.
  assert.ok(await evaluate("[...document.querySelectorAll('.cm-sticky,.cm-panels')].every(e=>Number(getComputedStyle(e).zIndex)<50)"));
  await click("([...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent==='Overwrite'))");
  await wait("mock.files['C:\\\\Repo\\\\long.ts'].startsWith('class Shop {')", "overwritten");
  console.log("PASS compare with disk");

  // Deleted while open.
  await open("a.json"); await evaluate("delete mock.files['C:\\\\Repo\\\\a.json'],mock.changed('C:\\\\Repo\\\\a.json')");
  await wait("document.body.innerText.includes('deleted or moved on disk')", "missing file is explained");
  await click(button("Save it again")); await wait("'C:\\\\Repo\\\\a.json' in mock.files", "file is back");

  // Ctrl+D selects the next match in a file; it splits the pane only outside the editor.
  await open("util.ts"); await cursor(13, 17); const splits = await evaluate("document.querySelectorAll('.pane-split').length"); await press("Ctrl+d"); await press("Ctrl+d");
  assert.equal(await evaluate("document.querySelectorAll('.pane-split').length"), splits);
  assert.equal(await evaluate(`${VIEW}.state.sliceDoc(${VIEW}.state.selection.main.from,${VIEW}.state.selection.main.to)`), "total");

  // "@" in the chat box finds files.
  const box = "[...document.querySelectorAll('textarea[aria-label=Message]')].find(e=>e.offsetParent)";
  await click("([...document.querySelectorAll('[role=tab]')].find(t=>t.textContent.includes('New task')))");
  await click(`(${box})`); await press("Ctrl+a"); await press("Delete"); await type("Look at @uti");
  await wait("document.querySelector('[role=listbox][aria-label=Files] [role=option]')?.textContent.includes('util.ts')", "files after @");
  await app.screenshot("chat-files");
  await press("Enter"); assert.equal(await evaluate(`${box}.value`), "Look at @util.ts ");
  await wait("!document.querySelector('[role=listbox][aria-label=Files]')", "the list closes");
  console.log("PASS keys, files in the chat box");
  assert.deepEqual(await evaluate("mock.errors"), []);
  console.log("PASS deleted file; editor checks done");
} finally { await app.close(); }
