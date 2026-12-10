"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

const ConsoleNavigation = dynamic(
  () => import("./console-navigation").then((mod) => mod.ConsoleNavigation),
  {
    ssr: false,
    loading: () => (
      <main className="flex min-h-dvh flex-1 flex-col bg-slate-100 px-6 py-8 dark:bg-slate-950">
        <div className="mx-auto w-full max-w-6xl space-y-6">
          <div className="h-10 w-56 animate-pulse rounded-full bg-white/50 dark:bg-white/10" />
          <div className="h-96 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
        </div>
      </main>
    ),
  },
);

export function ConsoleShell({ children }: { children: ReactNode }) {
  return <ConsoleNavigation>{children}</ConsoleNavigation>;
}
