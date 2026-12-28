import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { keep } from "../storage";
import { cancelSignIn, checkAuth, openSignInPage, sendSignInCode, signIn, signInProblem, signOut, switchAccount, useAuth } from "../auth";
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
          {done ? "Try the message again." : auth?.busy ? auth.link ? "Finish signing in from your browser. If no page opened, open it here or copy the link." : "Starting the sign-in." : "Vmux keeps its own login, separate from your terminal."}
        </p>
        {auth?.error && <p role="alert" className="text-small text-destructive">{auth.error}</p>}
      </div>
      {auth?.busy ? <Button onClick={() => cancelSignIn(provider)}>Cancel</Button>
        : !done && <Button variant="primary" onClick={() => signIn(provider)}>Sign in to {provider === "Codex" ? "Codex" : "Claude"}</Button>}
      {onHide && !auth?.busy && <IconButton label={`Hide ${provider} sign-in`} onClick={onHide}><X className="size-4" /></IconButton>}
      {auth?.busy && auth.link && <SignInLink provider={provider} link={auth.link} />}
    </div>
  );
}

function SignInLink({ provider, link }: { provider: string; link: string }) {
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState("");
  const copy = () => navigator.clipboard.writeText(link).then(() => setCopied(true), (e) => signInProblem(provider, `Could not copy the link. ${e}`));
  return (
    <div className="flex basis-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => openSignInPage(provider)}>Open sign-in page</Button>
        <Button onClick={copy}>{copied ? "Link copied" : "Copy link"}</Button>
      </div>
      {provider !== "Codex" && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); sendSignInCode(provider, code); setCode(""); }}>
          <input value={code} onChange={(e) => setCode(e.target.value)} aria-label="Sign-in code" placeholder="If the page shows a code, paste it here" autoComplete="off" spellCheck={false}
            className="h-8 min-w-0 flex-1 basis-48 rounded-md border line bg-transparent px-2 text-small outline-none placeholder:text-muted-foreground focus:border-primary" />
          <Button type="submit" disabled={!code.trim()}>Submit code</Button>
        </form>
      )}
    </div>
  );
}

/** One provider's account in Settings and for /account: who is signed in, with Switch account and Sign out. */
export function Account({ provider }: { provider: string }) {
  const auth = useAuth()[provider];
  useEffect(checkAuth, []);
  if (!auth?.installed) return null;
  if (auth.busy || auth.signedIn !== true) return <SignIn provider={provider} failedAt={auth.signedIn === false ? 0 : undefined} />;
  return (
    <div data-account={provider} className="mb-2 flex flex-wrap items-center gap-3 rounded-xl border line px-4 py-3">
      <ProviderIcon provider={provider} className="size-5" />
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-body font-medium">Signed in to {provider}</p>
        <p className="text-small text-muted-foreground">{auth.account || "Account details not available."}</p>
        {auth.error && <p role="alert" className="text-small text-destructive">{auth.error}</p>}
      </div>
      <Button disabled={auth.signingOut} onClick={() => switchAccount(provider)}>Switch account</Button>
      <Button disabled={auth.signingOut} onClick={() => signOut(provider)}>{auth.signingOut ? "Signing out" : "Sign out"}</Button>
    </div>
  );
}

/** Above the new-session composer. A provider the user does not use can be hidden; Settings > Agents still offers it. */
export function SignInNotices() {
  const [hidden, setHidden] = useState(readHidden);
  const hide = (provider: string) => { const next = [...hidden, provider]; keep(HIDDEN, JSON.stringify(next)); setHidden(next); };
  return <>{["Claude Code", "Codex"].filter((p) => !hidden.includes(p)).map((p) => <SignIn key={p} provider={p} onHide={() => hide(p)} />)}</>;
}
