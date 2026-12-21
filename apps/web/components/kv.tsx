import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A label/value line inside a card — the app's most common data pattern. */
export function KV({
  label,
  children,
  className,
  mono = true,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  mono?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-4 border-b border-border/60 py-2 text-sm last:border-0",
        className,
      )}
    >
      <span className={cn("shrink-0 text-muted-foreground", mono && "font-mono text-xs")}>{label}</span>
      <span className="min-w-0 text-right text-foreground/90">{children}</span>
    </div>
  );
}
