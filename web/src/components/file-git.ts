/** Git's NUL format preserves tabs, newlines and non-ASCII filenames. */
export function commitFiles(text: string) {
  const files: { code: string; path: string; beforePath: string }[] = [];
  if (!text.includes("\0")) return text.split("\n").filter(Boolean).map((line) => {
    const [code, ...paths] = line.split("\t");
    return { code, path: paths.at(-1) ?? "", beforePath: paths[0] ?? "" };
  });
  const fields = text.split("\0");
  for (let i = 0; i < fields.length - 1;) {
    const code = fields[i++], beforePath = fields[i++];
    const path = /^[RC]/.test(code) ? fields[i++] : beforePath;
    if (code && path) files.push({ code, path, beforePath });
  }
  return files;
}

export function patchHunks(patch: string) {
  return [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/gm)].map((m) => ({
    oldStart: Number(m[1]), oldCount: Number(m[2] ?? 1), newStart: Number(m[3]), newCount: Number(m[4] ?? 1),
  }));
}
