import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const SUCCESS = new Set(["completed", "live", "ok", "connected", "available"]);
const DANGER = new Set(["failed", "aborted", "error", "down", "unavailable", "disconnected"]);
const WARN = new Set(["running", "queued", "pending", "connecting", "warn"]);

export function statusVariant(status: string): "success" | "destructive" | "warning" | "outline" {
  if (SUCCESS.has(status)) return "success";
  if (DANGER.has(status)) return "destructive";
  if (WARN.has(status)) return "warning";
  return "outline";
}

/** A status pill: colored dot + label, tuned for run/connection states. */
export function StatusBadge({
  status,
  className,
}: {
  status: string | null | undefined;
  className?: string;
}) {
  const raw = status ?? "no runs";
  const label = raw.charAt(0).toUpperCase() + raw.slice(1);
  return (
    <Badge variant={status ? statusVariant(status) : "outline"} className={cn(className)}>
      <span className="size-1.5 rounded-full bg-current" />
      {label}
    </Badge>
  );
}
