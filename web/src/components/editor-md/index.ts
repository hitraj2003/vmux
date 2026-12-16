import { EditorSelection, Prec, StateEffect, StateField, type EditorState } from "@codemirror/state";
import { EditorView, keymap, type Command } from "@codemirror/view";
import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { insertNewlineContinueMarkupCommand, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { listFiles, readText } from "../../api";

const markdownFile = /\.(md|markdown|mdx)$/i;

function wrap(mark: string): Command {
  return (view) => {
    const { state } = view;
    if (state.readOnly) return true;
    view.dispatch(state.changeByRange((range) => {
      const text = state.sliceDoc(range.from, range.to), size = mark.length;
      if (state.sliceDoc(Math.max(0, range.from - size), range.from) === mark && state.sliceDoc(range.to, range.to + size) === mark) {
        return { changes: [{ from: range.from - size, to: range.from }, { from: range.to, to: range.to + size }],
          range: EditorSelection.range(range.anchor - size, range.head - size) };
      }
      if (text.length >= size * 2 && text.startsWith(mark) && text.endsWith(mark)) {
        return { changes: [{ from: range.from, to: range.from + size }, { from: range.to - size, to: range.to }],
          range: EditorSelection.range(range.from, range.to - size * 2) };
      }
      return { changes: { from: range.from, to: range.to, insert: mark + text + mark },
        range: EditorSelection.range(range.anchor + size, range.head + size) };
    }), { userEvent: "input.format", scrollIntoView: true });
    return true;
  };
}

const link: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return true;
  view.dispatch(state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const after = /^\]\([^\n)]*\)/.exec(state.sliceDoc(range.to, state.doc.lineAt(range.to).to));
    if (state.sliceDoc(Math.max(0, range.from - 1), range.from) === "[" && after) {
      return { changes: [{ from: range.from - 1, to: range.from }, { from: range.to, to: range.to + after[0].length }],
        range: EditorSelection.range(range.anchor - 1, range.head - 1) };
    }
    const whole = /^\[([^\n]*)\]\([^\n)]*\)$/.exec(text);
    if (whole) return { changes: { from: range.from, to: range.to, insert: whole[1] },
      range: EditorSelection.range(range.from, range.from + whole[1].length) };
    return { changes: { from: range.from, to: range.to, insert: `[${text}]()` },
      range: EditorSelection.range(range.anchor + 1, range.head + 1) };
  }), { userEvent: "input.format", scrollIntoView: true });
  return true;
};

const toggleTasks: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return true;
  const lines = new Set<number>();
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++) {
      if (n !== last || range.empty || range.to > state.doc.line(n).from) lines.add(n);
    }
  }
  const changes = [...lines].sort((a, b) => a - b).map((n) => {
    const line = state.doc.line(n);
    const task = /^(\s*(?:>\s*)*(?:[-+*]|\d+[.)])\s+)\[([ xX])\](?=\s|$)/.exec(line.text);
    if (task) return { from: line.from + task[1].length + 1, to: line.from + task[1].length + 2, insert: task[2] === " " ? "x" : " " };
    const bullet = /^(\s*(?:>\s*)*(?:[-+*]|\d+[.)])\s+)/.exec(line.text);
    const at = line.from + (bullet?.[1].length ?? /^\s*/.exec(line.text)![0].length);
    return { from: at, insert: bullet ? "[ ] " : "- [ ] " };
  });
  view.dispatch({ changes, userEvent: "input.format", scrollIntoView: true });
  return true;
};

function insideCode(state: EditorState, pos: number) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent!) {
    if (/^(InlineCode|CodeBlock|FencedCode|Escape)$/.test(node.name)) return true;
  }
  return false;
}

// Track only stars the editor inserted, so typing a literal star never skips user text.
const addStars = StateEffect.define<number[]>({ map: (positions, changes) => positions.map((pos) => changes.mapPos(pos, 1)) });
const skipStar = StateEffect.define<number>({ map: (pos, changes) => changes.mapPos(pos, 1) });
const stars = StateField.define<readonly number[]>({
  create: () => [],
  update: (value, transaction) => {
    let next = value.map((pos) => transaction.changes.mapPos(pos, 1))
      .filter((pos) => transaction.newDoc.sliceString(pos, pos + 1) === "*");
    for (const effect of transaction.effects) {
      if (effect.is(addStars)) next.push(...effect.value);
      if (effect.is(skipStar)) next = next.filter((pos) => pos !== effect.value);
    }
    return next;
  },
});

const pairBold = EditorView.inputHandler.of((view, _from, _to, text) => {
  const { state } = view;
  if (state.readOnly || text !== "*" || state.selection.ranges.some((range) => !range.empty)) return false;
  const actions = state.selection.ranges.map((range) => {
    const pos = range.from;
    if (state.field(stars).includes(pos)) return "skip";
    if (insideCode(state, pos) || state.sliceDoc(Math.max(0, pos - 1), pos) !== "*") return null;
    const before = state.sliceDoc(Math.max(0, pos - 2), pos - 1);
    const after = state.sliceDoc(pos, pos + 1);
    return (!before || /[\s([{>]/.test(before)) && (!after || /[\s)\]}.,!?]/.test(after)) ? "pair" : null;
  });
  if (actions.some((action) => !action)) return false;
  let index = 0;
  view.dispatch(state.changeByRange((range) => {
    if (actions[index++] === "skip") return { range: EditorSelection.cursor(range.from + 1), effects: skipStar.of(range.from) };
    return { changes: { from: range.from, insert: "***" }, range: EditorSelection.cursor(range.from + 1),
      effects: addStars.of([range.from + 1, range.from + 2]) };
  }), { userEvent: "input.type", scrollIntoView: true });
  return true;
});

function wikiSource(workspace: () => string, path: string) {
  let cache: { root: string; until: number; files: Promise<string[]> } | undefined;
  return async (context: CompletionContext) => {
    if (context.state.readOnly || insideCode(context.state, context.pos)) return null;
    const match = context.matchBefore(/\[\[[^\]\n]*/);
    if (!match) return null;
    const root = workspace();
    if (!root) return null;
    try {
      if (!cache || cache.root !== root || Date.now() > cache.until) {
        cache = { root, until: Date.now() + 15000, files: listFiles(root) };
      }
      const files = await cache.files;
      if (context.aborted) return null;
      const query = match.text.slice(2), hash = query.indexOf("#");
      let from = match.from + 2;
      let labels: string[];
      if (hash >= 0) {
        const name = query.slice(0, hash).replace(/\\/g, "/");
        const note = files.find((file) => markdownFile.test(file) && file.replace(/\\/g, "/").replace(markdownFile, "") === name);
        if (!note) return null;
        const absolute = root.replace(/[\\/]+$/, "") + "/" + note.replace(/\\/g, "/");
        const text = absolute.toLowerCase().replace(/\\/g, "/") === path.toLowerCase().replace(/\\/g, "/")
          ? context.state.doc.toString() : await readText(root, note);
        labels = [];
        markdownLanguage.parser.parse(text).iterate({ enter: (node) => {
          if (/^(ATX|Setext)Heading\d$/.test(node.name)) {
            const heading = text.slice(node.from, node.to).replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, "").replace(/\n[=-]+\s*$/, "").trim();
            if (heading && !labels.includes(heading)) labels.push(heading);
          }
        } });
        from += hash + 1;
      } else {
        labels = [...files].sort((a, b) => Number(markdownFile.test(b)) - Number(markdownFile.test(a)) || a.localeCompare(b))
          .map((file) => file.replace(/\\/g, "/").replace(markdownFile, ""));
      }
      return { from, ...(hash >= 0 ? { validFor: /^[^\]\n]*$/ } : {}), filter: hash >= 0,
        options: labels.filter((label) => hash >= 0 || label.toLowerCase().includes(query.toLowerCase())).map((label, index) => ({
          label, type: hash >= 0 ? "text" : "file", boost: -index,
          apply: (view: EditorView, _completion: unknown, start: number, end: number) => {
            if (view.state.readOnly) return;
            const closing = /^\]{1,2}/.exec(view.state.sliceDoc(end, end + 2))?.[0].length ?? 0;
            view.dispatch({ changes: { from: start, to: end + closing, insert: label + "]]" },
              selection: { anchor: start + label.length }, userEvent: "input.complete", scrollIntoView: true });
          },
        })) };
    } catch {
      cache = undefined;
      return null;
    }
  };
}

export function markdownWriting(workspace: () => string, path: string) {
  const commands = [
    { key: "Mod-b", run: wrap("**") }, { key: "Mod-i", run: wrap("_") }, { key: "Mod-k", run: link },
    { key: "Mod-Enter", run: toggleTasks }, { key: "Mod-Shift-x", run: wrap("~~") },
    { key: "Enter", run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) },
  ];
  return [
    Prec.highest(keymap.of(commands.map((binding) => ({ ...binding,
      run: (view) => view.state.readOnly || binding.run(view), stopPropagation: true })))),
    markdownLanguage.data.of({ closeBrackets: { brackets: ["(", "[", "{", "'", '"', "`"] } }),
    stars, Prec.high(pairBold), autocompletion({ override: [wikiSource(workspace, path)] }),
  ];
}
