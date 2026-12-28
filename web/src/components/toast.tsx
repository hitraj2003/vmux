// Toasts for events that need the user while they look at another task.
import { AnimatePresence, motion } from "motion/react";
import { Check, Copy, X } from "lucide-react";
import { IconButton } from "./icon-button";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { spring } from "../ui";

export interface Toast { id: number; title: string; body?: string; source?: string; tone?: "info" | "attention" | "success" | "error"; action?: { label: string; run: () => void } }
interface Notice extends Toast { at: number }
const HISTORY_KEY = "wmux.notifications";
const HistoryContext = createContext<{ notices: Notice[]; dismiss: (id: number) => void }>({ notices: [], dismiss: () => {} });
export const useNotifications = () => useContext(HistoryContext);
function loadHistory(): Notice[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((n) => n && Number.isSafeInteger(n.id) && typeof n.at === "number" && Number.isFinite(n.at) && Math.abs(n.at) <= 8640000000000000 && typeof n.title === "string" && (n.body === undefined || typeof n.body === "string") && typeof n.source === "string").slice(-100).map(({ action: _action, ...n }) => n) : [];
  } catch { return []; }
}
const Context = createContext<(toast: Omit<Toast, "id">) => void>(() => {});
export const useToast = () => useContext(Context);

const TONE = { info: "bg-primary", attention: "bg-review", success: "bg-active", error: "bg-destructive" };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [notices, setNotices] = useState<Notice[]>(loadHistory);
  const [storageError, setStorageError] = useState(false);
  const history = useRef(notices);
  const next = useRef(Math.max(Date.now(), ...notices.map((n) => n.id + 1)));
  const saveHistory = useCallback((change: (items: Notice[]) => Notice[]) => {
    const items = change(history.current);
    history.current = items;
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(items)); setStorageError(false); }
    catch { setStorageError(true); }
    setNotices(items);
  }, []);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((toast: Omit<Toast, "id">) => {
    const id = next.current++;
    saveHistory((items) => [...items.slice(-99), { ...toast, id, at: Date.now(), source: toast.source ?? toast.title }]);
    setToasts((t) => [...t.slice(-3), { ...toast, id }]);
  }, [saveHistory]);
  return (
    <Context.Provider value={push}>
      <HistoryContext.Provider value={{ notices, dismiss: (id) => saveHistory((items) => items.filter((n) => n.id !== id)) }}>
      {children}
      {storageError && <p role="alert" className="fixed bottom-4 left-4 z-50 rounded-md bg-popover p-2 text-small text-destructive">Notification history could not be saved. It remains available until this window closes.</p>}
      <ol aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2">
        <AnimatePresence initial={false}>
          {toasts.map((t) => <ToastItem key={t.id} t={t} dismiss={dismiss} />)}
        </AnimatePresence>
      </ol>
      </HistoryContext.Provider>
    </Context.Provider>
  );
}

export function NotificationHistory() {
  const { notices, dismiss } = useNotifications();
  const [copied, setCopied] = useState<string>("");
  return <section aria-label="Notification history" className="mb-4">
    <h3 className="px-2 py-1 text-tiny font-medium text-muted-foreground">History (latest 100)</h3>
    {!notices.length && <p className="p-2 text-small text-muted-foreground">No notifications.</p>}
    <ul className="flex flex-col gap-2">{[...notices].reverse().map((n) => <li key={n.id} className="rounded-md border line bg-popover p-2">
      <p className={cn("text-small font-medium", n.tone === "error" && "text-destructive")}>{n.title}</p>
      <p className="text-tiny text-muted-foreground">{n.source}, <time dateTime={new Date(n.at).toISOString()}>{new Date(n.at).toLocaleString()}</time></p>
      {n.body && <details className="text-small"><summary className="interactive cursor-pointer">Details</summary><pre className="max-h-64 select-text overflow-auto whitespace-pre-wrap text-tiny [overflow-wrap:anywhere]">{n.body}</pre></details>}
      <div className="flex flex-wrap items-center gap-2 text-tiny">
        <IconButton label={`Copy ${n.title}`} icon={Copy} onClick={async () => {
          try { await navigator.clipboard.writeText([n.title, n.body].filter(Boolean).join("\n")); setCopied("Copied"); }
          catch { setCopied("Copy failed. Select and copy the details."); }
        }} />
        {n.action && <button className="interactive text-primary" onClick={() => n.action!.run()}>{n.action.label}</button>}
        <IconButton label={`Dismiss ${n.title}`} icon={X} onClick={() => dismiss(n.id)} />
      </div>
    </li>)}</ul>
    <p role="status" className="text-tiny text-muted-foreground">{copied}</p>
  </section>;
}

function ToastItem({ t, dismiss }: { t: Toast; dismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const remaining = useRef(t.tone === "attention" ? 8000 : 4000);
  const paused = hovered || focused || expanded;
  useEffect(() => {
    if (paused) return;
    const start = Date.now();
    const timer = setTimeout(() => dismiss(t.id), remaining.current);
    return () => { clearTimeout(timer); remaining.current = Math.max(0, remaining.current - (Date.now() - start)); };
  }, [paused, dismiss, t.id]);
  return (
  <motion.li
    key={t.id}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusCapture={() => setFocused(true)}
    onBlurCapture={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocused(false); }}
    layout
    initial={{ opacity: 0, y: 12, scale: 0.98 }}
    animate={{ opacity: 1, y: 0, scale: 1 }}
    exit={{ opacity: 0, x: 24 }}
    transition={spring}
    className="surface-raised pointer-events-auto flex gap-3 rounded-lg bg-popover p-3"
  >
    <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-xl", TONE[t.tone ?? "info"])} />
    <div className="min-w-0 flex-1">
      <p className="text-small font-medium">{t.title}</p>
      {t.body && <div className="text-tiny text-muted-foreground [overflow-wrap:anywhere]">
        <p className="line-clamp-3 whitespace-pre-wrap">{t.body}</p>
        <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
          <summary className="interactive cursor-pointer text-primary">Details</summary>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{t.body}</pre>
          <IconButton label={copied ? "Copied" : "Copy details"} icon={copied ? Check : Copy} onClick={async () => {
            try { await navigator.clipboard.writeText(t.body!); setCopied(true); }
            catch { setCopyFailed(true); }
          }} />
          {copyFailed && <p role="status">Copy failed. Select and copy the details above.</p>}
        </details>
      </div>}
      {t.action && (
        <button
          onClick={() => { t.action!.run(); dismiss(t.id); }}
          className="interactive mt-1 text-tiny font-medium text-primary hover:underline"
        >
          {t.action.label}
        </button>
      )}
    </div>
    <button aria-label="Dismiss" onClick={() => dismiss(t.id)} className="interactive flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent">
      <X className="size-3" />
    </button>
  </motion.li>
  );
}
