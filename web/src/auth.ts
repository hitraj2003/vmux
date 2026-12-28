// Sign-in state of the Vmux provider profiles. The engine runs each provider's own CLI login; no tokens reach the UI.
import { useSyncExternalStore } from "react";
import { send } from "./engine";

export interface Auth { installed: boolean; signedIn: boolean | null; busy: boolean; error: string; signedInAt: number; link: string; account: string; signingOut: boolean }
export type AuthEvent =
  | { kind: "auth"; providers: { provider: string; installed: boolean; signed_in: boolean | null; account?: string }[] }
  | { kind: "logout"; provider: string; error: string }
  | { kind: "login_link"; provider: string; url: string }
  | { kind: "login_problem"; provider: string; error: string }
  | { kind: "login"; provider: string; error: string; stopped: boolean };

const blank: Auth = { installed: true, signedIn: null, busy: false, error: "", signedInAt: 0, link: "", account: "", signingOut: false };
export const PROVIDERS = ["Claude Code", "Codex"];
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
/** Signs the Vmux profile out; the terminal login stays. */
export function signOut(provider: string) {
  patch(provider, { signingOut: true, error: "" });
  send({ op: "logout", provider }).catch((error) => patch(provider, { signingOut: false, error: String(error) }));
}
/** Another account: sign out, then sign in again. */
export function switchAccount(provider: string) {
  pendingSwitch.add(provider);
  signOut(provider);
}
const pendingSwitch = new Set<string>();
/** Fresh status, for /account. */
export function recheckAuth() { checked = 0; checkAuth(); }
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
  if (event.kind === "auth") for (const p of event.providers) patch(p.provider, { installed: p.installed, signedIn: p.signed_in, account: p.account ?? "" });
  else if (event.kind === "logout") {
    patch(event.provider, { signingOut: false, error: event.error, ...(event.error ? {} : { signedIn: false, account: "", signedInAt: 0 }) });
    if (pendingSwitch.delete(event.provider) && !event.error) signIn(event.provider);
  }
  else if (event.kind === "login_link") patch(event.provider, { link: event.url });
  else if (event.kind === "login_problem") patch(event.provider, { error: event.error });
  else patch(event.provider, { busy: false, link: "", error: event.error, ...(event.error || event.stopped ? {} : { signedIn: true, signedInAt: Date.now() }) });
}
