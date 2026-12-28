// A dialog with a filter box over a list: symbols, languages and other short choices.
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { Dialog } from "../ui";

export interface PickItem { id: string; label: string; detail?: string; /** Indentation of nested entries, shown while nothing is typed. */ depth?: number }

interface Props {
  title: string; placeholder: string; items: PickItem[]; empty: string;
  /** A line for text that is not a filter, such as a line number. */
  onQuery?: (query: string) => PickItem | null;
  /** The owner looks for the typed text itself, so `items` are the answer and are not filtered here. */
  onType?: (query: string) => void; onPick: (item: PickItem) => void; onClose: () => void;
}

export function PickList({ open, ...props }: Props & { open: boolean }) {
  // A new key per opening: each starts with an empty box, also when the last one is still fading out.
  const seen = useRef({ open: false, times: 0 });
  if (open && !seen.current.open) seen.current.times++;
  seen.current.open = open;
  return <Dialog open={open} onClose={props.onClose} title={props.title}><Choices key={seen.current.times} {...props} /></Dialog>;
}

function Choices({ title, placeholder, items, empty, onQuery, onType, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLLIElement>(null);
  // After the dialog has noted what had the focus, so closing gives it back.
  useEffect(() => queueMicrotask(() => input.current?.focus()), []);
  const shown = useMemo(() => {
    const own = onQuery?.(query);
    if (own) return [own];
    if (onType) return items;
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return items.slice(0, 1000);
    const rank = (item: PickItem) => { const label = item.label.toLowerCase(); return label === words[0] ? 0 : label.startsWith(words[0]) ? 1 : label.includes(words[0]) ? 2 : 3; };
    return items.filter((item) => { const text = `${item.label} ${item.detail ?? ""}`.toLowerCase(); return words.every((word) => text.includes(word)); })
      .sort((a, b) => rank(a) - rank(b)).slice(0, 200);
  }, [items, query, onQuery, onType]);
  useEffect(() => { row.current?.scrollIntoView({ block: "nearest" }); }, [active, shown]);
  const pick = (item?: PickItem) => { if (item) { onClose(); onPick(item); } };
  return (
    <>
      <input ref={input} value={query} placeholder={placeholder} aria-label={title} role="combobox" aria-expanded aria-controls="pick-list" aria-autocomplete="list" aria-activedescendant={shown[active] ? `pick-${active}` : undefined}
        onChange={(e) => { setQuery(e.target.value); setActive(0); onType?.(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.max(0, Math.min(i + 1, shown.length - 1))); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); pick(shown[active]); }
        }}
        className="w-full rounded-md border line bg-background px-3 py-2 text-small outline-none placeholder:text-muted-foreground focus:outline-2 focus:outline-ring" />
      <ul id="pick-list" role="listbox" aria-label={title} className="mt-2 max-h-80 overflow-auto">
        {shown.map((item, i) => (
          <li key={item.id} id={`pick-${i}`} role="option" aria-selected={i === active} ref={i === active ? row : undefined} onMouseMove={() => setActive(i)} onClick={() => pick(item)}
            className={cn("flex cursor-pointer items-baseline gap-3 rounded-md px-3 py-1", i === active && "bg-accent")}>
            <span className="min-w-0 truncate text-small" style={{ paddingLeft: query ? undefined : `calc(var(--space-16) * ${item.depth ?? 0})` }}>{item.label}</span>
            {item.detail && <span className="shrink-0 text-tiny text-muted-foreground">{item.detail}</span>}
          </li>
        ))}
        {!shown.length && <li className="px-3 py-6 text-center text-small text-muted-foreground">{empty}</li>}
      </ul>
    </>
  );
}
