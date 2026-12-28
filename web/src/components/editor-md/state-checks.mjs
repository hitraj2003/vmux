// Run from web/: node src/components/editor-md/state-checks.mjs.
import {createServer} from 'vite';
import assert from 'node:assert/strict';

globalThis.window = {__TAURI_INTERNALS__: {transformCallback: () => 0, invoke: async command => command === 'list_files'
  ? ['z.txt', 'notes/Alpha.md', 'Beta.markdown', 'code.ts']
  : '# Alpha\n## Details\n```md\n# Not a heading\n```'}};
const server = await createServer({server: {middlewareMode: true}, appType: 'custom'});
try {
  const {EditorState, EditorSelection} = await import('@codemirror/state');
  const {EditorView, keymap} = await import('@codemirror/view');
  const {history, undo, indentWithTab} = await import('@codemirror/commands');
  const {markdown, markdownLanguage} = await import('@codemirror/lang-markdown');
  const {closeBrackets, insertBracket, CompletionContext} = await import('@codemirror/autocomplete');
  const {foldable} = await import('@codemirror/language');
  const {markdownWriting} = await server.ssrLoadModule('/src/components/editor-md/index.ts');
  let state;
  const view = {get state() {return state;}, dispatch(...specs) {state = specs[0]?.state || state.update(...specs).state;}};
  const setup = (text, from = text.length, to = from) => {
    state = EditorState.create({doc: text, selection: EditorSelection.range(from, to), extensions: [
      markdown({base: markdownLanguage, extensions: {remove: ['IndentedCode']}}), closeBrackets(), history(),
      EditorState.allowMultipleSelections.of(true), markdownWriting(() => 'C:/workspace', 'C:/workspace/test.md'),
    ]});
  };
  const command = key => {
    const binding = state.facet(keymap).flat().find(binding => binding.key === key);
    assert.ok(binding, key); assert.equal(binding.run(view), true);
  };
  const text = expected => assert.equal(state.doc.toString(), expected);
  const input = char => {
    const handled = state.facet(EditorView.inputHandler).some(handler => handler(view, state.selection.main.from, state.selection.main.to, char));
    if (handled) return;
    const bracket = insertBracket(state, char);
    if (bracket) state = bracket.state;
    else state = state.update(state.replaceSelection(char), {userEvent: 'input.type'}).state;
  };
  for (const [before, after] of [['- item', '- item\n- '], ['- [x] item', '- [x] item\n- [ ] '], ['1. item', '1. item\n2. ']]) {
    setup(before); command('Enter'); text(after); command('Enter'); text(before + '\n');
  }
  setup('1. one\n2. two', 6); command('Enter'); text('1. one\n2. \n3. two');
  console.log('PASS 1 list continuation, renumber, empty exit');
  setup('- one\n- two', 0, 11); indentWithTab.run(view); text('  - one\n  - two');
  indentWithTab.shift(view); text('- one\n- two');
  console.log('PASS 2 selected list indent/outdent');
  for (const [key, wrapped] of [['Mod-b', '**word**'], ['Mod-i', '_word_'], ['Mod-k', '[word]()'], ['Mod-Shift-x', '~~word~~']]) {
    setup('word', 0, 4); command(key); text(wrapped); command(key); text('word');
    setup(wrapped, 0, wrapped.length); command(key); text('word');
    setup('word', 0, 4); command(key); undo(view); text('word');
  }
  setup('- [ ] one\n- [x] two', 0, 19); command('Mod-Enter'); text('- [x] one\n- [ ] two');
  setup('one\ntwo', 0, 7); command('Mod-Enter'); text('- [ ] one\n- [ ] two');
  setup('- [ ] one\n- [ ] two', 0, 10); command('Mod-Enter'); text('- [x] one\n- [ ] two');
  setup('word'); state = state.update({selection: EditorSelection.create([EditorSelection.range(0, 1), EditorSelection.range(2, 4)])}).state;
  command('Mod-b'); text('**w**o**rd**'); command('Mod-b'); text('word');
  console.log('PASS 3 formatting/link/task toggles + undo');
  for (const [open, close] of [['**', '**'], ['`', '`'], ['[', ']'], ['(', ')']]) {
    setup(''); for (const char of open) input(char); text(open + close);
    for (const char of 'word' + close) input(char); text(open + 'word' + close);
    assert.equal(state.selection.main.head, state.doc.length);
  }
  setup('word'); input('*'); input('*'); text('word**');
  setup('```js\nconst x = '); input('*'); input('*'); text('```js\nconst x = **');
  console.log('PASS 5 pairs, closing skip, literal stars, fenced code');
  setup('[[');
  // Autocompletion configuration is private; inspect its configured override from the extension tree.
  const extensions = markdownWriting(() => 'C:/workspace', 'C:/workspace/test.md');
  const findSource = value => {
    if (Array.isArray(value)) {for (const child of value) {const found = findSource(child); if (found) return found;}}
    if (value?.value?.override) return value.value.override[0];
  };
  const complete = findSource(extensions);
  assert.equal(typeof complete, 'function');
  let result = await complete(new CompletionContext(state, state.doc.length, false));
  assert.deepEqual(result.options.map(option => option.label), ['Beta', 'notes/Alpha', 'code.ts', 'z.txt']);
  result.options[1].apply(view, result.options[1], result.from, state.doc.length); text('[[notes/Alpha]]');
  setup('[[notes/Alpha#');
  result = await complete(new CompletionContext(state, state.doc.length, false));
  assert.deepEqual(result.options.map(option => option.label), ['Alpha', 'Details']);
  result.options[1].apply(view, result.options[1], result.from, state.doc.length); text('[[notes/Alpha#Details]]');
  setup('[[Al');
  result = await complete(new CompletionContext(state, state.doc.length, false));
  assert.deepEqual(result.options.map(option => option.label), ['notes/Alpha']);
  setup('[[]]', 2);
  result = await complete(new CompletionContext(state, 2, false));
  result.options[1].apply(view, result.options[1], result.from, 2); text('[[notes/Alpha]]');
  console.log('PASS 6 file and heading completion + insertion');
  setup('# Title\nbody\n## Child\nchild body\n# Next\nnext body', 0);
  assert.deepEqual(foldable(state, 0, 7), {from: 7, to: 32});
  console.log('PASS 7 heading fold range');
} finally {
  await server.close();
}
