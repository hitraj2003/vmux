import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

export function CopyAnswer({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  return <div className="flex items-center gap-2 text-small">
    <button type="button" className="interactive rounded-md p-2 text-primary" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setStatus("Copied"); } catch { setStatus("Copy failed"); }
    }}>Copy answer</button><span role="status">{status}</span>
  </div>;
}

/** Scoped text search without changing Markdown DOM or intercepting editor/terminal shortcuts. */
export function ConversationTools({ container, revision }: { container: RefObject<HTMLElement | null>; revision: unknown }) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Range[]>([]);
  const [current, setCurrent] = useState(-1);
  const [away, setAway] = useState(false);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const scroll = () => setAway(root.scrollHeight - root.scrollTop - root.clientHeight > 40);
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (scope.contains(target) && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault(); event.stopPropagation(); setOpen(true);
        requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
      }
    };
    root.addEventListener("scroll", scroll);
    // The whole chat, composer included, so Ctrl+F works while typing a reply.
    const scope = root.parentElement ?? root;
    scope.addEventListener("keydown", key, true);
    scroll();
    return () => { root.removeEventListener("scroll", scroll); scope.removeEventListener("keydown", key, true); };
  }, [container]);
  useEffect(() => {
    const root = container.current;
    const found: Range[] = [];
    if (root && query) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => node.parentElement?.closest("button, input, [role=status], [aria-hidden=true]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
      });
      const groups = new Map<Element, { text: string; nodes: { node: Node; start: number; end: number }[] }>();
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const text = node.textContent ?? "";
        const block = node.parentElement?.closest("p, pre, li, h1, h2, h3, h4, h5, h6, td, th, [data-conversation-message], .message") ?? root;
        const group = groups.get(block) ?? { text: "", nodes: [] };
        group.nodes.push({ node, start: group.text.length, end: group.text.length + text.length });
        group.text += text;
        groups.set(block, group);
      }
      const expression = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
      for (const group of groups.values()) {
        for (const match of group.text.matchAll(expression)) {
          const end = match.index + match[0].length;
          const first = group.nodes.find((part) => part.start <= match.index && part.end > match.index);
          const last = group.nodes.find((part) => part.start < end && part.end >= end);
          if (!first || !last) continue;
          const range = document.createRange();
          range.setStart(first.node, match.index - first.start); range.setEnd(last.node, end - last.start);
          found.push(range);
        }
      }
    }
    setMatches(found); setCurrent(-1);
  }, [container, revision, query]);
  const jump = (direction: number) => {
    if (!matches.length) return;
    const index = current < 0 ? (direction < 0 ? matches.length - 1 : 0) : (current + direction + matches.length) % matches.length;
    const range = matches[index];
    for (let element = range.startContainer.parentElement; element && element !== container.current; element = element.parentElement) {
      if (element instanceof HTMLDetailsElement) element.open = true;
    }
    const selection = window.getSelection();
    selection?.removeAllRanges(); selection?.addRange(range);
    range.startContainer.parentElement?.scrollIntoView({ block: "center" });
    setCurrent(index);
  };
  const close = () => { setOpen(false); setQuery(""); container.current?.focus(); };
  const icon = "interactive rounded-md p-1 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
  if (!open && !away) return null;
  return <div className="flex items-center justify-end gap-2 px-2 pt-2 text-small text-foreground">
    {away && <button type="button" className="interactive mr-auto rounded-md p-1 text-primary" onClick={() => {
      const root = container.current;
      if (root) { root.scrollTop = root.scrollHeight; root.dispatchEvent(new Event("scroll")); }
    }}>Return to latest</button>}
    {open && <div className="flex items-center gap-1 rounded-md border border-border bg-popover p-1" role="search" aria-label="Find in conversation">
      <input ref={input} aria-label="Find in conversation" placeholder="Find in conversation" value={query}
        className="w-48 min-w-0 rounded-sm bg-transparent px-2 py-1 outline-none"
        onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); jump(event.shiftKey ? -1 : 1); }
          if (event.key === "Escape") { event.preventDefault(); close(); }
        }} />
      <span role="status" className="min-w-16 text-center text-muted-foreground">{query ? (matches.length ? `${current + 1 || "-"} of ${matches.length}` : "No results") : ""}</span>
      <button type="button" className={icon} aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!matches.length} onClick={() => jump(-1)}><ChevronUp className="size-4" /></button>
      <button type="button" className={icon} aria-label="Next match" title="Next match (Enter)" disabled={!matches.length} onClick={() => jump(1)}><ChevronDown className="size-4" /></button>
      <button type="button" className={icon} aria-label="Close find" title="Close (Esc)" onClick={close}><X className="size-4" /></button>
    </div>}
  </div>;
}
