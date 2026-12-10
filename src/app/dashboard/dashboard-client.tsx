"use client";

import dynamic from "next/dynamic";

const DashboardView = dynamic(() => import("./dashboard-view").then((mod) => mod.DashboardView), {
  ssr: false,
  loading: () => (
    <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-8">
      <div className="h-12 w-64 animate-pulse rounded-full bg-white/50 dark:bg-white/10" />
      <div className="min-h-[26rem] flex-1 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
    </div>
  ),
});

export function DashboardClient() {
  return <DashboardView />;
}
