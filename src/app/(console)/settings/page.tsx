"use client";

import dynamic from "next/dynamic";

const SettingsView = dynamic(() => import("./settings-view").then((mod) => mod.SettingsView), {
  ssr: false,
  loading: () => (
    <div className="space-y-6">
      <div className="h-12 w-64 animate-pulse rounded-full bg-white/50 dark:bg-white/10" />
      <div className="h-64 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
    </div>
  ),
});

export default function SettingsPage() {
  return <SettingsView />;
}
