import type { ButtonHTMLAttributes } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** A small action shown as an icon. Its words stay in the tooltip and for screen readers. */
export function IconButton({ label, icon: Icon, className, ...props }: { label: string; icon: LucideIcon } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" title={label} aria-label={label} {...props}
    className={cn("interactive inline-flex shrink-0 items-center justify-center rounded-md p-1 align-middle text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50", className)}><Icon className="size-4" /></button>;
}
