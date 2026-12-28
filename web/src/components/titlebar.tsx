// Custom title bar drawn by the app, so it takes the theme's colors instead of Windows' gray bar.
// The empty area drags the window; double-click maximizes (Tauri's drag region handles both).
import { LayoutPanelLeft, Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useToast } from "./toast";
import { cn } from "../lib/utils";

const inTauri = "__TAURI_INTERNALS__" in window;

async function win() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export function Titlebar({ title, onLayout, children }: { title: string; onLayout?: () => void; /** Shown in place of the title. */ children?: ReactNode }) {
  const toast = useToast();
  const perform = async (action: "minimize" | "toggleMaximize" | "close") => {
    try { await (await win())[action](); }
    catch (error) { toast({ title: "Window action failed", body: String(error), tone: "error", action: { label: "Retry", run: () => { void perform(action); } } }); }
  };
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!inTauri) return;
    let disposed = false, revision = 0;
    let off: (() => void) | undefined;
    void win().then(async (w) => {
      const refresh = async () => {
        const current = ++revision;
        try { const value = await w.isMaximized(); if (!disposed && current === revision) setMaximized(value); }
        catch { /* A resize query can fail while the native window closes. */ }
      };
      if (disposed) return;
      off = await w.onResized(() => { void refresh(); });
      if (disposed) { off(); return; }
      await refresh();
    }).catch((error) => { if (!disposed) toast({ title: "Window state unavailable", body: String(error), tone: "error" }); });
    return () => { disposed = true; revision++; off?.(); };
  }, []);
  if (!inTauri) return children ? <div className="titlebar flex h-9 shrink-0 items-center">{children}</div> : null;
  const button = "interactive flex h-full w-11 shrink-0 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground";
  return (
    <div data-tauri-drag-region className={cn("titlebar flex shrink-0 items-center select-none", children ? "h-9" : "h-8")}>
      {children ?? <span data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-2 pl-3 text-tiny text-muted-foreground">
        <img src="/icon.png" alt="" className="size-3.5 shrink-0" onError={(e) => (e.currentTarget.style.display = "none")} />
        <span data-tauri-drag-region className="min-w-0 truncate">{title}</span>
      </span>}
      {onLayout && <button aria-label="Customize layout" title="Customize layout" className={button} onClick={onLayout}><LayoutPanelLeft className="size-4" /></button>}
      <button aria-label="Minimize" title="Minimize" className={button} onClick={() => perform("minimize")}><Minus className="size-4" /></button>
      <button aria-label={maximized ? "Restore" : "Maximize"} title={maximized ? "Restore" : "Maximize"} className={button}
        onClick={() => perform("toggleMaximize")}>
        {maximized ? <Copy className="size-3.5 -scale-x-100" /> : <Square className="size-3.5" />}
      </button>
      <button aria-label="Close" title="Close" className={cn(button, "window-close")} onClick={() => perform("close")}><X className="size-4" /></button>
    </div>
  );
}
