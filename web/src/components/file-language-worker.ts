import { languageProject, type LanguageRequest, type LanguageSource } from "./file-language-project";

const libraries = import.meta.glob<string>("../../node_modules/typescript/lib/lib*.d.ts", { query: "?raw", import: "default", eager: true });
let project: ReturnType<typeof languageProject> | undefined;
interface Message {
  id: number; request?: LanguageRequest; wanted?: true;
  open?: { root: string; workspace: string; files: Record<string, string> };
  add?: { files: LanguageSource[]; dirs: [string, string[]][] };
  changed?: { files: LanguageSource[]; gone: string[] };
}
self.onmessage = ({ data }: MessageEvent<Message>) => {
  const { id, open, add, changed, wanted, request } = data;
  try {
    if (open) {
      project?.dispose();
      project = languageProject(open.root, open.files, Object.fromEntries(Object.entries(libraries).map(([path, text]) => [`/typescript/lib/${path.split("/").pop()}`, text])), open.workspace);
    }
    if (add) project?.add(add.files, add.dirs);
    if (changed) project?.changed(changed.files, changed.gone);
    self.postMessage({ id, result: wanted ? { ...project?.wanted(), installed: project?.installed() } : request ? project?.request(request) : undefined });
  } catch (e) { self.postMessage({ id, error: e instanceof Error ? e.message : String(e) }); }
};
