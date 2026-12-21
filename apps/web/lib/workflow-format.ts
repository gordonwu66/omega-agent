/** Compact formatting shared by the workflow table and preview pane. */

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "–";
  if (ms < 0) return "now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function formatCost(cost: number | null | undefined, source?: string | null): string {
  if (cost == null) return "–";
  const prefix = source === "computed" || source === "mixed" ? "~" : "";
  return `${prefix}$${Math.abs(cost) >= 0.01 ? cost.toFixed(2) : cost.toFixed(4)}`;
}

/** Cost text plus whether the value is an estimate (computed/mixed sources). */
export function costDisplay(
  costUsd: number | null | undefined,
  source?: string | null,
): { text: string; estimated: boolean } {
  const estimated = source === "computed" || source === "mixed";
  return { text: formatCost(costUsd, source), estimated };
}

export function formatDuration(startedAt: string | null | undefined, endedAt: string | null | undefined): string {
  if (!startedAt || !endedAt) return "–";
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "–";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}
