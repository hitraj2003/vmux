// Chat input, after KokonutUI's AI Prompt (MIT, https://kokonutui.com/docs/ai/ai-prompt): file chips that can be
// picked, dropped or pasted, an effort control, Stop while the agent works, and ArrowUp for the last message.
// Colors use the Vmux theme tokens, and the "/" menu is Vmux's own skill menu.
import { ArrowUp, FileText, ListPlus, Plus, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { listFiles } from "../api";
import { inTauri, send } from "../engine";
import { cn } from "../lib/utils";
import { isInside } from "./file-watch";
import { atQuery, matchFiles, withFolders } from "./file-match";
import { matchSkills, SkillMenu, slashQuery, useSkills, type Skill } from "./skill-menu";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const MARK = "\n\nAttached files:\n";
const MAX_FILE = 20 * 1024 * 1024;

/** Splits a sent message into its text and the files added to it. */
export function splitAttachments(message: string) {
  const at = message.lastIndexOf(MARK);
  if (at < 0) return { text: message, files: [] as string[] };
  return { text: message.slice(0, at), files: message.slice(at + MARK.length).split("\n").map((l) => l.replace(/^- /, "").split(/[\\/]/).pop()!).filter(Boolean) };
}

/** Full paths of the files sent with a message. */
export const attachedPaths = (message: string) => { const at = message.lastIndexOf(MARK); return at < 0 ? [] : message.slice(at + MARK.length).split("\n").map((line) => line.replace(/^- /, "")).filter(Boolean); };

const formatSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** Saves a file where the agent can read it; the web page does not know where a dropped file came from. */
async function upload(file: File, folder?: string) {
  if (!folder) throw new Error("Choose a workspace folder before attaching files.");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error(`${file.name} could not be read. Folders cannot be attached.`));
    reader.readAsDataURL(file);
  });
  const id = `attach-${Date.now()}-${Math.random()}`;
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => done(() => reject(new Error("Vmux did not save the file. Restart Vmux and try again."))), 20000);
    const on = (e: Event) => {
      const answer = (e as CustomEvent<{ id: string; path?: string; error?: string }>).detail;
      if (answer.id === id) done(() => (answer.path ? resolve(answer.path) : reject(new Error(answer.error || "The file could not be saved."))));
    };
    const done = (end: () => void) => { clearTimeout(timer); window.removeEventListener("wmux:attached", on); end(); };
    window.addEventListener("wmux:attached", on);
    send({ op: "attach", id, name: file.name || "pasted.png", data, folder })
      .catch((error) => done(() => reject(error)));
  });
}

interface Attachment { id: number; file: File; path?: string; error?: string }

function AttachmentChip({ item, onRemove }: { item: Attachment; onRemove: () => void }) {
  const [preview, setPreview] = useState("");
  useEffect(() => {
    if (!item.file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(item.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [item.file]);
  return (
    <motion.li layout="position" initial={{ opacity: 0, y: 4, filter: "blur(2px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      exit={{ opacity: 0, filter: "blur(2px)", transition: { duration: 0.12, ease: EASE_OUT } }} transition={{ duration: 0.2, ease: EASE_OUT }}
      title={item.error ?? item.file.name}
      className={cn("flex h-11 max-w-52 items-center gap-2 rounded-lg border line bg-muted py-1 pr-1 pl-1", item.error && "border-destructive")}>
      <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-accent text-muted-foreground">
        {preview ? <img alt="" src={preview} className="size-full object-cover" /> : <FileText className="size-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-small">{item.file.name || "Pasted image"}</span>
        <span className={cn("block truncate text-tiny tabular-nums", item.error ? "text-destructive" : "text-muted-foreground")}>{item.error ?? (item.path ? formatSize(item.file.size) : "Adding…")}</span>
      </span>
      <button type="button" aria-label={`Remove ${item.file.name}`} onClick={onRemove} className="interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-3" /></button>
    </motion.li>
  );
}

export const EFFORT: Record<string, [string, string]> = {
  low: ["Low", "Answers right away"], medium: ["Medium", "Thinks briefly first"], high: ["High", "Thinks longer on hard problems"],
  xhigh: ["Extra high", "Thinks much longer, uses more tokens"], max: ["Max", "No limit on thinking"], ultra: ["Ultra", "The most this model offers"],
};
const ORDER = Object.keys(EFFORT);

/** The level to use with a model: the same, or the nearest one below it. Unset is Medium. */
export const carryEffort = (effort: string | undefined, efforts: string[]) => {
  if (!efforts.length) return undefined;
  const want = effort || "medium";
  if (efforts.includes(want)) return want;
  return efforts.filter((e) => ORDER.indexOf(e) <= ORDER.indexOf(want)).pop() ?? efforts[0];
};

/** The next effort to the left or right. */
export function effortStep(effort: string | undefined, efforts: string[], by: 1 | -1) {
  const at = Math.max(0, efforts.indexOf(carryEffort(effort, efforts) ?? ""));
  return efforts[Math.min(efforts.length - 1, Math.max(0, at + by))];
}

/** A file or folder named in a message, the way Claude Code and Codex read it. */
export const mention = (path: string) => { const at = path.replace(/\\/g, "/"); return /\s/.test(at) ? `@"${at}"` : `@${at}`; };

/** Inputs on screen, so "add to chat" actions find the one used last. */
export const composers = new Set<{ area: () => HTMLTextAreaElement | null; insert: (text: string) => void; used: number }>();

export function PromptInput({ draft, onRewind, effort, folder, onSubmit, onStop, disabled, running, placeholder, queue, top, children }: {
  /** Text to put in the box, once per object. `instead` limits it to a box that still holds that text. */
  draft?: { text: string; instead?: string };
  /** Escape twice in an empty box. */
  onRewind?: () => void;
  /** The task's effort, where the /model list starts. */
  effort?: string;
  folder?: string;
  onSubmit: (text: string) => void; onStop?: () => void; disabled?: boolean; running?: boolean; placeholder: string;
  /** Waiting messages, drawn above the text. */
  queue?: ReactNode; children?: ReactNode;
  /** Folder and branch chips, drawn at the top inside the box. */
  top?: ReactNode;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [dropping, setDropping] = useState(false);
  const nextId = useRef(0);
  const lastSent = useRef("");
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const still = useReducedMotion();
  const entry = useRef({
    area: () => area.current, used: 0,
    insert: (added: string) => { setText((t) => `${t}${t && !/\s$/.test(t) ? " " : ""}${added}${added.endsWith("\n") ? "" : " "}`); requestAnimationFrame(() => area.current?.focus()); },
  });
  useEffect(() => { const c = entry.current; composers.add(c); return () => { composers.delete(c); }; }, []);

  useEffect(() => {
    if (!draft) return;
    setText((now) => (draft.instead !== undefined ? (now.trim() === draft.instead.trim() ? draft.text : now) : now.trim() ? `${draft.text}\n\n${now}` : draft.text));
    requestAnimationFrame(() => { const el = area.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); });
  }, [draft]);
  const escaped = useRef(0);

  const skills = useSkills();
  const query = slashQuery(text);
  const menuId = useId();
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  /** Effort picked with Left and Right in the /model list. */
  const [menuEffort, setMenuEffort] = useState<string | undefined>(undefined);
  // "@" lists the files and folders of the task's folder.
  const [caret, setCaret] = useState(0);
  const at = folder ? atQuery(text, caret) : null, asking = at !== null;
  const [paths, setPaths] = useState<string[]>([]);
  useEffect(() => {
    if (!asking) return;
    let live = true;
    listFiles(folder!).then((list) => { if (live) setPaths(withFolders(list)); }, () => { if (live) setPaths([]); });
    return () => { live = false; };
  }, [asking, folder]);
  const typing = query ?? at?.query ?? null;
  const found = useMemo(() => (at ? matchFiles(paths, at.query, 30).map((name): Skill => ({ name, kind: "file", description: "", scope: "", providers: [] })) : []), [paths, at?.query, asking]);
  const menu = dismissed ? [] : query !== null ? matchSkills(skills, query) : found;
  useEffect(() => { setPick(0); if (typing === null) setDismissed(false); }, [typing]);
  useEffect(() => { if (query === null) setMenuEffort(effort); }, [query, effort]);
  const choose = (skill: Skill) => {
    if (skill.kind === "file") {
      if (!at) return;
      const name = `${mention(skill.name.replace(/[\\/]$/, ""))} `, end = at.from + name.length;
      setText(text.slice(0, at.from) + name + text.slice(caret).replace(/^ /, ""));
      setCaret(end);
      requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(end, end); });
      return;
    }
    if (skill.submit) { if (!disabled) { const e = skill.efforts?.length ? carryEffort(menuEffort, skill.efforts) : undefined; onSubmit(`/${skill.name}${e ? ` ${e}` : ""}`); setText(""); } return; }
    setText(`/${skill.name} `); requestAnimationFrame(() => area.current?.focus());
  };

  const addFiles = (list: FileList | File[]) => {
    if (disabled) return;
    const added = Array.from(list).map((file): Attachment => ({
      id: nextId.current++, file, error: !inTauri ? "Files work only in the Vmux app" : file.size > MAX_FILE ? "Larger than 20 MB" : undefined,
    }));
    setFiles((all) => [...all, ...added]);
    for (const item of added) {
      if (item.error) continue;
      const patch = (change: Partial<Attachment>) => setFiles((all) => all.map((f) => (f.id === item.id ? { ...f, ...change } : f)));
      upload(item.file, folder).then((path) => patch({ path }), (e) => patch({ error: e instanceof Error ? e.message : String(e) }));
    }
  };
  const ready = files.filter((f) => f.path);
  const adding = files.some((f) => !f.path && !f.error);
  const canSend = !disabled && !adding && (!!text.trim() || ready.length > 0);
  const submit = () => {
    if (!canSend) return;
    const value = text.trim();
    lastSent.current = value;
    onSubmit(`${value || "Look at the attached files."}${ready.length ? `${MARK}${ready.map((f) => `- ${f.path}`).join("\n")}` : ""}`);
    setText("");
    setFiles([]);
  };
  const PATHS = "application/x-vmux-paths";
  const hasFiles = (e: React.DragEvent) => !disabled && (e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes(PATHS));
  /** Files from the tree go in as "@path", which the agent reads from the folder; files from Windows are attached. */
  const dropped = (e: React.DragEvent) => {
    const paths = e.dataTransfer.getData(PATHS);
    if (!paths) { addFiles(e.dataTransfer.files); return; }
    const from = JSON.parse(paths) as { root: string; paths: string[] };
    entry.current.insert(from.paths.map((path) => mention(folder && isInside(path, folder) ? path.slice(folder.length + 1) : path)).join(" "));
  };

  return (
    <div className="surface-raised relative rounded-xl"
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDropping(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(e) => { if (hasFiles(e)) { e.preventDefault(); setDropping(false); dropped(e); } }}>
      {running && <div className="run-line" aria-hidden />}
      <SkillMenu id={menuId} items={menu} active={pick} onPick={choose} onHover={setPick} effort={menuEffort} />
      <span role="status" className="sr-only">{query !== null && !dismissed && !menu.length ? "No matching skills or commands." : at && !dismissed && !menu.length && paths.length ? "No matching files." : ""}</span>
      {queue}
      {top && <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3">{top}</div>}
      <AnimatePresence initial={false}>
        {files.length > 0 && (
          <motion.div className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: still ? 0 : 0.2, ease: EASE_OUT }}>
            <ul aria-label="Attachments" className="flex flex-wrap gap-2 px-3 pt-3">
              <AnimatePresence initial={false} mode="popLayout">
                {files.map((f) => <AttachmentChip key={f.id} item={f} onRemove={() => { setFiles((all) => all.filter((x) => x.id !== f.id)); area.current?.focus(); }} />)}
              </AnimatePresence>
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="prompt-text">
      <textarea
        ref={area} value={text} disabled={disabled} rows={2} placeholder={placeholder} aria-label="Message" aria-expanded={menu.length > 0} aria-controls={menu.length ? menuId : undefined}
        aria-activedescendant={menu[pick] ? `${menuId}-${pick}` : undefined} aria-autocomplete="list"
        onFocus={() => { entry.current.used = Date.now(); }}
        onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } }}
        onKeyDown={(e) => {
          // Enter that confirms an input method candidate must not send.
          if (e.nativeEvent.isComposing) return;
          if (typing !== null && !dismissed && e.key === "Escape" && (query !== null || menu.length)) { e.preventDefault(); setDismissed(true); return; }
          if (menu.length) {
            if (e.key === "ArrowDown") { e.preventDefault(); setPick((p) => (p + 1) % menu.length); return; }
            if (e.key === "ArrowUp") { e.preventDefault(); setPick((p) => (p - 1 + menu.length) % menu.length); return; }
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(menu[pick]); return; }
            if (e.key === "Escape") { e.preventDefault(); setDismissed(true); return; }
            const levels = menu[pick]?.efforts;
            if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && levels?.length) { e.preventDefault(); setMenuEffort((p) => effortStep(carryEffort(p, levels), levels, e.key === "ArrowRight" ? 1 : -1)); return; }
          }
          if (e.key === "ArrowUp" && !text && lastSent.current) { e.preventDefault(); setText(lastSent.current); return; }
          if (e.key === "Escape" && running && onStop) { e.preventDefault(); onStop(); return; }
          if (e.key === "Escape" && onRewind && !text) {
            e.preventDefault();
            const twice = Date.now() - escaped.current < 600;
            escaped.current = twice ? 0 : Date.now();
            if (twice) onRewind();
            return;
          }
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
        }}
        className="content-zoom block field-sizing-content max-h-60 min-h-16 w-full resize-none bg-transparent px-4 pt-3 text-body outline-none placeholder:text-muted-foreground"
      />
      </div>
      <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
        <input ref={picker} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        <button type="button" aria-label="Attach files" title="Attach files, or drop or paste them" disabled={disabled} onClick={() => picker.current?.click()}
          className="interactive flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><Plus className="size-4" /></button>
        {children}
        <span className="flex-1" />
        {running && canSend && (
          <button type="button" aria-label="Queue message" title="Queue message (Enter)" onClick={submit}
            className="interactive flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><ListPlus className="size-4" /></button>
        )}
        <SendButton responding={!!running && !!onStop} canSend={canSend} onSend={submit} onStop={() => onStop?.()} />
      </div>
      <div aria-hidden className={cn("pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border border-dashed border-primary bg-background/85 text-small text-primary transition-opacity duration-150", dropping ? "opacity-100" : "opacity-0")}>
        Drop files to add them
      </div>
    </div>
  );
}

/** One button with two faces that crossfade: Send and Stop. */
function SendButton({ responding, canSend, onSend, onStop }: { responding: boolean; canSend: boolean; onSend: () => void; onStop: () => void }) {
  const face = "absolute inset-0 flex items-center justify-center transition-[opacity,filter] duration-200";
  return (
    <button type="button" aria-label={responding ? "Stop" : "Send"} title={responding ? "Stop (Esc)" : "Send (Enter)"} disabled={!responding && !canSend} onClick={responding ? onStop : onSend}
      className={cn("interactive relative size-8 shrink-0 rounded-md bg-primary text-primary-foreground hover:opacity-90", !responding && !canSend && "opacity-50")}>
      <span aria-hidden className={cn(face, responding ? "opacity-0 blur-[2px]" : "opacity-100")}><ArrowUp className="size-4" /></span>
      <span aria-hidden className={cn(face, responding ? "opacity-100" : "opacity-0 blur-[2px]")}><span className="size-2.5 bg-current" /></span>
    </button>
  );
}

/** Files shown in a sent message. */
export function SentFiles({ files }: { files: string[] }) {
  if (!files.length) return null;
  return <span className="mt-2 flex flex-wrap gap-1">{files.map((f, i) => <span key={i} className="flex items-center gap-1 rounded-md border line px-2 py-0.5 text-tiny"><FileText className="size-3" />{f}</span>)}</span>;
}
