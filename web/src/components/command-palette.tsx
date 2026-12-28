// Ctrl+K command palette: jump to tasks and agents, run actions.
import { AnimatePresence, motion } from "motion/react";
import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { rankCommands } from "../settings/palette-ranking";
import { matchesBinding } from "../settings/keybindings";
import { cn } from "../lib/utils";
import { small, spring } from "../ui";

export interface Command { id: string; label: string; group: string; hint?: string; aliases?: string[]; icon?: ReactNode; run: () => void }

export function CommandPalette({ commands }: { commands: Command[] }) {
  const [recent, setRecent] = useState<string[]>(() => {
    try { const value: unknown = JSON.parse(localStorage.getItem("wmux.recentCommands") ?? "[]"); return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(0, 50) : []; } catch { return []; }
  });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  // Cleared while drawing, not in an effect: the box can have the focus before an effect runs, and typing would add to the old text.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) { setWasOpen(open); if (open) { setQuery(""); setActive(0); } }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !matchesBinding(e, "palette")) return;
      // Another dialog owns the keyboard: the palette does not open over it.
      if (document.querySelector('[aria-modal="true"]:not([data-palette]):not([data-exiting])')) return;
      e.preventDefault(); setOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => input.current?.focus());
    // Escape closes from anywhere in the palette; Tab never leaves it (the search field is its only control).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
      else if (e.key === "Tab") { e.preventDefault(); input.current?.focus(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      const back = opener.current;
      // Give focus back to the opener unless the chosen command moved it somewhere else.
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (back?.isConnected && (!at || at === document.body || at.closest("[data-palette]"))) back.focus();
      });
    };
  }, [open]);

  const results = useMemo(() => rankCommands(commands, query, recent), [commands, query, recent]);

  useEffect(() => {
    if (!open) return;
    const reveal = () => list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    reveal();
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [open, active, results]);

  const run = (index: number) => {
    const command = results[index];
    if (!command) return;
    const ids = [command.id, ...recent.filter((id) => id !== command.id)].slice(0, 50);
    setRecent(ids);
    try { localStorage.setItem("wmux.recentCommands", JSON.stringify(ids)); } catch { /* Ranking remains available for this window. */ }
    setOpen(false);
    command.run();
  };

  let lastGroup = "";
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex justify-center bg-foreground/20 px-6 pt-24"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={small}
          onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
        >
          <motion.div
            role="dialog" aria-modal="true" aria-label="Command palette" data-palette=""
            initial={{ opacity: 0, y: -8, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={spring}
            className="surface-raised flex h-fit max-h-[60vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-popover"
          >
            <label className="flex items-center gap-2 border-b line px-4">
              <Search aria-hidden className="size-4 text-muted-foreground" />
              <input
                ref={input}
                role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={`${id}-list`}
                aria-activedescendant={results[active] ? `${id}-${results[active].id}` : undefined}
                value={query}
                onChange={(e) => { setQuery(e.target.value); setActive(0); }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.max(0, Math.min(i + 1, results.length - 1))); }
                  else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
                  else if (e.key === "Enter") { e.preventDefault(); run(active); }
                }}
                placeholder="Search tasks, agents and actions"
                aria-label="Search commands"
                className="h-12 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
              />
              <kbd className="rounded-sm bg-muted px-1 text-tiny text-muted-foreground">Esc</kbd>
            </label>
            <ul ref={list} id={`${id}-list`} role="listbox" aria-label="Commands" className="min-h-0 overflow-auto p-1">
              {results.map((c, index) => {
                const header = c.group !== lastGroup ? c.group : null;
                lastGroup = c.group;
                return (
                  <li key={c.id} role="presentation">
                    {header && <p className="px-3 pt-2 pb-1 text-tiny font-medium text-muted-foreground">{header}</p>}
                    <div
                      id={`${id}-${c.id}`} role="option" aria-selected={index === active}
                      onMouseEnter={() => setActive(index)} onClick={() => run(index)}
                      className={cn("flex cursor-pointer items-center gap-3 rounded-md px-3 py-2", index === active && "bg-accent")}
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{c.icon}</span>
                      <span className="min-w-0 flex-1 truncate text-small">{c.label}</span>
                      {c.hint && <span className="text-tiny text-muted-foreground">{c.hint}</span>}
                      {index === active && <CornerDownLeft aria-hidden className="size-3 text-muted-foreground" />}
                    </div>
                  </li>
                );
              })}
              {!results.length && <li role="status" className="px-3 py-6 text-center text-small text-muted-foreground">No matches.</li>}
            </ul>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
