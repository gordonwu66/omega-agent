"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronRightIcon, DiagramFlowVerticalIcon, FolderIcon, InboxIcon, PlusIcon, SettingsIcon, XIcon } from "lucide-react";
import type { SidebarThreads } from "@omega/contracts";
import { AgentMark, agentNames, type AgentId } from "@/components/agent-identity";
import { folderLabel, shortenFolder } from "@/components/folder-picker";
import { createMetaThread } from "@/lib/client-api";
import { useReviewUnread } from "@/lib/use-review-unread";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const TOOLTIP_DELAY_MS = 400;

/** Single-line truncating text that shows a tooltip only when actually clipped. */
function Truncated({
  text,
  tooltip,
  className,
}: {
  text: string;
  tooltip?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  function onOpenChange(next: boolean) {
    if (!next) {
      setOpen(false);
      return;
    }
    const el = ref.current;
    setOpen(!!el && el.scrollWidth > el.clientWidth);
  }

  return (
    <Tooltip open={open} onOpenChange={onOpenChange}>
      <TooltipTrigger asChild>
        <span ref={ref} className={className}>
          {text}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{tooltip ?? text}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Left rail of the chat shell: New chat, the meta agent, then the folder
 * sections from GET /threads/sidebar (top threads per folder + totals).
 * "New chat" goes to `/` — the blank composer.
 */
export function ThreadSidebar({
  sidebar,
  activeId,
  onNavigate,
  onClose,
}: {
  sidebar: SidebarThreads;
  activeId?: string;
  onNavigate?: () => void;
  onClose?: () => void;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [creatingMeta, setCreatingMeta] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const reviewUnread = useReviewUnread();

  function toggleGroup(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function newMetaThread() {
    if (creatingMeta) return;
    setCreatingMeta(true);
    try {
      const thread = await createMetaThread();
      onNavigate?.();
      router.push(`/thread?id=${thread.id}`);
    } catch {
      // Leave the sidebar as-is; the thread page's own error surface handles failures.
    } finally {
      setCreatingMeta(false);
    }
  }

  // trailingSlash: true in next.config → pathname may be "/thread/"; normalize before comparing.
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const isActive = (id: string) => activeId === id || (path === "/thread" && searchParams.get("id") === id);
  const newActive = path === "/";

  const linkClass = (active: boolean) =>
    cn(
      "flex min-w-0 items-center gap-2 rounded-sm px-2.5 py-1.5 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
      active
        ? "bg-[#161616] text-foreground"
        : "text-[#a1a1a1] hover:bg-[#121212] hover:text-foreground",
    );

  const Item = ({ id, title, runtime, kind, lastRunStatus, totalCostUsd }: {
    id: string;
    title: string;
    runtime: string;
    kind: string;
    lastRunStatus: string | null;
    totalCostUsd: number | null;
  }) => {
    const active = isActive(id);
    const agent = (kind === "meta" ? "meta" : runtime) as AgentId;
    return (
      <Link
        href={`/thread?id=${id}`}
        aria-current={active ? "page" : undefined}
        onClick={onNavigate}
        className={linkClass(active)}
      >
        <AgentMark agent={agent} />
        <span className="min-w-0 flex-1">
          <Truncated text={title} className="block truncate" />
          <span className="block truncate text-[11px] text-[#a1a1a1]">
            {agentNames[agent]}
            {lastRunStatus ? ` · ${lastRunStatus}` : ""}
            {totalCostUsd != null && totalCostUsd > 0 ? ` · $${totalCostUsd.toFixed(4)}` : ""}
          </span>
        </span>
      </Link>
    );
  };

  const ShowMore = ({ href, onNavigate }: { href: string; onNavigate?: () => void }) => (
    <Link
      href={href}
      onClick={onNavigate}
      className="rounded-sm px-2.5 py-1 font-mono text-[11px] text-[#a1a1a1] transition-colors hover:bg-[#121212] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      Show more →
    </Link>
  );

  const { meta, sections } = sidebar;

  return (
    <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
      <div className="flex h-full min-h-0 w-full flex-col bg-[#090909]">
        {onClose ? null : <div className="sidebar-titlebar" />}
        {onClose ? (
          <div className="flex justify-end px-3 pt-3">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close navigation"
              className="inline-flex size-7 items-center justify-center rounded-sm text-[#a1a1a1] hover:bg-[#141414] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <XIcon className="size-4" />
            </button>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5 px-3 pt-3 font-mono text-sm font-medium text-[#ededed]">
          <Link
            href="/"
            onClick={onNavigate}
            aria-current={newActive ? "page" : undefined}
            className="inline-flex items-center gap-2 rounded-sm py-0.5 transition-colors hover:text-[#a1a1a1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <PlusIcon className="size-4 shrink-0 text-[#a1a1a1]" />
            New
          </Link>
          <Link
            href="/inbox"
            onClick={onNavigate}
            className="inline-flex items-center gap-2 rounded-sm py-0.5 transition-colors hover:text-[#a1a1a1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <InboxIcon className="size-4 shrink-0 text-[#a1a1a1]" />
            Inbox
            {reviewUnread ? (
              <span
                aria-label="New reviews"
                title="New runs to review"
                className="ml-auto size-1.5 shrink-0 rounded-full bg-primary"
              />
            ) : null}
          </Link>
          <Link
            href="/workflows"
            onClick={onNavigate}
            className="inline-flex items-center gap-2 rounded-sm py-0.5 transition-colors hover:text-[#a1a1a1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <DiagramFlowVerticalIcon className="size-4 shrink-0 text-[#a1a1a1]" />
            Workflows
          </Link>
          <Link
            href="/settings"
            onClick={onNavigate}
            className="inline-flex items-center gap-2 rounded-sm py-0.5 transition-colors hover:text-[#a1a1a1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <SettingsIcon className="size-4 shrink-0 text-[#a1a1a1]" />
            Settings
          </Link>
        </div>

        <ScrollArea className="mt-2 min-h-0 flex-1">
          <nav aria-label="Chat navigation" className="flex flex-col gap-0.5 px-2 pb-3">
            <div className="mt-3 px-2.5 font-mono text-[10px] uppercase tracking-wider text-[#a1a1a1]">
              <span>{agentNames.meta}</span>
            </div>
            {meta.threads.length ? (
              meta.threads.map((t) => (
                <Item
                  key={t.id}
                  id={t.id}
                  title={t.title}
                  runtime={t.runtime}
                  kind={t.kind}
                  lastRunStatus={t.lastRunStatus}
                  totalCostUsd={t.totalCostUsd}
                />
              ))
            ) : (
              <button
                type="button"
                onClick={() => void newMetaThread()}
                disabled={creatingMeta}
                className="cursor-pointer rounded-sm px-2.5 py-1.5 text-left font-mono text-xs text-[#a1a1a1] transition-colors hover:bg-[#121212] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
              >
                Chat with {agentNames.meta} →
              </button>
            )}
            {meta.total > meta.threads.length ? (
              <ShowMore href="/threads/all?kind=meta" onNavigate={onNavigate} />
            ) : null}

            <div className="flex flex-col gap-0.5">
              {sections.map((group) => {
                const key = group.folder ?? "";
                const isCollapsed = collapsed.has(key);
                return (
                  <div key={key} className="flex flex-col gap-0.5">
                    <button
                      type="button"
                      onClick={() => toggleGroup(key)}
                      aria-expanded={!isCollapsed}
                      className="group flex w-full cursor-pointer items-center gap-1.5 rounded-sm px-2.5 pb-1 pt-3 text-left font-mono text-[10px] uppercase tracking-wider text-[#a1a1a1] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <FolderIcon className="size-3 shrink-0" />
                      <Truncated
                        text={group.folder ? folderLabel(group.folder) : "Default workspace"}
                        tooltip={group.folder ? shortenFolder(group.folder) : undefined}
                        className="min-w-0 truncate"
                      />
                      <ChevronRightIcon
                        className={cn(
                          "ml-auto size-3 shrink-0 transition-transform",
                          isCollapsed ? null : "rotate-90",
                        )}
                      />
                    </button>
                    {isCollapsed ? null : (
                      <>
                        {group.threads.map((t) => (
                          <Item
                            key={t.id}
                            id={t.id}
                            title={t.title}
                            runtime={t.runtime}
                            kind={t.kind}
                            lastRunStatus={t.lastRunStatus}
                            totalCostUsd={t.totalCostUsd}
                          />
                        ))}
                        {group.total > group.threads.length ? (
                          <ShowMore
                            href={`/threads/all?workspace=${encodeURIComponent(group.folder ?? "default")}`}
                            onNavigate={onNavigate}
                          />
                        ) : null}
                      </>
                    )}
                  </div>
                );
              })}
              {meta.threads.length === 0 && sections.length === 0 ? (
                <p className="px-2.5 py-2 font-mono text-xs text-[#a1a1a1]">No threads yet.</p>
              ) : null}
            </div>
          </nav>
        </ScrollArea>

      </div>
    </TooltipProvider>
  );
}
