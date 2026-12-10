"use client";

import dynamic from "next/dynamic";

const DashboardView = dynamic(() => import("./dashboard-view").then((mod) => mod.DashboardView), {
  ssr: false,
  loading: () => (
    <div className="min-h-[26rem] flex-1 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
  ),
});

export default function DashboardPage() {
  return <DashboardView />;
}
