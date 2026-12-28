// Model and permission pickers built on the custom dropdown.
import { Box, Eye, Hand, PencilLine, ShieldCheck, Zap } from "lucide-react";
import { useRef, useState } from "react";
import { motion } from "motion/react";
import { small } from "../ui";
import { carryEffort, EFFORT, effortStep } from "./prompt-input";
import { Dropdown, type Option } from "./dropdown";
import { cn } from "../lib/utils";
import { ProviderIcon } from "./provider-icon";
import { providerOf } from "../store";

type Model = { name: string; provider: string; efforts?: string[] };

/** Model and effort in one button, like Claude Code: Left and Right in the list change the effort. */
export function ModelPicker({ value, models, onChange, side, effort, onEffort }: {
  value: string; models: Model[]; onChange: (v: string) => void; side?: "top" | "bottom";
  effort?: string; onEffort?: (effort: string | undefined) => void;
}) {
  const [pending, setPending] = useState(effort);
  const levels = (name: string) => (onEffort ? models.find((m) => m.name === name)?.efforts ?? [] : []);
  const shown = carryEffort(effort, levels(value));
  const label = (e?: string) => (e ? EFFORT[e]?.[0] ?? e : "");
  // Newest version of each model first; older versions, plain aliases and defaults under More models.
  // Codex lists raw IDs (gpt-6.1-sol) next to its names (Sol); both belong to the same family.
  const family = (m: Model) => `${m.provider}:${m.name.toLowerCase().replace(/gpt[- ]?[\d.]+[- ]?/g, "").replace(/[\d.]+|default/g, "").replace(/[-\s]+/g, "").trim()}`;
  const version = (name: string) => (name.match(/\d+/g) ?? []).map(Number);
  const compare = (a: Model, b: Model) => {
    const av = version(a.name), bv = version(b.name);
    for (let i = 0; i < Math.max(av.length, bv.length); i++) {
      const difference = (bv[i] ?? 0) - (av[i] ?? 0);
      if (difference) return difference;
    }
    return Number(a.name.startsWith("gpt-")) - Number(b.name.startsWith("gpt-")) || a.name.localeCompare(b.name);
  };
  const newest = new Set<string>();
  const seen = new Set<string>();
  for (const m of [...models].sort(compare)) {
    if (!/\d/.test(m.name) || m.name.endsWith(" default")) continue;
    if (!seen.has(family(m))) { seen.add(family(m)); newest.add(m.name); }
  }
  const unique = models.filter((m, i) => models.findIndex((x) => x.name === m.name) === i);
  const toOption = (m: Model): Option => ({
    value: m.name, label: m.name, group: m.provider, icon: <ProviderIcon provider={m.provider} />,
    description: m.name === "Fable 5.2" ? "Needs usage credits on some plans" : undefined,
  });
  const options: Option[] = unique.filter((m) => newest.has(m.name) || m.name === value).map(toOption);
  // A model typed as an ID with /model is not in the list.
  if (value && !models.some((m) => m.name === value)) options.push({ value, label: value });
  const older = unique.filter((m) => !newest.has(m.name)).map((m) => ({ ...toOption(m), group: undefined }));
  if (older.length) options.push({ value: "__more", label: "More models", children: older });
  const steps = levels(value);
  const at = Math.max(0, steps.indexOf(carryEffort(pending, steps) ?? ""));
  const slider = onEffort && steps.length > 1 ? (
    <EffortSlider steps={steps} at={at} label={label} onChange={(next) => { setPending(next); onEffort(next); }} />
  ) : undefined;
  const provider = providerOf(value, models, "");
  return <Dropdown label="Model and effort" value={value} options={options} side={side} width="w-72" full
    onOpen={() => setPending(effort)}
    onArrow={onEffort ? (option, by) => { const list = levels(option.value); if (list.length) setPending((p) => effortStep(carryEffort(p, list), list, by)); } : undefined}
    onChange={(model) => { onChange(model); onEffort?.(carryEffort(pending, levels(model))); }}
    footer={slider}
    trigger={<>{provider && <ProviderIcon provider={provider} />}<span>{value}{shown ? <span className="text-muted-foreground"> {label(shown)}</span> : null}</span></>} />;
}

const PERMISSION_INFO: Record<string, { icon: typeof Hand; description: string }> = {
  "Ask for approval": { icon: Hand, description: "Reads freely. Asks before edits and commands." },
  "Read only": { icon: Eye, description: "Inspects files and proposes changes. No edits." },
  "Edit mode": { icon: PencilLine, description: "Edits files in the workspace without asking." },
  "Auto mode": { icon: ShieldCheck, description: "The provider reviews each request automatically." },
  "God mode": { icon: Zap, description: "Runs edits and commands without asking." },
};

/** Per task switch for the agent's own command sandbox. */
export function SandboxToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={`Sandboxing for terminal: ${on ? "on" : "off"}`} onClick={() => onChange(!on)}
      title={`Sandbox ${on ? "on" : "off"}\nRuns this task's commands in the agent's sandbox, which limits file and network access. Takes effect on the next turn.\nCodex: God mode and Auto mode become workspace write; commands you approve in Ask for approval can run outside it.\nClaude: stops with an error if its sandbox is not available on this PC.`}
      className={cn("interactive flex size-8 items-center justify-center rounded-md hover:bg-accent", on ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
      <Box className="size-4" />
    </button>
  );
}

export function PermissionPicker({ value, permissions, onChange, side }: {
  value: string; permissions: string[]; onChange: (v: string) => void; side?: "top" | "bottom";
}) {
  const icon = (p: string) => {
    const Icon = PERMISSION_INFO[p]?.icon ?? Hand;
    return <Icon className={cn("size-4", p === "God mode" ? "text-destructive" : "text-muted-foreground")} />;
  };
  // The engine sends its list after the window opens. Until then the known modes are offered.
  const options: Option[] = (permissions.length ? permissions : Object.keys(PERMISSION_INFO))
    .map((p) => ({ value: p, label: p, description: PERMISSION_INFO[p]?.description, icon: icon(p) }));
  return <Dropdown label="Permissions" value={value} options={options} onChange={onChange} side={side} width="w-72" plain title={`Permissions: ${value}`}
    trigger={icon(value)} />;
}

/** Effort as a slider: click a stop or drag. The fill and the handle glide to the new stop. */
function EffortSlider({ steps, at, label, onChange }: { steps: string[]; at: number; label: (e?: string) => string; onChange: (effort: string) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const last = steps.length - 1;
  const pick = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r) return;
    const i = Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * last);
    if (i !== at) onChange(steps[i]);
  };
  const percent = `${(at / last) * 100}%`;
  return (
    <div className="flex flex-col gap-2 py-1" onMouseDown={(e) => e.stopPropagation()}>
      <div className="flex justify-between"><span>Effort</span><span className="font-medium text-foreground">{label(steps[at])}</span></div>
      <div ref={track} role="slider" tabIndex={0} aria-label="Effort" aria-valuemin={0} aria-valuemax={last} aria-valuenow={at} aria-valuetext={label(steps[at])}
        className="relative h-4 cursor-pointer touch-none outline-none"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pick(e.clientX); }}
        onPointerMove={(e) => { if (e.buttons) pick(e.clientX); }}
        onKeyDown={(e) => {
          const by = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
          if (by) { e.preventDefault(); e.stopPropagation(); const i = Math.min(last, Math.max(0, at + by)); if (i !== at) onChange(steps[i]); }
        }}>
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-muted" />
        <motion.div className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-primary" initial={false} animate={{ width: percent }} transition={small} />
        {steps.map((s, i) => (
          <span key={s} className={cn("absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full", i <= at ? "bg-primary-foreground/70" : "bg-muted-foreground/50")}
            style={{ left: `${(i / last) * 100}%` }} />
        ))}
        <motion.div className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-foreground"
          initial={false} animate={{ left: percent }} transition={small} />
      </div>
      <div className="flex justify-between">{steps.map((s, i) => (
        <button key={s} type="button" onClick={() => onChange(steps[i])} className={cn("interactive rounded-sm px-0.5", i === at && "text-foreground")}>{label(s)}</button>
      ))}</div>
    </div>
  );
}
