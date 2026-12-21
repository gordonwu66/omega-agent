"use client";

import type { ReactNode, Ref } from "react";
import { SidebarToggles } from "@/components/app-shell";

/**
 * Chat chrome inside the app shell: header showing the current thread or
 * "New chat", the scrolling transcript, and the bottom composer slot. `/` and
 * `/threads/[id]` both render through it.
 */
export function ChatShell({
  title,
  headerMeta,
  headerActions,
  composer,
  scrollRef,
  children,
}: {
  title: string;
  headerMeta?: ReactNode;
  headerActions?: ReactNode;
  composer?: ReactNode;
  scrollRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <main className="chat-mono relative flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <header className="titlebar-drag @container flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
        <SidebarToggles />
        <span className="min-w-0 truncate font-mono text-sm text-foreground">{title}</span>
        {headerMeta ? <div className="flex shrink-0 items-center gap-2">{headerMeta}</div> : null}
        {headerActions ? (
          <div className="ml-auto flex shrink-0 items-center gap-3">{headerActions}</div>
        ) : null}
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>

      {composer ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-3 sm:px-6">
          <div className="pointer-events-auto mx-auto w-full max-w-3xl">{composer}</div>
        </div>
      ) : null}
    </main>
  );
}
