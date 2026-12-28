// Custom dropdown: grouped options, optional descriptions, full keyboard support.
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { small } from "../ui";

export interface Option { value: string; label: string; group?: string; description?: string; icon?: ReactNode; meta?: string;
  /** A submenu that opens beside this option, like "More models". */
  children?: Option[] }

export function Dropdown({ value, options, onChange, label, side = "top", align = "start", width = "w-64", trigger, className, onArrow, onOpen, footer, title, plain, keepOpen, full }: {
  value: string; options: Option[]; onChange: (value: string) => void; label: string;
  side?: "top" | "bottom"; align?: "start" | "end"; width?: string; trigger?: ReactNode; className?: string;
  /** Left and Right on the highlighted option. */
  onArrow?: (option: Option, by: 1 | -1) => void; onOpen?: () => void; footer?: ReactNode; title?: string; plain?: boolean;
  /** Options that act inside the list (like "More models") and keep it open. */
  keepOpen?: (value: string) => boolean;
  /** Show every option without a scroll bar. */
  full?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [sub, setSub] = useState<Option[] | null>(null);
  // Highlighted submenu row while the keyboard is in the submenu; null while it is in the main list.
  const [subActive, setSubActive] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); triggerRef.current?.focus(); };
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const current = options.find((o) => o.value === value);
  const openSub = (children: Option[] | null, keyboard = false) => {
    setSub(children);
    setSubActive(children && keyboard ? Math.max(0, children.findIndex((o) => o.value === value)) : null);
  };

  useEffect(() => {
    if (!open) { openSub(null); return; }
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    const frame = requestAnimationFrame(() => list.current?.focus());
    return () => { cancelAnimationFrame(frame); document.removeEventListener("mousedown", close); };
  }, [open]);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);
  useEffect(() => {
    if (subActive !== null) document.getElementById(`${id}-sub-${subActive}`)?.scrollIntoView({ block: "nearest" });
  }, [subActive, id]);

  const choose = (index: number, keyboard = false) => {
    const option = options[index];
    if (option?.children) { openSub(option.children, keyboard); return; }
    if (option) onChange(option.value);
    if (!option || !keepOpen?.(option.value)) close();
  };
  const chooseSub = (option: Option) => { onChange(option.value); openSub(null); close(); };

  const onKey = (e: React.KeyboardEvent) => {
    // Keyboard in the submenu: arrows move in it, Enter picks, Left or Escape goes back to the main list.
    if (sub && subActive !== null) {
      const n = sub.length;
      if (e.key === "ArrowDown") { e.preventDefault(); setSubActive((i) => ((i ?? 0) + 1) % n); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setSubActive((i) => ((i ?? 0) - 1 + n) % n); }
      else if (e.key === "Home") { e.preventDefault(); setSubActive(0); }
      else if (e.key === "End") { e.preventDefault(); setSubActive(n - 1); }
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (sub[subActive]) chooseSub(sub[subActive]); }
      else if (e.key === "ArrowLeft" || e.key === "Escape") { e.preventDefault(); e.stopPropagation(); openSub(null); }

      return;
    }
    if (e.key === "ArrowRight" && options[active]?.children) { e.preventDefault(); openSub(options[active].children!, true); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => (i + 1) % options.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => (i - 1 + options.length) % options.length); }
    else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && onArrow && options[active]) { e.preventDefault(); onArrow(options[active], e.key === "ArrowRight" ? 1 : -1); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(options.length - 1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(active, true); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }

    else if (e.key.length === 1) {
      const next = options.findIndex((o, i) => i > active && o.label.toLowerCase().startsWith(e.key.toLowerCase()));
      const wrap = options.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase()));
      if (next >= 0 || wrap >= 0) setActive(next >= 0 ? next : wrap);
    }
  };

  let lastGroup: string | undefined;
  return (
    <div ref={root} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }} className={cn("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${label}: ${current?.label ?? value}`}
        title={title}
        onClick={() => { if (!open) onOpen?.(); setOpen((v) => !v); }}
        className={cn("interactive inline-flex h-8 items-center gap-2 rounded-md text-small font-medium hover:bg-accent", plain ? "w-8 justify-center" : "px-3", open && "bg-accent")}
      >
        {trigger ?? <>{current?.icon}<span>{current?.label ?? value}</span></>}
        {!plain && <motion.span animate={{ rotate: open ? 180 : 0 }} transition={small} className="flex">
          <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
        </motion.span>}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}
            initial={{ opacity: 0, y: side === "top" ? 4 : -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: side === "top" ? 4 : -4, scale: 0.98 }}
            transition={small}
            style={{ transformOrigin: side === "top" ? "bottom" : "top" }}
            className={cn(
              "surface-raised absolute z-40 rounded-lg bg-popover p-1 outline-none", !full && "max-h-80 overflow-auto",
              width, side === "top" ? "bottom-full mb-1" : "top-full mt-1", align === "end" ? "right-0" : "left-0",
            )}
          >
            <ul ref={list} id={id} role="listbox" tabIndex={-1} aria-label={label}
              aria-activedescendant={sub && subActive !== null ? `${id}-sub-${subActive}` : `${id}-${active}`} onKeyDown={onKey}>
            {options.map((option, index) => {
              const header = option.group && option.group !== lastGroup ? option.group : null;
              lastGroup = option.group;
              const selected = option.value === value;
              return (
                <li key={option.value} role="presentation">
                  {header && <p className="px-2 pt-2 pb-1 text-tiny font-medium text-muted-foreground">{header}</p>}
                  <div
                    id={`${id}-${index}`}
                    role="option"
                    aria-selected={selected}
                    data-index={index}
                    aria-haspopup={option.children ? "listbox" : undefined}
                    aria-expanded={option.children ? !!sub && index === active : undefined}
                    onMouseEnter={() => { setActive(index); openSub(option.children ?? null); }}
                    onClick={() => choose(index)}
                    className={cn("flex cursor-pointer items-start gap-2 rounded-md px-2 py-2", index === active && (subActive === null ? "bg-accent" : "bg-muted"))}
                  >
                    {option.icon && <span className="mt-0.5 flex shrink-0">{option.icon}</span>}
                    <span className="min-w-0 flex-1">
                      <span title={option.label} className="flex min-w-0 items-center gap-2 text-small font-medium">
                        <span className="min-w-0 truncate">{option.label}</span>
                        {option.meta && <span className="text-tiny font-normal text-muted-foreground">{option.meta}</span>}
                      </span>
                      {option.description && <span title={option.description} className="block text-tiny text-muted-foreground [overflow-wrap:anywhere]">{option.description}</span>}
                    </span>
                    {option.children
                      ? <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      : <Check aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-primary", !selected && "invisible")} />}
                  </div>
                </li>
              );
            })}
            </ul>
            {footer && <div role="group" aria-label={`${label} controls`} className="border-t line px-2 pt-2 pb-1 text-tiny text-muted-foreground">{footer}</div>}
          </motion.div>
        )}
      </AnimatePresence>
      {open && sub && (
        <ul role="listbox" aria-label="More" className={cn("surface-raised absolute z-50 w-56 rounded-lg bg-popover p-1", !full && "max-h-80 overflow-auto",
          side === "top" ? "bottom-full mb-1" : "top-full mt-1")} style={{ left: `calc(${list.current?.offsetWidth ?? 288}px + 4px)` }}>
          {sub.map((o, index) => (
            <li key={o.value} id={`${id}-sub-${index}`} role="option" aria-selected={o.value === value} onClick={() => chooseSub(o)}
              onMouseEnter={() => setSubActive(index)}
              className={cn("flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-small font-medium hover:bg-accent", index === subActive && "bg-accent")}>
              {o.icon && <span className="flex shrink-0">{o.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.value === value && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
