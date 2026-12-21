import type { ReactNode } from "react";
import { SidebarToggles } from "@/components/app-shell";

/**
 * Non-chat pages: the sidebar toggles float in a header-height band over a
 * full-height scroll area. The scroll area is padded by that band's height, so
 * content starts right below the toggles yet scrolls all the way to the top
 * edge instead of being clipped by an empty bar.
 */
export default function PagesLayout({ children }: { children: ReactNode }) {
  return (
    <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="titlebar-drag pointer-events-none absolute inset-x-0 top-0 z-30 flex h-12 items-center gap-2 px-3 sm:px-4">
        <div className="pointer-events-auto flex items-center rounded-sm bg-background">
          <SidebarToggles />
        </div>
      </div>
      <div className="page-scroll min-h-0 flex-1 overflow-y-auto pt-12">{children}</div>
    </main>
  );
}
