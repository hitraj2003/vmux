import { useEffect, useRef, useState, type RefObject } from "react";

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
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const scroll = () => setAway(root.scrollHeight - root.scrollTop - root.clientHeight > 40);
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (root.contains(target) && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault(); event.stopPropagation(); input.current?.focus(); input.current?.select();
      }
    };
    root.addEventListener("scroll", scroll);
    root.addEventListener("keydown", key, true);
    scroll();
    return () => { root.removeEventListener("scroll", scroll); root.removeEventListener("keydown", key, true); };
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
  return <div className="flex flex-wrap items-center gap-2 bg-popover p-2 text-small text-foreground" role="search" aria-label="Find in conversation">
    <input ref={input} aria-label="Find in conversation" placeholder="Find in conversation" value={query}
      className="min-w-0 rounded-md border border-border bg-muted p-2 focus-visible:outline-ring"
      onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); jump(event.shiftKey ? -1 : 1); }
        if (event.key === "Escape") { setQuery(""); container.current?.focus(); }
      }} />
    <span role="status">{query ? `${current + 1} / ${matches.length}` : ""}</span>
    <button type="button" className="interactive rounded-md p-2" disabled={!matches.length} onClick={() => jump(-1)}>Previous</button>
    <button type="button" className="interactive rounded-md p-2" disabled={!matches.length} onClick={() => jump(1)}>Next</button>
    {away && <button type="button" className="interactive rounded-md p-2 text-primary" onClick={() => {
      const root = container.current;
      if (root) { root.scrollTop = root.scrollHeight; root.dispatchEvent(new Event("scroll")); }
    }}>Return to latest</button>}
  </div>;
}
