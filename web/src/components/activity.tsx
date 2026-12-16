// Groups consecutive tool activity into one collapsible row, so chats stay readable.
import { motion } from "motion/react";
import { ChevronRight, Wrench } from "lucide-react";
import { useState } from "react";
import { Collapse, small } from "../ui";

export function ActivityGroup({ items, live }: { items: string[]; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const counts = items.reduce<Record<string, number>>((acc, item) => ({ ...acc, [item]: (acc[item] ?? 0) + 1 }), {});
  const summary = Object.entries(counts).slice(0, 3).map(([label, n]) => (n > 1 ? `${label} ×${n}` : label)).join(", ");
  return (
    <div className="message text-tiny text-muted-foreground">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="interactive flex max-w-full items-center gap-2 rounded-md px-2 py-1 hover:bg-accent hover:text-foreground"
      >
        <motion.span animate={{ rotate: open ? 90 : 0 }} transition={small} className="flex"><ChevronRight className="size-3" /></motion.span>
        <Wrench className={live ? "size-3 dot-pulse" : "size-3"} />
        <span className="truncate">{items.length} {items.length === 1 ? "step" : "steps"} · {summary}{Object.keys(counts).length > 3 && ", …"}</span>
      </button>
      <Collapse open={open}>
        <ol className="ml-5 border-l line pl-3">
          {items.map((item, i) => <li key={i} className="py-0.5">{item}</li>)}
        </ol>
      </Collapse>
    </div>
  );
}
