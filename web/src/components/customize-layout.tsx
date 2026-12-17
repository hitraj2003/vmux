// Customize layout: which parts of the window show, and where.
import { useState } from "react";
import { Check } from "lucide-react";
import { Dialog } from "../ui";

/** Parts of the window outside the panes, the same in every workspace. */
export interface ViewPrefs { rail: boolean; railTop: boolean; icons: boolean; railRight: boolean; areaLeft: boolean; zen: boolean }
export const VIEW_DEFAULTS: ViewPrefs = { rail: true, railTop: true, icons: true, railRight: false, areaLeft: false, zen: false };

export interface LayoutOption { label: string; group: string; on: boolean; keys?: string; disabled?: boolean; run: () => void }

export interface LayoutPreset { name: string; view: ViewPrefs; dockPosition: "bottom" | "left" | "right" }
const PRESETS_KEY = "wmux.viewPresets";
function loadPresets(): LayoutPreset[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? "[]");
    return Array.isArray(value) ? value.map((p) => p?.view ? { ...p, view: { railTop: false, ...p.view } } : p).filter((p) => p && typeof p.name === "string" && p.name.trim() && p.view && Object.keys(VIEW_DEFAULTS).every((key) => typeof p.view[key] === "boolean") && ["bottom", "left", "right"].includes(p.dockPosition)) : [];
  } catch { return []; }
}
export function CustomizeLayout({ open, options, onReset, onClose, view, dockPosition, onApply }: { open: boolean; options: LayoutOption[]; onReset: () => void; onClose: () => void; view: ViewPrefs; dockPosition: LayoutPreset["dockPosition"]; onApply: (preset: LayoutPreset) => void }) {
  const [presets, setPresets] = useState(loadPresets);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const save = (items: LayoutPreset[]) => {
    try { localStorage.setItem(PRESETS_KEY, JSON.stringify(items)); setPresets(items); setError(""); return true; }
    catch { setError("Could not save view presets. Previous presets kept."); return false; }
  };
  const groups = [...new Set(options.map((o) => o.group))];
  return (
    <Dialog open={open} onClose={onClose} title="Customize layout" footer={<>
      <button onClick={onReset} className="interactive rounded-md px-3 py-1.5 text-small text-muted-foreground hover:bg-accent hover:text-foreground">Reset view preferences</button>
      <button autoFocus onClick={onClose} className="interactive rounded-md bg-primary px-3 py-1.5 text-small text-primary-foreground">Done</button>
    </>}>
      <p className="mb-2 text-small text-muted-foreground">Reset restores rail visibility and positions, zen mode, and terminal position. Open panels and full screen stay as selected.</p>
      <section aria-label="Named view presets" className="mb-2 border-b line p-2">
        <form className="flex flex-wrap gap-2" onSubmit={(e) => {
          e.preventDefault();
          const label = name.trim();
          if (!label) { setError("Enter a preset name."); return; }
          if (presets.some((p) => p.name.toLowerCase() === label.toLowerCase())) { setError("That name already exists. Delete it or choose another name."); return; }
          if (save([...presets, { name: label, view: { ...view }, dockPosition }])) setName("");
        }}>
          <input aria-label="View preset name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Preset name" className="min-w-0 flex-1 rounded-md border line bg-transparent px-2 py-1 text-small outline-none focus:border-ring" />
          <button className="interactive rounded-md px-2 py-1 text-small hover:bg-accent" type="submit">Save current view</button>
        </form>
        <p role="status" className="text-small text-destructive">{error}</p>
        <ul>{presets.map((preset) => <li key={preset.name} className="flex items-center gap-2 py-1 text-small">
          <span className="min-w-0 flex-1 break-words">{preset.name}</span>
          <button className="interactive rounded-md px-2 py-1 hover:bg-accent" onClick={() => onApply(preset)} aria-label={`Apply ${preset.name}`}>Apply</button>
          <button className="interactive rounded-md px-2 py-1 text-muted-foreground hover:bg-accent" onClick={() => save(presets.filter((p) => p.name !== preset.name))} aria-label={`Delete ${preset.name}`}>Delete</button>
        </li>)}</ul>
      </section>
      <div className="max-h-[60vh] overflow-auto">
        {groups.map((group) => (
          <section key={group} aria-label={group} className="border-b line py-1 last:border-0">
            <h3 className="px-2 py-1 text-tiny text-muted-foreground">{group}</h3>
            {options.filter((o) => o.group === group).map((o) => (
              <button key={o.label} aria-pressed={o.on} disabled={o.disabled} onClick={o.run}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-small hover:bg-accent disabled:opacity-50">
                <span className="flex size-4 shrink-0 items-center justify-center">{o.on && <Check className="size-4 text-primary" />}</span>
                <span className="flex-1">{o.label}</span>
                {o.keys && <kbd className="text-tiny text-muted-foreground">{o.keys}</kbd>}
              </button>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
