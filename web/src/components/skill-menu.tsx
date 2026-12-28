// "/" menu in the composer: lists skills and slash commands from the user's and the folder's skill folders.
// The same list shows files after "@". Picking a skill inserts "/name ". Codex runs skills as "$name", so the run converts the prefix for Codex.
import { AnimatePresence, motion } from "motion/react";
import { File, Folder, SquareSlash } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef } from "react";
import { cn } from "../lib/utils";
import { small } from "../ui";
import { carryEffort, EFFORT } from "./prompt-input";

export interface Skill { name: string; codexName?: string; description: string; scope: string; providers: string[]; kind: "skill" | "command" | "file"; builtIn?: boolean; submit?: boolean;
  /** On a model in the /model list: its effort levels, chosen with Left and Right. */
  efforts?: string[] }

export const SkillsContext = createContext<Skill[]>([]);
export const useSkills = () => useContext(SkillsContext);

/** The "/word" being typed at the start of the message, or null. */
export function slashQuery(text: string) {
  const match = /^\/([\w:.-]*|model [^\n]*)$/.exec(text);
  return match ? match[1] : null;
}

export function matchSkills(skills: Skill[], query: string) {
  const q = query.toLowerCase();
  // "/model" also offers each model; they stay out of the general list.
  if (q.startsWith("model ")) return skills.filter((s) => s.submit && s.name.toLowerCase().includes(q.trim()) && s.name.toLowerCase() !== "model");
  return skills
    .filter((s) => !s.submit || !s.name.startsWith("model ") || q === "model")
    .filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
    .slice(0, 50);
}

export function SkillMenu({ items, active, onPick, onHover, effort, id: suppliedId }: { id?: string; items: Skill[]; active: number; onPick: (s: Skill) => void; onHover: (i: number) => void; effort?: string }) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const level = (s: Skill) => { const e = carryEffort(effort, s.efforts!)!; return EFFORT[e]?.[0] ?? e; };
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);
  return (
    <AnimatePresence>
      {items.length > 0 && (
        <motion.ul id={id} ref={list} role="listbox" aria-label={items[0].kind === "file" ? "Files" : "Skills"}
          initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={small}
          className="surface-raised absolute inset-x-0 bottom-full z-30 mb-2 max-h-72 overflow-auto rounded-lg p-1 shadow-lg">
          {items.map((s, i) => s.kind === "file" ? (
            <li key={s.name} id={`${id}-${i}`} data-index={i} role="option" aria-selected={i === active} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(s)} onMouseEnter={() => onHover(i)}
              className={cn("flex cursor-pointer items-center gap-2 rounded-md px-2 py-1", i === active && "bg-accent")}>
              {/[\\/]$/.test(s.name) ? <Folder className="size-4 shrink-0 text-muted-foreground" /> : <File className="size-4 shrink-0 text-muted-foreground" />}
              <span className="shrink-0 text-small">{s.name.split(/[\\/]/).filter(Boolean).pop()}</span>
              <span className="truncate text-tiny text-muted-foreground">{s.name.replace(/\\/g, "/")}</span>
            </li>
          ) : (
            <li key={s.name} id={`${id}-${i}`} data-index={i} role="option" aria-selected={i === active}>
              <button tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(s)} onMouseEnter={() => onHover(i)}
                className={cn("flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left", i === active && "bg-accent")}>
                <SquareSlash className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-small font-medium">/{s.name}
                    {s.efforts?.length ? <span className="ml-auto flex items-center gap-1 text-tiny font-normal">{i === active && <span className="text-muted-foreground">←</span>}{level(s)}{i === active && <span className="text-muted-foreground">→</span>}</span> : null}
                    <span className="text-tiny font-normal text-muted-foreground">{s.providers.join(", ")}{s.scope === "folder" ? ", this folder" : ""}</span>
                  </span>
                  {s.description && <span className="line-clamp-2 block text-tiny text-muted-foreground">{s.description}</span>}
                </span>
              </button>
            </li>
          ))}
        </motion.ul>
      )}
    </AnimatePresence>
  );
}
