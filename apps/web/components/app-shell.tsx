"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { usePathname } from "next/navigation";
import { io } from "socket.io-client";
import { MenuIcon, PanelLeftIcon } from "lucide-react";
import type { SidebarThreads, ThreadListItem } from "@omega/contracts";
import { SERVER_URL } from "@/lib/client-api";
import { ThreadSidebar } from "@/components/thread-sidebar";

const iconButton =
  "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-[#a1a1a1] transition-colors hover:bg-[#141414] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const DEFAULT_SIDEBAR_WIDTH = 256;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 480;
const clampSidebarWidth = (width: number) =>
  Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width));

type ShellState = {
  sidebarOpen: boolean;
  drawerOpen: boolean;
  toggleSidebar: () => void;
  openDrawer: () => void;
};

const EMPTY_SIDEBAR: SidebarThreads = { meta: { total: 0, threads: [] }, sections: [] };

const ShellContext = createContext<ShellState | null>(null);

export function useShell(): ShellState {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside <AppShell>");
  return ctx;
}

/** Mobile drawer + desktop collapse buttons; drop into any page header. */
export function SidebarToggles() {
  const { sidebarOpen, toggleSidebar, openDrawer } = useShell();
  return (
    <>
      <button
        type="button"
        className={`${iconButton} md:hidden`}
        aria-label="Open navigation"
        onClick={openDrawer}
      >
        <MenuIcon className="size-4" />
      </button>
      <button
        type="button"
        className={`${iconButton} hidden md:inline-flex`}
        aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
        aria-expanded={sidebarOpen}
        aria-controls="app-sidebar"
        onClick={toggleSidebar}
      >
        <PanelLeftIcon className="size-4" />
      </button>
    </>
  );
}

/**
 * App-wide chrome: the thread sidebar (collapsible on desktop, a drawer on
 * mobile) beside whatever page is active. Lives in the `(shell)` layout so it
 * persists across navigation; the thread list is re-fetched on every route
 * change since layouts don't re-render on navigation.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [sidebar, setSidebar] = useState<SidebarThreads>(EMPTY_SIDEBAR);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const firstSidebarEffect = useRef(true);
  const firstWidthEffect = useRef(true);
  const resizeState = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  // Soft navigation keeps the layout, so pull the bounded sidebar sections client-side.
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`${SERVER_URL}/threads/sidebar`, { signal: ctrl.signal, cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<SidebarThreads>) : null))
      .then((next) => {
        if (next) setSidebar(next);
      })
      .catch(() => {
        /* keep the last sidebar */
      });
    return () => ctrl.abort();
  }, [pathname]);

  // Adopt CLI-generated session titles as soon as the server resolves them.
  useEffect(() => {
    const socket = io(SERVER_URL, { transports: ["websocket", "polling"] });
    socket.on("thread.updated", (payload: { threadId: string; title: string }) => {
      const retitle = (t: ThreadListItem) =>
        t.id === payload.threadId ? { ...t, title: payload.title } : t;
      setSidebar((prev) => ({
        meta: { ...prev.meta, threads: prev.meta.threads.map(retitle) },
        sections: prev.sections.map((s) => ({ ...s, threads: s.threads.map(retitle) })),
      }));
    });
    return () => {
      socket.disconnect();
    };
  }, []);

  useEffect(() => {
    try {
      if (localStorage.getItem("omega-chat-sidebar") === "0") setSidebarOpen(false);
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEffect(() => {
    if (firstSidebarEffect.current) {
      firstSidebarEffect.current = false;
      return;
    }
    try {
      localStorage.setItem("omega-chat-sidebar", sidebarOpen ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem("omega-chat-sidebar-width"));
      if (Number.isFinite(saved) && saved > 0) setSidebarWidth(clampSidebarWidth(saved));
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEffect(() => {
    if (firstWidthEffect.current) {
      firstWidthEffect.current = false;
      return;
    }
    try {
      localStorage.setItem("omega-chat-sidebar-width", String(sidebarWidth));
    } catch {
      /* storage unavailable */
    }
  }, [sidebarWidth]);

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setDrawerOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  function startResize(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeState.current = { pointerId: e.pointerId, startX: e.clientX, startWidth: sidebarWidth };
  }

  function resize(e: ReactPointerEvent<HTMLDivElement>) {
    const start = resizeState.current;
    if (!start || start.pointerId !== e.pointerId) return;
    setSidebarWidth(clampSidebarWidth(start.startWidth + e.clientX - start.startX));
  }

  function stopResize(e: ReactPointerEvent<HTMLDivElement>) {
    if (resizeState.current?.pointerId !== e.pointerId) return;
    resizeState.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function resizeWithKeyboard(e: ReactKeyboardEvent<HTMLDivElement>) {
    let next: number | undefined;
    if (e.key === "ArrowLeft") next = sidebarWidth - 16;
    else if (e.key === "ArrowRight") next = sidebarWidth + 16;
    else if (e.key === "Home") next = MIN_SIDEBAR_WIDTH;
    else if (e.key === "End") next = MAX_SIDEBAR_WIDTH;
    else return;
    e.preventDefault();
    setSidebarWidth(clampSidebarWidth(next));
  }

  const state: ShellState = {
    sidebarOpen,
    drawerOpen,
    toggleSidebar: () => setSidebarOpen((v) => !v),
    openDrawer: () => setDrawerOpen(true),
  };

  return (
    <ShellContext.Provider value={state}>
      <div className="flex h-dvh overflow-hidden bg-background text-foreground" data-sidebar={sidebarOpen ? "open" : "closed"}>
        {sidebarOpen ? (
          <aside
            id="app-sidebar"
            className="chat-mono relative hidden shrink-0 border-r border-border bg-[#090909] md:flex"
            style={{ width: sidebarWidth }}
          >
            <ThreadSidebar sidebar={sidebar} />
            <div
              role="separator"
              aria-label="Resize sidebar"
              aria-orientation="vertical"
              aria-valuemin={MIN_SIDEBAR_WIDTH}
              aria-valuemax={MAX_SIDEBAR_WIDTH}
              aria-valuenow={sidebarWidth}
              tabIndex={0}
              title="Drag to resize · Double-click to reset"
              className="absolute inset-y-0 right-0 z-20 w-2 translate-x-1/2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-transparent after:transition-colors hover:after:bg-foreground/30 focus-visible:after:bg-foreground/50"
              onPointerDown={startResize}
              onPointerMove={resize}
              onPointerUp={stopResize}
              onPointerCancel={stopResize}
              onLostPointerCapture={() => { resizeState.current = null; }}
              onKeyDown={resizeWithKeyboard}
              onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
            />
          </aside>
        ) : null}

        {drawerOpen ? (
          <div className="chat-mono fixed inset-0 z-40 md:hidden">
            <button
              type="button"
              aria-label="Close navigation"
              className="absolute inset-0 bg-black/70"
              onClick={() => setDrawerOpen(false)}
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Navigation"
              className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] border-r border-border bg-[#090909] shadow-xl"
            >
              <ThreadSidebar
                sidebar={sidebar}
                onNavigate={() => setDrawerOpen(false)}
                onClose={() => setDrawerOpen(false)}
              />
            </div>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </ShellContext.Provider>
  );
}
