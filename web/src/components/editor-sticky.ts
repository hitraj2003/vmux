// Sticky scroll: the function, class or heading the top of the page is in stays visible above the text.
import { syntaxTree } from "@codemirror/language";
import { countColumn, type EditorState, type Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { highlightTree } from "@lezer/highlight";
import { colors } from "./editor-look";

const MOST = 5;
/** How far up to look for the start of a block. */
const FAR = 5000;
// Lines that close a block, continue one, or only comment have no block of their own.
const NOT_A_START = /^(?:[)\]}>]|\/\/|\/\*|\*(?!\s*\{)|#\s|--\s|<\/|end\b|else\b|elif\b|except\b|finally\b|catch\b|\{\s*$)/;

/** The lines whose blocks hold line `at`, outermost first. Blocks are read from the indentation, so it works in every language. */
export function blockStarts(doc: Text, at: number, tabSize: number, markdown = false): number[] {
  const found: number[] = [];
  const stop = Math.max(1, at - FAR);
  if (markdown) {
    let level = 7, fence = false;
    for (let n = at - 1; n >= stop && level > 1; n--) {
      const { text } = doc.line(n);
      if (/^\s*(```|~~~)/.test(text)) fence = !fence;
      const heading = fence ? null : /^(#{1,6})\s/.exec(text);
      if (heading && heading[1].length < level) { level = heading[1].length; found.unshift(n); }
    }
    return found;
  }
  const lead = (text: string) => countColumn(text, tabSize, text.search(/\S/));
  let n = at;
  while (n < doc.lines && !doc.line(n).text.trim()) n++;
  const first = doc.line(n).text;
  if (!first.trim()) return found;
  let depth = lead(first);
  // The line that closes a block is still in it.
  if (/^\s*[)\]}]/.test(first)) depth++;
  for (n = at - 1; n >= stop && depth > 0; n--) {
    const { text } = doc.line(n);
    if (!text.trim()) continue;
    const size = lead(text);
    if (size >= depth || NOT_A_START.test(text.trim())) continue;
    depth = size; found.unshift(n);
  }
  return found;
}

function coloured(state: EditorState, number: number) {
  const line = state.doc.line(number), end = Math.min(line.to, line.from + 400), dom = document.createElement("span");
  let at = line.from;
  const add = (to: number, style = "") => { if (to <= at) return; const part = document.createElement("span"); part.className = style; part.textContent = state.sliceDoc(at, to); dom.append(part); at = to; };
  highlightTree(syntaxTree(state), colors, (from, to, style) => { add(Math.min(end, Math.max(at, from))); add(Math.min(end, to), style); }, line.from, end);
  add(end);
  dom.className = "cm-sticky-text"; dom.style.tabSize = String(state.tabSize);
  return dom;
}

export const stickyScroll = (markdown: boolean) => {
  const plugin = ViewPlugin.fromClass(class {
    dom = document.createElement("div");
    height = 0;
    shown = "";
    constructor(readonly view: EditorView) {
      // The same lines are in the text, so a screen reader skips these.
      this.dom.className = "cm-sticky"; this.dom.setAttribute("aria-hidden", "true"); this.dom.hidden = true;
      this.dom.onmousedown = (e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>("[data-line]");
        if (!row) return;
        e.preventDefault();
        const at = view.state.doc.line(Math.min(view.state.doc.lines, Number(row.dataset.line))).from;
        view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "start" }) });
        view.focus();
      };
      view.dom.append(this.dom);
      view.scrollDOM.addEventListener("scroll", this.measure, { passive: true });
      this.measure();
    }
    measure = () => this.view.requestMeasure({
      key: this,
      read: (view) => {
        const { scrollDOM, contentDOM, state } = view, box = scrollDOM.getBoundingClientRect(), row = view.defaultLineHeight, down = box.top - view.documentTop;
        let lines: number[] = [];
        if (scrollDOM.scrollTop > 0 && box.height > row * 10) {
          // The lines under the pinned ones decide, so a block leaves when its last line goes under them.
          for (let count = 0; count <= MOST; count++) {
            const top = state.doc.lineAt(view.lineBlockAtHeight(Math.max(0, down + count * row)).from).number;
            const next = blockStarts(state.doc, top, state.tabSize, markdown).slice(0, MOST);
            if (next.length <= count) { lines = next; break; }
            lines = next.slice(0, count + 1);
          }
        }
        return { lines, row, top: scrollDOM.offsetTop, width: scrollDOM.clientWidth, gutter: contentDOM.getBoundingClientRect().left - box.left + scrollDOM.scrollLeft, left: scrollDOM.scrollLeft };
      },
      write: ({ lines, row, top, width, gutter, left }, view) => {
        this.height = lines.length * row;
        this.dom.hidden = !lines.length;
        this.dom.style.top = `${top}px`; this.dom.style.width = `${width}px`;
        const key = lines.map((n) => `${n}:${view.state.doc.line(n).text}`).join("\n") + syntaxTree(view.state).length;
        if (key !== this.shown) {
          this.shown = key;
          this.dom.replaceChildren(...lines.map((n) => {
            const el = document.createElement("div"), number = document.createElement("span");
            el.className = "cm-sticky-line"; el.dataset.line = String(n); el.title = "Go to this line";
            number.className = "cm-sticky-number"; number.textContent = String(n);
            el.append(number, coloured(view.state, n));
            return el;
          }));
        }
        for (const el of Array.from(this.dom.children) as HTMLElement[]) {
          el.style.height = el.style.lineHeight = `${row}px`;
          (el.firstChild as HTMLElement).style.width = `${gutter}px`; (el.lastChild as HTMLElement).style.textIndent = `${-left}px`;
        }
      },
    });
    update(update: ViewUpdate) { if (update.docChanged || update.geometryChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.measure(); }
    destroy() { this.view.scrollDOM.removeEventListener("scroll", this.measure); this.dom.remove(); }
  });
  // The cursor never hides behind the pinned lines.
  return [plugin, EditorView.scrollMargins.of((view) => ({ top: view.plugin(plugin)?.height ?? 0 }))];
};
