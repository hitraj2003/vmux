// Right-click menu for tabs and files, like VS Code's. openMenu(event, items) shows it; MenuHost draws it once for the app.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/utils";

export type MenuItem = { label: string; hint?: string; danger?: boolean; disabled?: boolean; run: () => void } | "-";

let show: ((menu: { x: number; y: number; items: MenuItem[] }) => void) | null = null;

let last = { x: 0, y: 0 };
/** Second menu at the same spot, for choices like Reopen Editor With. */
export const openNextMenu = (items: MenuItem[]) => show?.({ ...last, items });

export function openMenu(e: ReactMouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  const target = e.currentTarget instanceof Element ? e.currentTarget : e.target instanceof Element ? e.target : null;
  const rect = target?.getBoundingClientRect();
  last = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: rect?.left ?? 0, y: rect?.bottom ?? 0 };
  show?.({ ...last, items });
}

/** A menu at a point of the screen, for menus that do not come from a right click. */
export const openMenuAt = (x: number, y: number, items: MenuItem[]) => { last = { x, y }; show?.({ x, y, items }); };

/** Menu items every file shares (copy path, reveal, add to chat), provided by the app. */
export const FileMenuContext = createContext<(path: string, folder: string, isFolder?: boolean) => MenuItem[]>(() => []);
export const useFileMenu = () => useContext(FileMenuContext);

export function MenuHost() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const ref = useRef<HTMLUListElement>(null);
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    show = (m) => { before.current = document.activeElement as HTMLElement | null; setMenu(m); };
    const keyboard = (e: KeyboardEvent) => {
      if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
      const target = document.activeElement as HTMLElement | null;
      if (!target || target.closest('[role="menu"]')) return;
      e.preventDefault();
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom }));
    };
    document.addEventListener("keydown", keyboard);
    return () => { show = null; document.removeEventListener("keydown", keyboard); };
  }, []);
  // Keep the menu inside the window, then focus it for the arrow keys.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return;
    el.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4))}px`;
    (el.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? el).focus();
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close(); };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("wheel", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true); window.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", close); window.removeEventListener("blur", close);
    };
  }, [menu]);
  if (!menu) return null;
  const dismiss = () => { setMenu(null); before.current?.focus(); };
  return createPortal(
    <ul ref={ref} role="menu" tabIndex={-1} onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
        if (e.key === "Tab") { setMenu(null); before.current?.focus(); return; }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const list = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const at = list.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowDown" ? at + 1 : at < 0 ? list.length - 1 : at - 1;
        list[(next + list.length) % list.length]?.focus();
      }}
      className="surface-raised fixed z-50 max-h-[calc(100vh-8px)] w-64 overflow-auto rounded-lg p-1 shadow-lg outline-none">
      {menu.items.map((item, i) => item === "-" ? <li key={i} role="separator" className="my-1 border-t line" /> : (
        <li key={i} role="none">
          <button role="menuitem" tabIndex={-1} disabled={item.disabled} onClick={() => { dismiss(); item.run(); }}
            className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-small outline-none hover:bg-accent focus:bg-accent disabled:pointer-events-none disabled:opacity-50", item.danger && "text-destructive")}>
            <span className="flex-1">{item.label}</span>
            {item.hint && <span className="text-tiny text-muted-foreground">{item.hint}</span>}
          </button>
        </li>
      ))}
    </ul>, document.body);
}
