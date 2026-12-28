// Theme, zoom and text size, applied to the page from the settings. Used by the main window and file windows.
import { useEffect } from "react";
import { flushSync } from "react-dom";
import { inTauri } from "../engine";
import { useVmuxSettings } from "./store";

export type Theme = "glass" | "minimal" | "ai";
export type Mode = "light" | "dark" | "system";
export interface Settings { theme: Theme; mode: Mode; showAgents: boolean; simulateLimit: boolean }

/** Setting that Ctrl+=, Ctrl+- and Ctrl+wheel change: key, default, min, max, step. */
export const textSize = (terminal: boolean) => terminal
  ? ["terminal.fontSize", 14, 6, 40, 1] as const : ["appearance.contentZoom", 100, 50, 250, 10] as const;

export function useSettings() {
  const store = useVmuxSettings();
  const settings: Settings = {
    theme: store.get<Theme>("theme"), mode: store.get<Mode>("mode"),
    showAgents: store.get<boolean>("showAgents"), simulateLimit: store.get<boolean>("simulateLimit"),
  };
  const reduceMotion = store.get<boolean>("appearance.reduceMotion");
  const reduceTransparency = store.get<boolean>("appearance.reduceTransparency");
  const zoom = store.get<number>("appearance.zoom") || 100;
  const contentZoom = store.get<number>("appearance.contentZoom") || 100;
  const glass = {
    windowOpacity: store.get<number>("glass.windowOpacity"), paneOpacity: store.get<number>("glass.paneOpacity"),
  };
  const material = store.get<string>("glass.material");
  useEffect(() => {
    const style = document.documentElement.style;
    style.setProperty("--glass-window-alpha", `${glass.windowOpacity}%`);
    style.setProperty("--glass-pane-alpha", `${glass.paneOpacity}%`);
  }, [glass.windowOpacity, glass.paneOpacity]);
  useEffect(() => {
    // Only the main window has a native backdrop; other themes are opaque, so turn it off there.
    if (!inTauri) return;
    const value = settings.theme === "glass" && !reduceTransparency ? material : "none";
    import("@tauri-apps/api/core").then(({ invoke }) => invoke("set_window_material", { material: value }))
      .catch((e) => console.warn("Window material failed", e));
  }, [material, settings.theme, reduceTransparency]);
  useEffect(() => { document.documentElement.style.setProperty("--content-zoom", String(contentZoom / 100)); }, [contentZoom]);
  useEffect(() => {
    // Whole-app zoom, like VS Code. WebView zoom keeps terminal mouse positions right, unlike CSS zoom.
    // If the WebView call is refused, fall back to CSS zoom so the shortcut still works.
    const css = () => { document.documentElement.style.zoom = String(zoom / 100); };
    if (inTauri) import("@tauri-apps/api/webview").then(({ getCurrentWebview }) => getCurrentWebview().setZoom(zoom / 100))
      .then(() => { document.documentElement.style.zoom = ""; }).catch((e) => { console.warn("WebView zoom failed, using CSS zoom", e); css(); });
    else css();
  }, [zoom]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.dataset.reduceMotion = String(!!reduceMotion);
    root.dataset.reducedTransparency = String(!!reduceTransparency);
    const query = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => { root.dataset.mode = settings.mode === "system" ? (query.matches ? "dark" : "light") : settings.mode; };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [settings.theme, settings.mode, reduceMotion, reduceTransparency]);
  const update = (patch: Partial<Settings>) => {
    const apply = () => flushSync(() => { for (const [k, v] of Object.entries(patch)) store.set(k, v, "user"); });
    // Theme and appearance changes crossfade; other settings apply at once.
    const visual = "theme" in patch || "mode" in patch;
    if (visual && document.startViewTransition && !reduceMotion && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      document.startViewTransition(apply);
    } else apply();
  };
  return [settings, update] as const;
}
