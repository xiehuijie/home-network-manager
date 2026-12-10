"use client";

import { GlassButton, GlassCard } from "@home-network/liquid-glass";
import { useRouter } from "next/navigation";

export function DashboardView() {
  const router = useRouter();

  return (
    <GlassCard className="flex min-h-[26rem] flex-1 flex-col items-center justify-center p-10 text-center">
      <div className="flex max-w-md flex-col items-center gap-4">
        <span className="font-mono text-xs tracking-widest uppercase opacity-50">Dashboard</span>
        <h1 className="text-xl font-semibold tracking-tight">家庭网络运行概览</h1>
        <p className="text-sm leading-relaxed opacity-70">
          仪表盘占位页已就绪。后续将在此展示家庭网络各节点的在线状态、流量监控与快速运维面板。
        </p>
        <div className="pt-1">
          <GlassButton
            material="tinted"
            className="bg-sky-600 text-white"
            onClick={() => router.push("/ssh")}
          >
            前往 SSH 主机管理
          </GlassButton>
        </div>
      </div>
    </GlassCard>
  );
}
