export const pathKey = (path: string) => path.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
export const decode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };

export function resolvePath(base: string, target: string) {
  if (/^[a-z]:[\\/]/i.test(target)) return target.replace(/\//g, "\\");
  const parts = base.replace(/\\/g, "/").split("/").filter(Boolean);
  for (const part of target.replace(/\\/g, "/").split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("\\");
}

export function resolveNote(folder: string, path: string, target: string, files: string[]) {
  const [name, heading = ""] = decode(target).split(/#(.*)/s);
  if (!name) return { path, heading };
  const names = /\.(md|markdown|mdx)$/i.test(name) ? [name] : [`${name}.md`, `${name}.markdown`, name];
  const directory = path.replace(/[\\/][^\\/]*$/, "");
  const candidates = names.flatMap((name) => [resolvePath(folder, name), resolvePath(directory, name)]);
  const absolute = files.map((file) => resolvePath(folder, file));
  for (const candidate of candidates) {
    const found = absolute.find((file) => pathKey(file) === pathKey(candidate));
    if (found) return { path: found, heading };
  }
  const matches = absolute.filter((file) => names.some((name) => pathKey(file).endsWith(`/${pathKey(name)}`)));
  return matches.length === 1 ? { path: matches[0], heading } : null;
}
