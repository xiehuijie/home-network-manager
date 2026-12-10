"use client";

import { GlassBadge, GlassCard } from "@home-network/liquid-glass";

import { LogoutButton } from "./logout-button";

export function DashboardView() {
  return (
    <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
            ONLINE
          </GlassBadge>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">仪表盘 · Dashboard</h1>
            <p className="text-xs opacity-65">家庭网络集成化配置与运行状态监控</p>
          </div>
        </div>
        <LogoutButton />
      </header>

      <GlassCard className="flex min-h-[26rem] flex-1 flex-col items-center justify-center p-10 text-center">
        <div className="flex max-w-md flex-col items-center gap-3">
          <span className="font-mono text-xs tracking-widest uppercase opacity-50">
            Dashboard Placeholder
          </span>
          <h2 className="text-lg font-medium">控制台已就绪</h2>
          <p className="text-sm leading-relaxed opacity-70">
            管理员鉴权已通过。后续将在此接入路由器/软路由/服务器节点的 SSH
            连接管理、网络拓扑与实时运行状态卡片。
          </p>
        </div>
      </GlassCard>
    </div>
  );
}
