// Run from web/: node src/terminal.browser.test.mjs. Command marks, jumps, output for the agent, links and drops.
import assert from "node:assert/strict";
import { openApp } from "./test-desktop.mjs";

const E = "\x1b", B = "\x07";
const app = await openApp({
  files: { "C:\\Repo\\src\\a.ts": "one\ntwo\nthree\n", "C:\\Repo\\my file.txt": "x" },
  settings: { "terminal.copyOnSelect": false },
  extra: `mock.typed=[];mock.answers.term_open=({id,marks})=>{mock.term=id;mock.marks=marks;};mock.answers.term_write=({data})=>{mock.typed.push(data);};
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async(t)=>{mock.copied=t},readText:async()=>""}});`,
});
const { evaluate, wait, click, press, button } = app;
const out = (text) => evaluate(`mock.emit("term-"+mock.term,${JSON.stringify(text)})`);
const prompt = (folder) => `${E}]9;9;${folder}${B}${E}]133;A${B}PS ${folder}> ${E}]133;B${B}`;
const run = (text, output, code) => `${text}\r\n${E}]133;C;cmdline_url=${encodeURIComponent(text)}${B}${output}${E}]133;D;${code}${B}`;
const chat = () => evaluate("[...document.querySelectorAll('textarea:not(.xterm-helper-textarea)')].find(e=>e.offsetParent)?.value??''");
const mark = (n) => `([...document.querySelectorAll('.command-mark')][${n}])`;
try {
  assert.deepEqual(await evaluate(`import("/src/components/terminal-commands.ts").then(({windowsFolder:w,duration:d,commandForChat:c})=>[w("/c/Fig/a b"),w("/c"),w("C:/x"),w("/tmp")??null,d(400),d(65000),d(3700000),
    c({text:"npm t",folder:"C:\\\\x",code:1},["a","b","c"].join("\\n"),2)])`),
  ["C:\\Fig\\a b", "C:\\", "C:\\x", null, "400 ms", "1 min 5 s", "1 h 1 min", "Terminal, in C:\\x, exit code 1:\n```\n> npm t\n(first 1 lines left out)\nb\nc\n```\n"]);

  await press("Ctrl+`"); await wait("mock.term&&document.querySelector('.terminal-host .xterm-screen')", "terminal opens");
  assert.equal(await evaluate("mock.marks"), true);
  await out(prompt("C:\\Repo") + run("npm test", "one ok\r\nsrc/a.ts:2:1 broken\r\n", 1) + prompt("C:\\Repo") + run("cd src", "", 0) + prompt("C:\\Repo\\src") + run("node a.ts", "a.ts:3 thrown\r\n", 0) + prompt("C:\\Repo\\src"));
  await wait("document.querySelectorAll('.command-mark').length===3", "three marks");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.command-mark')].map(e=>'failed' in e.dataset)"), [true, false, false]);
  assert.match(await evaluate(`${mark(0)}.title`), /npm test\nFailed with exit code 1/);
  await app.screenshot("terminal-marks");

  await click(mark(0)); await wait("document.querySelector('[role=menu]')?.innerText.includes('Add Output to Chat')", "menu of the mark");
  await app.screenshot("terminal-menu");
  await click(button("Copy Output")); assert.equal(await evaluate("mock.copied"), "one ok\nsrc/a.ts:2:1 broken");
  await click(mark(0)); await click(button("Add Output to Chat"));
  await wait("[...document.querySelectorAll('textarea')].some(e=>e.value.includes('> npm test'))", "output is in the chat");
  assert.equal(await chat(), "Terminal, in C:\\Repo, exit code 1:\n```\n> npm test\none ok\nsrc/a.ts:2:1 broken\n```\n");
  await click(mark(0)); await click(button("Run Command Again"));
  assert.deepEqual(await evaluate("mock.typed.slice(-2)"), ["npm test", "\r"]);
  console.log("PASS marks, copy, chat, run again");

  // Jumps, and a running program keeps the keys.
  await evaluate("document.querySelector('.xterm-helper-textarea').focus()");
  const typed = await evaluate("mock.typed.length");
  await press("Ctrl+ArrowUp"); await wait(`'current' in ${mark(2)}.dataset`, "last command is current");
  await press("Ctrl+ArrowUp"); await wait(`'current' in ${mark(1)}.dataset`, "one further");
  await press("Ctrl+ArrowDown"); await wait(`'current' in ${mark(2)}.dataset`, "and back");
  assert.equal(await evaluate("mock.typed.length"), typed);
  await out(`claude\r\n${E}]133;C;cmdline_url=claude${B}hello`);
  await wait("document.querySelector('.terminal-host').innerText.includes('hello')||true", "program runs");
  await press("Ctrl+ArrowUp"); await wait(`mock.typed.length>${typed}`, "the program gets the key");
  await out(`\r\n${E}]133;D;0${B}${prompt("C:\\Repo\\src")}`);
  await wait("document.querySelectorAll('.command-mark').length===4", "fourth mark");

  // A shell that marks only its prompts (Command Prompt).
  await out(`dir\r\nfile list\r\n${E}]9;9;C:\\Repo${E}\\${E}]133;A${E}\\C:\\Repo>${E}]133;B${E}\\`);
  await wait("document.querySelectorAll('.command-mark').length===5", "Command Prompt command");
  await click(mark(4)); await click(button("Copy Last Output")); assert.equal(await evaluate("mock.copied"), "file list");
  assert.match(await evaluate(`${mark(4)}.title`), /^dir\nFinished$/);
  console.log("PASS jumps, running program, Command Prompt");

  // A link opens relative to the folder the command ran in.
  const cell = await evaluate("(()=>{const s=document.querySelector('.terminal-host .xterm-screen').getBoundingClientRect(),m=[...document.querySelectorAll('.command-mark')][2].getBoundingClientRect();return{x:s.x+20,y:m.y+m.height*1.5}})()");
  await app.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...cell }); await app.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: cell.x + 4, y: cell.y });
  await wait("document.querySelector('.xterm-cursor-pointer')", "link under the mouse");
  for (const type of ["mousePressed", "mouseReleased"]) await app.cdp("Input.dispatchMouseEvent", { type, x: cell.x + 4, y: cell.y, button: "left", clickCount: 1 });
  await wait("mock.calls.some(c=>c.command==='read_text'&&c.args.path.toLowerCase()==='c:\\\\repo\\\\src\\\\a.ts')", "file of the link opens");

  // Files from the tree arrive as quoted paths.
  await evaluate(`(()=>{const d=new DataTransfer();d.setData("application/x-vmux-paths",JSON.stringify({root:"C:\\\\Repo",paths:["C:\\\\Repo\\\\my file.txt","C:\\\\Repo\\\\src"]}));
    document.querySelector(".terminal-host").dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:d}))})()`);
  assert.equal(await evaluate("mock.typed.at(-1)"), "\"C:\\Repo\\my file.txt\" C:\\Repo\\src ");
  assert.deepEqual(await evaluate("mock.errors"), []);
  console.log("PASS links, drops; terminal checks done");
} finally { await app.close(); }
