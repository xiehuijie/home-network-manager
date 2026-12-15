"use client";

import dynamic from "next/dynamic";

const PackagesView = dynamic(() => import("./packages-view").then((mod) => mod.PackagesView), {
  ssr: false,
  loading: () => (
    <div className="space-y-4">
      <div className="h-14 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
      <div className="h-72 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
    </div>
  ),
});

export default function PackagesPage() {
  return <PackagesView />;
}
