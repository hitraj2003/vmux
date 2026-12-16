import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { cancelSignIn, checkAuth, signIn, useAuth } from "../auth";
import { Button, IconButton } from "../ui";
import { ProviderIcon } from "./provider-icon";

const HIDDEN = "wmux.signInHidden";
const readHidden = (): string[] => { try { const v = JSON.parse(localStorage.getItem(HIDDEN) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };

/** Sign-in row for one provider. `failedAt` is the time of a turn that a missing or expired login stopped: the row then
 *  shows even if the CLI still reports a login, until a sign-in finishes after it. */
export function SignIn({ provider, failedAt, onHide }: { provider: string; failedAt?: number; onHide?: () => void }) {
  const auth = useAuth()[provider];
  useEffect(checkAuth, []);
  const done = failedAt !== undefined && (auth?.signedInAt ?? 0) > failedAt;
  if (!done && !auth?.busy && !auth?.error && failedAt === undefined && (!auth?.installed || auth.signedIn !== false)) return null;
  return (
    <div data-sign-in={provider} className="mb-2 flex flex-wrap items-center gap-3 rounded-xl border line px-4 py-3">
      <ProviderIcon provider={provider} className="size-5" />
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-body font-medium">{done ? `Signed in to ${provider}` : `${provider} needs a sign-in`}</p>
        <p role="status" className="text-small text-muted-foreground">
          {done ? "Try the message again." : auth?.busy ? "Finish signing in from the browser window that opened." : "Vmux keeps its own login, separate from your terminal."}
        </p>
        {!auth?.busy && auth?.error && <p role="alert" className="text-small text-destructive">{auth.error}</p>}
      </div>
      {auth?.busy ? <Button onClick={() => cancelSignIn(provider)}>Cancel</Button>
        : !done && <Button variant="primary" onClick={() => signIn(provider)}>Sign in to {provider === "Codex" ? "Codex" : "Claude"}</Button>}
      {onHide && !auth?.busy && <IconButton label={`Hide ${provider} sign-in`} onClick={onHide}><X className="size-4" /></IconButton>}
    </div>
  );
}

/** Above the new-session composer. A provider the user does not use can be hidden; Settings > Agents still offers it. */
export function SignInNotices() {
  const [hidden, setHidden] = useState(readHidden);
  const hide = (provider: string) => { const next = [...hidden, provider]; localStorage.setItem(HIDDEN, JSON.stringify(next)); setHidden(next); };
  return <>{["Claude Code", "Codex"].filter((p) => !hidden.includes(p)).map((p) => <SignIn key={p} provider={p} onHide={() => hide(p)} />)}</>;
}
