// Settings store: defaults, then the user's settings.json, then the open folder's .vmux/settings.json.
// Writes go to one scope and are saved a moment later. Old localStorage settings move into the user file once.
// Each file has its own pending save. A failed save stays dirty and can be retried. Values that do not
// match the schema are hidden from the app but kept in the file, and a file that is not valid JSON is never overwritten.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { settingsRead, settingsWrite } from "../api";
import { DEFAULTS, SETTINGS } from "./schema";

type Values = Record<string, unknown>;
export type Scope = "user" | "folder";

export interface SaveError { scope: Scope; message: string }

interface Store {
  values: Values;
  user: Values;
  folderValues: Values;
  folder: string;
  get: <T>(key: string) => T;
  set: (key: string, value: unknown, scope?: Scope) => void;
  reset: (key: string, scope: Scope) => void;
  setFolder: (folder: string) => void;
  loaded: boolean;
  /** True once the open folder's settings file has been read. Folder edits wait for it. */
  folderReady: boolean;
  /** Problems found while reading the files, and failed saves. Shown on the Settings page. */
  problems: string[];
  saveError: SaveError | null;
  retrySave: () => void;
  /** Re-reads both settings files from disk. No-op while edits are waiting to be saved. */
  reload: () => void;
}

const Ctx = createContext<Store | null>(null);

const isObject = (v: unknown): v is Values => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" ? v : null);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const BY_KEY = new Map(SETTINGS.map((d) => [d.key, d]));

/** Why `value` is not valid for `key`, or "" when it is. Keys the schema does not list are checked by hand or accepted. */
function invalid(key: string, value: unknown): string {
  if (key === "agents.custom") {
    if (!Array.isArray(value)) return "must be a list";
    return value.every((a) => isObject(a) && ["id", "name", "command"].every((k) => text(a[k]) !== null)
      && ["args", "env"].every((k) => a[k] === undefined || text(a[k]) !== null)) ? "" : "has an entry that is not a custom agent";
  }
  const def = BY_KEY.get(key);
  if (!def) return "";
  const t = def.type;
  if (t.kind === "switch") return typeof value === "boolean" ? "" : "must be true or false";
  if (t.kind === "text") return typeof value === "string" ? "" : "must be text";
  if (t.kind === "select") return typeof value === "string" && t.options.some((o) => o.value === value) ? "" : `must be one of ${t.options.map((o) => o.value).join(", ")}`;
  return typeof value === "number" && Number.isFinite(value) && value >= t.min && value <= t.max ? "" : `must be a number from ${t.min} to ${t.max}`;
}

interface Parsed {
  /** Valid values, safe to use. */
  values: Values;
  /** Entries that failed validation. Kept so a save does not destroy them. */
  rejected: Values;
  problems: string[];
  /** The file is not a JSON object. Saving would destroy it, so writes are blocked. */
  blocked: boolean;
}

const parse = (raw: string, label: string, folderFile = false): Parsed => {
  const out: Parsed = { values: {}, rejected: {}, problems: [], blocked: false };
  if (!raw.trim()) return out;
  let data: unknown;
  try { data = JSON.parse(raw); } catch (e) {
    out.problems.push(`${label} settings.json is not valid JSON (${message(e)}). It is left unchanged and edits are not saved until you fix it.`);
    out.blocked = true;
    return out;
  }
  if (!isObject(data)) {
    out.problems.push(`${label} settings.json must be a JSON object. It is left unchanged and edits are not saved until you fix it.`);
    out.blocked = true;
    return out;
  }
  for (const [key, value] of Object.entries(data)) {
    // User-only settings in a folder file never apply. They stay in the file untouched.
    if (folderFile && BY_KEY.get(key)?.userOnly) { out.rejected[key] = value; continue; }
    const why = invalid(key, value);
    if (why) { out.rejected[key] = value; out.problems.push(`${label} setting "${key}" ${why}. It is ignored and left in the file.`); }
    else out.values[key] = value;
  }
  return out;
};

interface Pending { scope: Scope; where: string; values: Values; rejected: Values; timer?: ReturnType<typeof setTimeout> }
interface FileState { folder: string; parsed: Parsed }
const EMPTY: Parsed = { values: {}, rejected: {}, problems: [], blocked: false };

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [userFile, setUserFile] = useState<Parsed | null>(null);
  const [folderFile, setFolderFile] = useState<FileState | null>(null);
  const [folder, setFolder] = useState("");
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  // Current snapshots for synchronous edits.
  const userRef = useRef<Parsed>(EMPTY);
  const folderRef = useRef<FileState | null>(null);
  userRef.current = userFile ?? EMPTY;
  folderRef.current = folderFile;
  const pending = useRef(new Map<string, Pending>());
  const chain = useRef(new Map<string, Promise<unknown>>());
  const failed = useRef(new Set<string>());
  const channel = useRef<BroadcastChannel | null>(null);

  const write = useCallback((key: string) => {
    const p = pending.current.get(key);
    if (!p) return Promise.resolve();
    clearTimeout(p.timer);
    p.timer = undefined;
    const body = JSON.stringify({ ...p.rejected, ...p.values }, null, 2);
    const prev = chain.current.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => settingsWrite(p.scope === "folder" ? p.where : undefined, body)).then(
      () => {
        // Newer edits stay pending; only a snapshot that was just written is clean.
        if (pending.current.get(key) === p && !p.timer) pending.current.delete(key);
        failed.current.delete(key);
        if (!failed.current.size) setSaveError(null);
      },
      (e) => { failed.current.add(key); setSaveError({ scope: p.scope, message: message(e) }); },
    );
    chain.current.set(key, run);
    return run;
  }, []);

  const save = useCallback((scope: Scope, parsed: Parsed, values: Values, where: string) => {
    if (scope === "user") channel.current?.postMessage(values);
    const key = `${scope}:${scope === "folder" ? where.toLowerCase() : ""}`;
    const old = pending.current.get(key);
    if (old) clearTimeout(old.timer);
    const p: Pending = { scope, where, values, rejected: parsed.rejected };
    p.timer = setTimeout(() => { void write(key); }, 300);
    pending.current.set(key, p);
  }, [write]);

  const retrySave = useCallback(() => { [...failed.current].forEach((key) => { void write(key); }); }, [write]);

  // Write everything still waiting when the provider goes away or the page closes.
  useEffect(() => {
    const flush = () => { [...pending.current.keys()].forEach((key) => { void write(key); }); };
    window.addEventListener("beforeunload", flush);
    window.addEventListener("vmux-closing", flush);
    return () => { window.removeEventListener("beforeunload", flush); window.removeEventListener("vmux-closing", flush); flush(); };
  }, [write]);

  useEffect(() => {
    let live = true;
    settingsRead().then((raw) => {
      let parsed = parse(raw, "User");
      // One-time move of the old localStorage settings into settings.json.
      const legacy = localStorage.getItem("wmux.settings");
      if (legacy && !parsed.blocked && !Object.keys(parsed.values).length && !Object.keys(parsed.rejected).length) {
        const old = parse(legacy, "Old");
        parsed = { ...old, problems: [...parsed.problems, ...old.problems], blocked: false };
        if (!old.blocked) settingsWrite(undefined, JSON.stringify({ ...old.rejected, ...old.values }, null, 2)).catch((e) => setSaveError({ scope: "user", message: message(e) }));
      }
      if (live) setUserFile(parsed);
    }).catch((e) => {
      // An unread file must not be saved over, so block writes.
      if (live) setUserFile({ ...EMPTY, blocked: true, problems: [`Could not read user settings.json: ${message(e)}`] });
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!folder) { setFolderFile(null); return; }
    let live = true;
    setFolderFile(null);
    settingsRead(folder).then((raw) => { if (live) setFolderFile({ folder, parsed: parse(raw, "Folder", true) }); })
      .catch((e) => { if (live) setFolderFile({ folder, parsed: { ...EMPTY, blocked: true, problems: [`Could not read folder settings.json: ${message(e)}`] } }); });
    return () => { live = false; };
  }, [folder]);

  useEffect(() => {
    const c = new BroadcastChannel("wmux.settings");
    c.onmessage = (ev) => {
      if (!isObject(ev.data)) return;
      const parsed = parse(JSON.stringify(ev.data), "User");
      setUserFile((prev) => ({ ...parsed, rejected: prev?.rejected ?? {}, blocked: prev?.blocked ?? false }));
    };
    channel.current = c;
    return () => c.close();
  }, []);

  const folderReady = !!folder && folderFile?.folder === folder;
  const folderParsed = folderReady ? folderFile!.parsed : EMPTY;
  const user = userFile?.values ?? EMPTY.values;
  const folderValues = folderParsed.values;

  const edit = useCallback((scope: Scope, change: (prev: Values) => Values) => {
    if (scope === "folder") {
      const file = folderRef.current;
      if (!file || file.parsed.blocked || file.folder !== folder) return;
      const values = change(file.parsed.values);
      const parsed = { ...file.parsed, values };
      folderRef.current = { folder: file.folder, parsed };
      setFolderFile(folderRef.current);
      save("folder", parsed, values, file.folder);
    } else {
      const file = userRef.current;
      if (file.blocked) return;
      const values = change(file.values);
      const parsed = { ...file, values };
      userRef.current = parsed;
      setUserFile(parsed);
      save("user", parsed, values, "");
    }
  }, [folder, save]);

  const set = useCallback((key: string, value: unknown, scope: Scope = "user") => {
    if (invalid(key, value)) return;
    if (scope === "folder" && BY_KEY.get(key)?.userOnly) return;
    edit(scope, (prev) => ({ ...prev, [key]: value }));
  }, [edit]);
  const reset = useCallback((key: string, scope: Scope) => {
    edit(scope, (prev) => { const { [key]: _, ...next } = prev; return next; });
  }, [edit]);

  // Replaces both snapshots from disk without writing. Skipped while edits wait to be saved, so none are lost.
  const reload = useCallback(() => {
    if (pending.current.size) return;
    settingsRead().then((raw) => setUserFile(parse(raw, "User")))
      .catch((e) => setUserFile({ ...EMPTY, blocked: true, problems: [`Could not read user settings.json: ${message(e)}`] }));
    if (folder) settingsRead(folder).then((raw) => setFolderFile({ folder, parsed: parse(raw, "Folder", true) }))
      .catch((e) => setFolderFile({ folder, parsed: { ...EMPTY, blocked: true, problems: [`Could not read folder settings.json: ${message(e)}`] } }));
  }, [folder]);

  const values = useMemo(() => ({ ...DEFAULTS, ...user, ...folderValues }), [user, folderValues]);
  const problems = useMemo(() => [...(userFile?.problems ?? []), ...folderParsed.problems], [userFile, folderParsed]);
  const store: Store = {
    values, user, folderValues, folder, set, reset, setFolder, loaded: userFile !== null, folderReady, problems, saveError, retrySave, reload,
    get: <T,>(key: string) => values[key] as T,
  };
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useVmuxSettings() {
  const store = useContext(Ctx);
  if (!store) throw new Error("useVmuxSettings needs SettingsProvider");
  return store;
}

/** Reloads both files, for after settings.json was edited by hand. */
export function useReloadSettings() {
  return useVmuxSettings().reload;
}
