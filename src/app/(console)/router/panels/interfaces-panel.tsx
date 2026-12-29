"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { InterfaceStatus } from "@/lib/router/types";

import { formatBps } from "./shared";

type InterfacesPanelProps = {
  routerId: string;
};

function kindBadge(kind: InterfaceStatus["kind"]) {
  if (kind === "wan") {
    return <GlassBadge className="bg-sky-500/15 text-sky-700 dark:text-sky-300">WAN</GlassBadge>;
  }
  if (kind === "lan") {
    return (
      <GlassBadge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
        LAN
      </GlassBadge>
    );
  }
  return (
    <GlassBadge className="bg-slate-500/15 text-slate-600 dark:text-slate-300">其他</GlassBadge>
  );
}

export function InterfacesPanel({ routerId }: InterfacesPanelProps) {
  const [interfaces, setInterfaces] = useState<InterfaceStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadInterfaces = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ ok: boolean; interfaces?: InterfaceStatus[] }>(
        `/api/routers/${routerId}/interfaces`,
        { fallbackError: "读取接口状态失败" },
      );
      setInterfaces(Array.isArray(data.interfaces) ? data.interfaces : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "网络请求失败，无法读取接口状态。");
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void loadInterfaces();
  }, [loadInterfaces]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <span className="text-sm font-semibold">接口流量</span>
          <p className="text-[11px] opacity-60">
            各网络接口的实时上下行速率与链路状态（共 {interfaces.length} 个接口）
          </p>
        </div>
        <GlassButton size="sm" disabled={loading} onClick={() => void loadInterfaces()}>
          {loading ? "读取中…" : "刷新接口"}
        </GlassButton>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      <div className="max-h-[52vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
            <tr>
              <th className="px-3 py-2 font-medium">接口名</th>
              <th className="px-3 py-2 font-medium">类型</th>
              <th className="px-3 py-2 font-medium">IP 地址</th>
              <th className="px-3 py-2 font-medium">链路状态</th>
              <th className="px-3 py-2 font-medium">↓ 下行</th>
              <th className="px-3 py-2 font-medium">↑ 上行</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/6 dark:divide-white/6">
            {interfaces.map((item, idx) => {
              const up = item.status?.toLowerCase();
              const linkUp = up === "up" || up === "connected" || up === "1" || up === "true";
              return (
                <tr
                  key={`${item.name ?? "iface"}-${idx}`}
                  className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                >
                  <td className="px-3 py-2 font-mono font-medium">{item.name ?? "—"}</td>
                  <td className="px-3 py-2">{kindBadge(item.kind)}</td>
                  <td className="px-3 py-2 font-mono">{item.ip ?? "—"}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-flex items-center gap-1.5 font-mono text-[11px] ${
                        linkUp ? "text-emerald-700 dark:text-emerald-300" : "text-slate-500"
                      }`}
                    >
                      <span
                        className={`size-1.5 rounded-full ${linkUp ? "bg-emerald-500" : "bg-slate-400"}`}
                      />
                      {item.status ?? "未知"}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono">{formatBps(item.downBps)}</td>
                  <td className="px-3 py-2 font-mono">{formatBps(item.upBps)}</td>
                </tr>
              );
            })}
            {!loading && interfaces.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center opacity-55">
                  未读取到接口信息
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
