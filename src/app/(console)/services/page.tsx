"use client";

import dynamic from "next/dynamic";

const ServicesView = dynamic(() => import("./services-view").then((mod) => mod.ServicesView), {
  ssr: false,
  loading: () => (
    <div className="flex flex-col gap-6">
      <div className="h-12 w-72 animate-pulse rounded-2xl bg-white/50 dark:bg-white/10" />
      <div className="h-80 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
    </div>
  ),
});

export default function ServicesPage() {
  return <ServicesView />;
}
