"use client";

import dynamic from "next/dynamic";

const SshManager = dynamic(() => import("./ssh-manager").then((mod) => mod.SshManager), {
  ssr: false,
  loading: () => (
    <div className="space-y-6">
      <div className="h-12 w-64 animate-pulse rounded-full bg-white/50 dark:bg-white/10" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="h-36 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
        <div className="h-36 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
      </div>
    </div>
  ),
});

export default function SshPage() {
  return <SshManager />;
}
