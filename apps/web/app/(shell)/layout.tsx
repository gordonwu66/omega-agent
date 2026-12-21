"use client";

import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/app-shell";

/** Every app route except the /art lab renders beside the thread sidebar. */
export default function ShellLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
