// The Files view of the work area: open editors above the tree of every folder. Search is in search-view.tsx.
import { ChevronDown, ChevronRight, FolderInput, X } from "lucide-react";
import { useEffect, useState } from "react";
import { keep } from "../storage";
import type { GitStatus } from "../api";
import { cn } from "../lib/utils";
import { useVmuxSettings } from "../settings/store";
import { fullPath, isDirty, useDirtyFiles } from "./file-state";
import { FileIcon, FileTree, type RevealTarget } from "./file-tree";

const tool = "interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground";

/** A file tab of the workspace, for the Open editors list. */
export interface OpenEditor { id: string; path: string; folder: string; preview: boolean; active: boolean; select: () => void; close: () => void }

function OpenEditors({ folder, editors }: { folder: string; editors: OpenEditor[] }) {
  const [open, setOpen] = useState(() => localStorage.getItem("wmux.openEditors") !== "0");
  useEffect(() => keep("wmux.openEditors", open ? "1" : "0"), [open]);
  useDirtyFiles();
  return (
    <section aria-label="Open editors" className="shrink-0 border-b line">
      <button aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1 px-2 py-1 text-left text-small font-medium hover:bg-accent">
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}<span className="flex-1">Open editors</span>
        <span className="text-tiny text-muted-foreground">{editors.length}</span>
      </button>
      {open && <ul className="max-h-48 overflow-auto pb-1">
        {!editors.length && <li className="px-6 py-1 text-tiny text-muted-foreground">No open files.</li>}
        {editors.map((f) => {
          const name = f.path.split(/[\\/]/).pop()!;
          return (
            <li key={f.id} className={cn("group flex items-center gap-1 pr-2 pl-5 hover:bg-accent", f.active && "bg-accent")}>
              <button title={f.path} onClick={f.select} className="flex min-w-0 flex-1 items-center gap-1 py-1 text-left text-small">
                <FileIcon name={name} /><span className={cn("truncate", f.preview && "italic")}>{name}</span>
                {isDirty(fullPath(f.path, f.folder || folder)) && <span title="Unsaved changes" className="size-2 shrink-0 rounded-full bg-review" />}
              </button>
              <button aria-label={`Close ${name}`} onClick={f.close} className="rounded-sm p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground"><X className="size-3" /></button>
            </li>
          );
        })}
      </ul>}
    </section>
  );
}

/** The file tree on its own. Files open beside it, not in it. */
export function FilesView({ editors, folder, folders, name, current, reveal, statuses, onAddFolder, onRemoveFolder, onOpen }: {
  editors: OpenEditor[]; folder: string; folders: string[]; name: string; current?: string; reveal?: RevealTarget; statuses: Record<string, GitStatus | null>;
  onAddFolder: () => void; onRemoveFolder: (folder: string) => void; onOpen: (path: string, keep?: boolean) => void;
}) {
  const prefs = useVmuxSettings();
  const addFolder = <button aria-label="Add folder to workspace" title="Add folder to workspace" onClick={onAddFolder} className={tool}><FolderInput className="size-4" /></button>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!!prefs.values["files.openEditors"] && <OpenEditors folder={folder} editors={editors} />}
      {folders.length > 1 && <div className="flex items-center gap-1 border-b line py-1 pr-1 pl-3">
        <span className="min-w-0 flex-1 truncate text-small font-medium">{name}</span>{addFolder}
      </div>}
      <div className="group/files min-h-0 flex-1 overflow-auto">
        {folders.map((root) => <FileTree key={root} folder={root} current={current} reveal={reveal} status={statuses[root] ?? null} actions={folders.length === 1 ? addFolder : undefined}
          onRemove={folders.length > 1 ? () => onRemoveFolder(root) : undefined}
          onOpenFile={(file, keep) => onOpen(fullPath(file, root), keep)} />)}
      </div>
    </div>
  );
}
