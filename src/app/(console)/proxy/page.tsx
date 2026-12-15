"use client";

import dynamic from "next/dynamic";

const ProxyView = dynamic(() => import("./proxy-view").then((m) => m.ProxyView), {
  ssr: false,
  loading: () => (
    <div className="flex flex-col gap-6">
      <div className="h-24 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
      <div className="h-96 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
    </div>
  ),
});

export default function TransparentProxyPage() {
  return <ProxyView />;
}
