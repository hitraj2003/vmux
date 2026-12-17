// Sign-in state of the Vmux provider profiles. The engine runs each provider's own CLI login; no tokens reach the UI.
import { useSyncExternalStore } from "react";
import { send } from "./engine";

export interface Auth { installed: boolean; signedIn: boolean | null; busy: boolean; error: string; signedInAt: number; link: string }
export type AuthEvent =
  | { kind: "auth"; providers: { provider: string; installed: boolean; signed_in: boolean | null }[] }
  | { kind: "login_link"; provider: string; url: string }
  | { kind: "login_problem"; provider: string; error: string }
  | { kind: "login"; provider: string; error: string; stopped: boolean };

const blank: Auth = { installed: true, signedIn: null, busy: false, error: "", signedInAt: 0, link: "" };
let all: Record<string, Auth> = {};
let checked = 0;
const listeners = new Set<() => void>();
const patch = (provider: string, fields: Partial<Auth>) => {
  all = { ...all, [provider]: { ...(all[provider] ?? blank), ...fields } };
  listeners.forEach((run) => run());
};

export const useAuth = () => useSyncExternalStore((run) => { listeners.add(run); return () => { listeners.delete(run); }; }, () => all);

/** Each check starts both CLIs, so views that open close together share one. */
export function checkAuth() {
  if (Date.now() - checked < 30000) return;
  checked = Date.now();
  send({ op: "auth_status" }).catch(() => { checked = 0; });
}
export function signIn(provider: string) {
  patch(provider, { busy: true, error: "", link: "" });
  send({ op: "login", provider }).catch((error) => patch(provider, { busy: false, error: String(error) }));
}
const step = (provider: string, command: { op: string; code?: string }) => {
  patch(provider, { error: "" });
  send({ ...command, provider }).catch((error) => patch(provider, { error: String(error) }));
};
/** Opens the link in the default browser, for when the CLI could not open it or opened it behind other windows. */
export const openSignInPage = (provider: string) => step(provider, { op: "login_open" });
export const sendSignInCode = (provider: string, code: string) => step(provider, { op: "login_code", code });
export const signInProblem = (provider: string, error: string) => patch(provider, { error });
export const cancelSignIn = (provider: string) => { void send({ op: "cancel", id: `login:${provider}` }).catch(() => {}); };

export function onAuthEvent(event: AuthEvent) {
  if (event.kind === "auth") for (const p of event.providers) patch(p.provider, { installed: p.installed, signedIn: p.signed_in });
  else if (event.kind === "login_link") patch(event.provider, { link: event.url });
  else if (event.kind === "login_problem") patch(event.provider, { error: event.error });
  else patch(event.provider, { busy: false, link: "", error: event.error, ...(event.error || event.stopped ? {} : { signedIn: true, signedInAt: Date.now() }) });
}
