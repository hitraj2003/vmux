// Small shared primitives. Colors, type, radius and spacing come from Fig tokens via styles.css.
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "./lib/utils";
import type { Status } from "./store";

/** Strong ease-out: fast start, long settle. Used for every enter and exit (never ease-in on UI). */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;
/** Small elements: menus, chips, rows. 200 ms in. */
export const small = { duration: 0.2, ease: EASE_OUT } as const;
/** Exits run faster than entrances. */
export const exitFast = { duration: 0.14, ease: EASE_OUT } as const;
/** Panels and dialogs: critically damped spring, keeps velocity when interrupted, no overshoot. */
export const spring = { type: "spring", duration: 0.32, bounce: 0 } as const;

/** Expands and collapses with a CSS grid-rows transition, so no height is measured or animated in JS. */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <div className={cn("collapse-rows", open && "is-open", className)} aria-hidden={!open} inert={!open}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

type Variant = "primary" | "secondary" | "ghost" | "danger";
export function Button({ variant = "secondary", className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...props}
      className={cn(
        "btn-text interactive inline-flex h-8 items-center justify-center gap-2 rounded-md px-3 text-small font-medium whitespace-nowrap disabled:pointer-events-none disabled:opacity-50",
        variant === "primary" && "bg-primary text-primary-foreground hover:opacity-90",
        variant === "secondary" && "border line bg-card text-foreground hover:bg-accent",
        variant === "ghost" && "text-muted-foreground hover:bg-accent hover:text-foreground",
        variant === "danger" && "bg-destructive text-destructive-foreground hover:opacity-90",
        className,
      )}
    />
  );
}

export function IconButton({ label, className, children, badge, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; badge?: number }) {
  return (
    <button
      {...props}
      aria-label={label}
      title={label}
      className={cn("interactive relative inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground", className)}
    >
      {children}
      <AnimatePresence>
        {badge ? (
          <motion.span
            initial={{ scale: 0.6, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.6, opacity: 0 }}
            transition={small}
            className="absolute top-0 right-0 flex h-4 min-w-4 items-center justify-center rounded-xl bg-destructive px-1 text-tiny font-semibold text-primary-foreground"
          >
            {badge}
          </motion.span>
        ) : null}
      </AnimatePresence>
    </button>
  );
}

/** Checkbox drawn in the theme, not the browser's. */
export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cn("interactive flex size-4 shrink-0 items-center justify-center rounded-sm border disabled:opacity-40",
        checked ? "border-primary bg-primary text-primary-foreground" : "line bg-transparent hover:border-primary")}>
      {checked && <Check aria-hidden className="size-3" strokeWidth={3} />}
    </button>
  );
}

/** Number box with themed up and down steppers in place of the browser's spin buttons.
 *  Arrow Up and Down step too; typing is checked against min and max when the box loses focus. */
export function NumberField({ value, onChange, min, max, step = 1, label, className }: {
  value: number; onChange: (v: number) => void; min: number; max: number; step?: number; label: string; className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [coefficient, exponent = "0"] = String(step).split("e");
  const decimals = Math.max(0, (coefficient.split(".")[1]?.length ?? 0) - Number(exponent));
  const clamp = (n: number) => Math.min(max, Math.max(min, Number((Math.round(n / step) * step).toFixed(decimals))));
  const by = (d: number) => { setDraft(null); onChange(clamp(value + d * step)); };
  const commit = () => { if (draft !== null) { const n = Number(draft); if (draft.trim() && !Number.isNaN(n)) onChange(clamp(n)); setDraft(null); } };
  const arrow = "interactive flex h-1/2 w-5 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30";
  return (
    <span className={cn("flex h-8 w-24 items-stretch overflow-hidden rounded-md border line focus-within:border-primary", className)}>
      <input inputMode="decimal" aria-label={label} value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); by(e.key === "ArrowUp" ? 1 : -1); }
        }}
        className="min-w-0 flex-1 bg-transparent px-2 text-right text-small tabular-nums outline-none" />
      <span className="flex flex-col border-l line">
        <button type="button" tabIndex={-1} aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => by(1)} className={arrow}><ChevronUp className="size-3" /></button>
        <button type="button" tabIndex={-1} aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => by(-1)} className={arrow}><ChevronDown className="size-3" /></button>
      </span>
    </span>
  );
}

export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2">
      <span>
        <span className="block text-body font-medium">{label}</span>
        {hint && <span className="block text-small text-muted-foreground">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cn("interactive relative mt-1 h-5 w-9 shrink-0 rounded-xl border border-border", checked ? "bg-primary" : "bg-muted")}
      >
        <motion.span
          animate={{ x: checked ? 16 : 0 }}
          transition={spring}
          className="absolute top-0.5 left-0.5 size-4 rounded-xl border border-border bg-card"
        />
      </button>
    </label>
  );
}

const STATUS_STYLE: Record<Status, string> = {
  idle: "bg-inactive",
  running: "bg-primary dot-pulse",
  attention: "bg-review",
  paused: "bg-review",
  done: "bg-active",
  error: "bg-destructive",
};
export function StatusDot({ status, outcome, className }: { status: Status; outcome?: "stopped" | "interrupted"; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-xl", outcome === "stopped" ? "bg-muted-foreground" : STATUS_STYLE[status], className)} />;
}

export function Panel({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          initial={{ opacity: 0, x: 12 }}
          animate={{ opacity: 1, x: 0, transition: spring }}
          exit={{ opacity: 0, x: 8, transition: exitFast }}
          className={className}
        >
          {children}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Keeps focus inside the topmost open dialog, closes it on Escape, and returns focus to the opener. */
function useDialogFocus(open: boolean, onClose: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // A closing dialog stays in the page during its exit animation; mark it so it no longer counts as open.
    if (!open) { box.current?.setAttribute("data-exiting", ""); return; }
    box.current?.removeAttribute("data-exiting");
    const opener = document.activeElement as HTMLElement | null;
    const topmost = () => { const all = document.querySelectorAll('[aria-modal="true"]:not([data-exiting])'); return all[all.length - 1] === box.current; };
    const frame = requestAnimationFrame(() => {
      const el = box.current;
      if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
    });
    const key = (e: KeyboardEvent) => {
      const el = box.current;
      if (!el || !topmost()) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close.current(); return; }
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) { e.preventDefault(); el.focus(); return; }
      const first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (!el.contains(at)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", key, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", key, true); if (opener?.isConnected) opener.focus(); };
  }, [open]);
  return box;
}

export function Dialog({ open, onClose, title, children, footer, wide }: { wide?: boolean; open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const box = useDialogFocus(open, onClose);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/20 p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: small }}
          exit={{ opacity: 0, transition: exitFast }}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            ref={box}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1, transition: spring }}
            exit={{ opacity: 0, scale: 0.98, transition: exitFast }}
            className={cn("surface-raised flex max-h-full w-full flex-col rounded-xl bg-popover", wide ? "max-w-5xl" : "max-w-xl")}
          >
            <h2 className="border-b line px-6 py-4 text-heading font-semibold text-heading">{title}</h2>
            <div className="min-h-0 overflow-auto px-6 py-4">{children}</div>
            {footer && <div className="flex justify-end gap-2 border-t line px-6 py-4">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
