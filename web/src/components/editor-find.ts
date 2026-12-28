// The find and replace bar of the file editor: live match count, options, replace. Searching itself is CodeMirror's.
import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, search, selectMatches, setSearchQuery } from "@codemirror/search";
import { EditorView, runScopeHandlers, type Panel, type ViewUpdate } from "@codemirror/view";

/** Counting stops here; the number then ends with a plus. */
const MANY = 9999;
/** Editors that show the replace row, kept while the bar is closed. */
const replacing = new WeakMap<EditorView, boolean>();
const bars = new WeakMap<EditorView, (replace: boolean) => void>();

const icon = (...paths: string[]) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  for (const d of paths) { const path = document.createElementNS(svg.namespaceURI, "path"); path.setAttribute("d", d); svg.append(path); }
  return svg;
};
const button = (label: string, content: string | Node, run: () => void) => {
  const el = document.createElement("button");
  el.type = "button"; el.className = "cm-find-button"; el.title = label; el.setAttribute("aria-label", label);
  el.append(content); el.onclick = run;
  return el;
};
const input = (label: string) => {
  const el = document.createElement("input");
  el.className = "cm-find-input"; el.placeholder = label; el.setAttribute("aria-label", label); el.spellcheck = false; el.autocomplete = "off";
  return el;
};

/** How many matches there are, and which one is selected (0 for none). */
export function countMatches(view: EditorView, query: SearchQuery) {
  const { main } = view.state.selection;
  let total = 0, at = 0;
  const cursor = query.getCursor(view.state);
  for (let next = cursor.next(); !next.done && total <= MANY; next = cursor.next()) {
    total++;
    if (next.value.from === main.from && next.value.to === main.to) at = total;
  }
  return { total, at };
}

function findBar(view: EditorView): Panel {
  let query = getSearchQuery(view.state), timer: ReturnType<typeof setTimeout> | undefined, start = view.state.selection.main.from;
  const dom = document.createElement("div"), find = input("Find"), replace = input("Replace"), count = document.createElement("span");
  dom.className = "cm-find"; dom.setAttribute("role", "search"); dom.setAttribute("aria-label", "Find in file");
  find.setAttribute("main-field", "true");
  count.className = "cm-find-count"; count.setAttribute("role", "status");

  const recount = () => {
    if (!query.search) { count.textContent = ""; find.removeAttribute("aria-invalid"); return; }
    if (!query.valid) { count.textContent = "Not a valid expression"; find.setAttribute("aria-invalid", "true"); return; }
    const { total, at } = countMatches(view, query);
    count.textContent = !total ? "No results" : `${at ? `${at} of ` : ""}${total > MANY ? `${MANY}+` : total}${at ? "" : total === 1 ? " match" : " matches"}`;
    if (total) find.removeAttribute("aria-invalid"); else find.setAttribute("aria-invalid", "true");
  };
  const soon = () => { clearTimeout(timer); timer = setTimeout(recount, 80); };
  const change = (patch: Partial<{ search: string; replace: string; caseSensitive: boolean; regexp: boolean; wholeWord: boolean }>) => {
    const next = new SearchQuery({ search: query.search, replace: query.replace, caseSensitive: query.caseSensitive, regexp: query.regexp, wholeWord: query.wholeWord, literal: !(patch.regexp ?? query.regexp), ...patch });
    view.dispatch({ effects: setSearchQuery.of(next) });
    if ("replace" in patch || !next.valid || !next.search) return;
    // The first match from where the search began comes into view while typing.
    const from = Math.min(start, view.state.doc.length);
    let hit = next.getCursor(view.state, from).next();
    if (hit.done) hit = next.getCursor(view.state, 0, from).next();
    if (!hit.done) view.dispatch({ selection: { anchor: hit.value.from, head: hit.value.to }, effects: EditorView.scrollIntoView(hit.value.from, { y: "center" }), userEvent: "select.search" });
  };
  const toggle = (label: string, text: string, key: "caseSensitive" | "wholeWord" | "regexp") => {
    const el = button(label, text, () => { change({ [key]: !query[key] }); find.focus(); });
    el.dataset.option = key;
    return el;
  };
  const options = [toggle("Match case (Alt+C)", "Aa", "caseSensitive"), toggle("Match whole word (Alt+W)", "ab", "wholeWord"), toggle("Use regular expression (Alt+R)", ".*", "regexp")];
  const step = (run: (view: EditorView) => boolean) => () => { run(view); start = view.state.selection.main.from; };

  const top = document.createElement("div"), bottom = document.createElement("div");
  top.className = bottom.className = "cm-find-row"; bottom.hidden = true;
  const more = view.state.readOnly ? null : button("Show replace (Ctrl+H)", icon("m9 18 6-6-6-6"), () => show(!replacing.get(view)));
  const show = (on: boolean) => {
    if (!more) return;
    replacing.set(view, on); bottom.hidden = !on;
    more.setAttribute("aria-expanded", String(on)); more.title = on ? "Hide replace" : "Show replace (Ctrl+H)"; more.setAttribute("aria-label", more.title);
  };
  top.append(...(more ? [more] : []), find, ...options, count,
    button("Previous match (Shift+Enter)", icon("m18 15-6-6-6 6"), step(findPrevious)), button("Next match (Enter)", icon("m6 9 6 6 6-6"), step(findNext)),
    button("Select all matches (Alt+Enter)", "Select all", () => { selectMatches(view); view.focus(); }),
    button("Close (Escape)", icon("M18 6 6 18", "m6 6 12 12"), () => { closeSearchPanel(view); view.focus(); }));
  bottom.append(replace, button("Replace (Enter)", "Replace", step(replaceNext)), button("Replace all (Ctrl+Alt+Enter)", "Replace all", () => { replaceAll(view); }));
  dom.append(top, bottom);
  show(!!replacing.get(view));

  find.oninput = () => change({ search: find.value });
  replace.oninput = () => change({ replace: replace.value });
  dom.onkeydown = (e) => {
    const option = e.altKey && !e.ctrlKey ? options[["KeyC", "KeyW", "KeyR"].indexOf(e.code)] : undefined;
    const run = option ? () => option.click()
      : e.key === "Enter" && e.ctrlKey && e.altKey && more ? () => { replaceAll(view); }
      : e.key === "Enter" && e.altKey ? () => { selectMatches(view); view.focus(); }
      : e.key === "Enter" && e.target === find ? step(e.shiftKey ? findPrevious : findNext)
      : e.key === "Enter" && e.target === replace ? step(replaceNext)
      : e.key.toLowerCase() === "h" && e.ctrlKey && more ? () => { show(true); replace.focus(); replace.select(); } : null;
    if (run) { e.preventDefault(); e.stopPropagation(); run(); }
    else if (runScopeHandlers(view, e, "search-panel")) { e.preventDefault(); e.stopPropagation(); }
  };
  const sync = () => {
    if (find.value !== query.search) find.value = query.search;
    if (replace.value !== query.replace) replace.value = query.replace;
    for (const el of options) el.setAttribute("aria-pressed", String(query[el.dataset.option as "regexp"]));
  };
  sync();
  bars.set(view, (on) => { if (on) { show(true); if (find.value) { replace.focus(); replace.select(); } } });
  return {
    dom, top: true,
    mount: () => { find.focus(); find.select(); recount(); },
    update(update: ViewUpdate) {
      for (const tr of update.transactions) for (const effect of tr.effects) if (effect.is(setSearchQuery)) { query = effect.value; sync(); soon(); }
      if (update.docChanged || update.selectionSet) soon();
      // A place picked in the text is where the next search starts.
      if (update.selectionSet && update.view.hasFocus) start = update.state.selection.main.from;
    },
    destroy: () => { clearTimeout(timer); bars.delete(view); },
  };
}

export const findInFile = search({ top: true, createPanel: findBar });
/** Ctrl+H: the bar with its replace row. */
export const openReplace = (view: EditorView) => { openSearchPanel(view); bars.get(view)?.(true); return true; };
