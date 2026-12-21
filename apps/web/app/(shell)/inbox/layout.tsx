import type { ReactNode } from "react";

/**
 * Inbox owns its full-height layout (like the chat shell), so it skips the
 * floating toggle band that other `(pages)` routes get and renders the
 * sidebar toggles inside its own header row instead.
 */
export default function InboxLayout({ children }: { children: ReactNode }) {
  return <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>;
}
