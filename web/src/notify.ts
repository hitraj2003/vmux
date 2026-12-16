// Windows desktop notifications and taskbar flashing, only while the Vmux window is not focused.
import { inTauri } from "./engine";

let permission: Promise<boolean> | null = null;

async function allowed() {
  if (!inTauri) return false;
  permission ??= (async () => {
    const n = await import("@tauri-apps/plugin-notification");
    if (await n.isPermissionGranted()) return true;
    return (await n.requestPermission()) === "granted";
  })().catch(() => false);
  return permission;
}

export async function desktopNotify(title: string, body: string, flash = true) {
  if (document.hasFocus()) return;
  if (inTauri && flash) {
    const { getCurrentWindow, UserAttentionType } = await import("@tauri-apps/api/window");
    getCurrentWindow().requestUserAttention(UserAttentionType.Informational).catch(() => {});
  }
  if (!(await allowed())) return;
  const { sendNotification } = await import("@tauri-apps/plugin-notification");
  sendNotification({ title, body });
}
