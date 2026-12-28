// Tasks for Run Task: scripts in package.json and entries in .vscode/tasks.json, as PowerShell command lines.
import { createFile, listDir, readText } from "../api";

export interface RunTask { label: string; source: string; command: string; problem?: string; dependsOn?: string[]; dependsOrder?: "sequence" | "parallel" }

/** Compile dependencies into the existing PowerShell terminal runner, stopping on failure. */
export function resolveCompoundTasks(tasks: RunTask[]): RunTask[] {
  const compile = (task: RunTask, stack: Set<string>): string => {
    if (stack.has(task.label)) throw new Error(`Dependency cycle: ${[...stack, task.label].join(" -> ")}`);
    if (task.problem) throw new Error(`${task.label}: ${task.problem}`);
    const next = new Set(stack).add(task.label);
    const dependencies = (task.dependsOn ?? []).map((label) => {
      const found = tasks.filter((candidate) => candidate.label === label && candidate.source === "tasks.json");
      if (found.length !== 1) throw new Error(`${found.length ? "Ambiguous" : "Missing"} dependency: ${label}`);
      return compile(found[0], next);
    });
    const own = task.command ? `$global:LASTEXITCODE = 0; ${task.command}; if (-not $? -or $LASTEXITCODE -ne 0) { throw ${quote(`Task failed: ${task.label}`)} }` : "";
    if (task.dependsOrder === "sequence" || dependencies.length < 2) return [...dependencies, own].filter(Boolean).join("; ");
    return `& { $jobs = @(); try { ${dependencies.map((command) => `$jobs += Start-Job -ScriptBlock { param($taskDirectory) Set-Location -LiteralPath $taskDirectory; $ErrorActionPreference = 'Stop'; ${command} } -ArgumentList (Get-Location).Path`).join("; ")}; $jobs | Wait-Job | Out-Null; $jobs | Receive-Job -ErrorAction Stop; if ($jobs.State -contains 'Failed') { throw 'Task dependency failed' }; ${own} } finally { $jobs | Remove-Job -Force } }`;
  };
  return tasks.map((task) => {
    if (!task.dependsOn) return task;
    try { return { ...task, command: `& { $ErrorActionPreference = 'Stop'; ${compile(task, new Set())} }` }; }
    catch (error) { return { ...task, problem: String(error) }; }
  });
}

/** tasks.json allows comments and trailing commas. Strings are matched first, so a // inside a URL stays. */
function parseJsonc(text: string) {
  const bare = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s) => s ?? "");
  return JSON.parse(bare.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, s) => s ?? ""));
}
const quote = (s: string) => (/^[\w./:\\@=+-]+$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);
const text = (v: unknown) => (typeof v === "string" ? v : String((v as { value?: unknown })?.value ?? ""));

export async function loadTasks(folder: string): Promise<{ tasks: RunTask[]; error?: string }> {
  const tasks: RunTask[] = [];
  let error: string | undefined;
  const top = await listDir(folder, folder).catch(() => []);
  const has = (name: string) => top.some((e) => e.name === name);
  const manager = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lock") || has("bun.lockb") ? "bun" : "npm";
  const config = await readText(folder, `${folder}\\.vscode\\tasks.json`).catch(() => "");
  if (config) {
    try {
      const entries = parseJsonc(config).tasks ?? [];
      if (!Array.isArray(entries)) throw new Error("tasks must be an array");
      for (const [index, t] of entries.entries()) {
        try {
        if (!t || typeof t !== "object" || Array.isArray(t)) throw new Error("task must be an object");
        const label = String(t.label ?? t.script ?? text(t.command));
        const w = t.windows ?? {};
        const main = t.type === "npm" ? `${manager} run ${quote(String(t.script))}` : text(w.command ?? t.command);
        const rawArgs = w.args ?? t.args ?? [];
        if (!Array.isArray(rawArgs)) throw new Error("args must be an array");
        const args = rawArgs.map((a) => quote(text(a)));
        const program = t.type === "process" || /^[a-zA-Z]:\\[^"']* /.test(main) ? `& '${main.replace(/'/g, "''")}'` : main;
        const cwd = t.options?.cwd ? `Set-Location ${quote(String(t.options.cwd))}; ` : "";
        const command = `${cwd}${[program, ...args].join(" ")}`.replace(/\$\{workspace(Folder|Root)\}/g, () => folder);
        const dependencies = t.dependsOn === undefined ? undefined : typeof t.dependsOn === "string" ? [t.dependsOn] : t.dependsOn;
        if (dependencies && (!Array.isArray(dependencies) || !dependencies.every((d: unknown) => typeof d === "string"))) throw new Error("dependsOn must contain task labels");
        const problem = !main && !dependencies?.length ? "no command" : t.isBackground ? "Background task readiness is not supported" : /\$\{/.test(command) ? "uses VS Code variables" : /[\r\n]/.test(command) ? "several lines" : undefined;
        tasks.push({ label, source: "tasks.json", command: main ? command : "", problem, dependsOn: dependencies, dependsOrder: t.dependsOrder === "sequence" ? "sequence" : "parallel" });
        } catch (e) { error = [error, `Task ${index + 1} could not be read: ${e}`].filter(Boolean).join("; "); }
      }
    } catch (e) { error = `.vscode/tasks.json could not be read: ${e}`; }
  }
  const pkg = await readText(folder, `${folder}\\package.json`).catch(() => "");
  if (pkg) {
    try { for (const name of Object.keys(JSON.parse(pkg).scripts ?? {})) tasks.push({ label: name, source: manager, command: `${manager} run ${quote(name)}` }); }
    catch (e) { error ??= `package.json could not be read: ${e}`; }
  }
  return { tasks: resolveCompoundTasks(tasks), error };
}

/** Path of .vscode/tasks.json; writes a starter file when there is none. */
export async function ensureTasksFile(folder: string) {
  const path = `${folder}\\.vscode\\tasks.json`;
  await createFile(folder, ".vscode\\tasks.json", `{
  "version": "2.0.0",
  "tasks": [
    { "label": "example", "type": "shell", "command": "echo hello" }
  ]
}
`);
  return path;
}
