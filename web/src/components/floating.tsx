import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

const GAP = 4;

/** Holds a menu next to its button, outside every pane so none can cut it off. Opens on the side with room and never grows past the window. */
export function Floating({ open, anchor, panel, align = "start", children }: {
  open: boolean; anchor: RefObject<HTMLElement | null>; panel: RefObject<HTMLDivElement | null>; align?: "start" | "end"; children: ReactNode;
}) {
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const at = anchor.current?.getBoundingClientRect(), el = panel.current;
      if (!at || !el) return;
      const below = window.innerHeight - at.bottom - GAP * 2, above = at.top - GAP * 2;
      el.style.maxHeight = "none";
      const up = el.scrollHeight > below && above > below;
      el.style.maxHeight = `${Math.max(0, up ? above : below)}px`;
      el.style.top = up ? "auto" : `${at.bottom + GAP}px`;
      el.style.bottom = up ? `${window.innerHeight - at.top + GAP}px` : "auto";
      const left = align === "end" ? at.right - el.offsetWidth : at.left;
      el.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - el.offsetWidth - GAP))}px`;
    };
    place();
    // The list can load after the menu opens, and the button can move with its page.
    const size = new ResizeObserver(place);
    const el = panel.current;
    if (el?.firstElementChild) size.observe(el.firstElementChild);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { size.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, align]);
  return createPortal(<div ref={panel} data-floating={open || undefined} className="fixed z-50 flex flex-col">{children}</div>, document.body);
}

/** A button that opens a small panel. Menus opened from inside the panel keep it open. */
export function Popover({ label, trigger, className, children }: { label: string; trigger: ReactNode; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const inner = () => [...document.querySelectorAll("[data-floating]")].some((el) => el !== panel.current);
    const down = (e: MouseEvent) => {
      const at = e.target as Element;
      if (!button.current?.contains(at) && !at.closest?.("[data-floating]")) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || inner()) return;
      e.preventDefault(); e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    const frame = requestAnimationFrame(() => panel.current?.querySelector("button")?.focus());
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("mousedown", down); window.removeEventListener("keydown", key, true); };
  }, [open]);
  return <>
    <button ref={button} aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((v) => !v)} className={className}>{trigger}</button>
    <Floating open={open} anchor={button} panel={panel}>
      {open && <div role="dialog" aria-label={label} className="surface-raised rounded-lg p-1">{children(() => setOpen(false))}</div>}
    </Floating>
  </>;
}
