import { languageProject, type LanguageRequest } from "./file-language-project";

const libraries = import.meta.glob<string>("../../node_modules/typescript/lib/lib*.d.ts", { query: "?raw", import: "default", eager: true });
let project: ReturnType<typeof languageProject> | undefined;
self.onmessage = (event: MessageEvent<{ id: number; root?: string; files?: Record<string, string>; request?: LanguageRequest }>) => {
  const { id, root, files, request } = event.data;
  try {
    if (root && files) {
      project?.dispose();
      project = languageProject(root, files, Object.fromEntries(Object.entries(libraries).map(([path, text]) => [`/typescript/lib/${path.split("/").pop()}`, text])));
    }
    const result = request ? project?.request(request) : undefined;
    self.postMessage({ id, result });
  } catch (e) { self.postMessage({ id, error: String(e) }); }
};
