"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { useCallback, useEffect, useState } from "react";

import type { RouterPublic, RouterStatus } from "@/lib/router/types";

import { ConsoleCard } from "../components/console-card";
import { RouterCard } from "./router-card";
import { RouterConfigModal } from "./router-config-modal";
import { RouterFormModal } from "./router-form-modal";

function SpinnerIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-3.5 ${spinning ? "animate-spin" : ""}`}
    >
      <path d="M16.5 10a6.5 6.5 0 1 1-1.6-4.27" />
      <path d="M16.5 3.5v3.2h-3.2" />
    </svg>
  );
}

export function RouterManager() {
  const [routers, setRouters] = useState<RouterPublic[]>([]);
  const [statuses, setStatuses] = useState<Record<string, RouterStatus>>({});
  const [loading, setLoading] = useState(true);
  /** 正在执行单台状态刷新的路由器 ID 集合 */
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(() => new Set());
  const [syncingList, setSyncingList] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingRouter, setEditingRouter] = useState<RouterPublic | null>(null);
  const [configTarget, setConfigTarget] = useState<RouterPublic | null>(null);

  const fetchStatusesSnapshot = useCallback(async () => {
    try {
      const res = await fetch("/api/routers/status");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        statuses?: Record<string, RouterStatus>;
      } | null;
      if (data?.ok && data.statuses) {
        setStatuses(data.statuses);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchRouters = useCallback(async () => {
    setLoading(true);
    try {
      const [routersRes, statusRes] = await Promise.all([
        fetch("/api/routers"),
        fetch("/api/routers/status"),
      ]);
      const routersData = (await routersRes.json().catch(() => null)) as {
        ok?: boolean;
        routers?: RouterPublic[];
        error?: string;
      } | null;
      const statusData = (await statusRes.json().catch(() => null)) as {
        ok?: boolean;
        statuses?: Record<string, RouterStatus>;
      } | null;

      if (routersData?.ok && Array.isArray(routersData.routers)) {
        setRouters(routersData.routers);
        setError(null);
      } else {
        setError(routersData?.error ?? "加载路由器列表失败。");
      }
      if (statusData?.ok && statusData.statuses) {
        setStatuses(statusData.statuses);
      }
    } catch {
      setError("网络请求失败，无法加载路由器列表。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRouters();
  }, [fetchRouters]);

  // 每 10 秒自动同步一次后台监控采集器的最新状态（与主机管理保持一致）
  useEffect(() => {
    const statusTimer = setInterval(() => {
      void fetchStatusesSnapshot();
    }, 10_000);
    return () => clearInterval(statusTimer);
  }, [fetchStatusesSnapshot]);

  const refreshSingleRouter = useCallback(async (routerId: string) => {
    setRefreshingIds((prev) => {
      const next = new Set(prev);
      next.add(routerId);
      return next;
    });

    try {
      const res = await fetch(`/api/routers/${routerId}/status`, { method: "POST" });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: RouterStatus;
      } | null;
      if (data?.ok && data.status) {
        setStatuses((prev) => ({ ...prev, [routerId]: data.status! }));
      }
    } finally {
      setRefreshingIds((prev) => {
        const next = new Set(prev);
        next.delete(routerId);
        return next;
      });
    }
  }, []);

  /** 全部刷新：并发触发后端逐台采集，每台完成后立即更新自身状态 */
  async function handleRefreshAll() {
    if (syncingList || refreshingIds.size > 0) return;

    if (routers.length === 0) {
      setSyncingList(true);
      try {
        await fetchRouters();
      } finally {
        setSyncingList(false);
      }
      return;
    }

    const targetIds = routers.map((item) => item.id);
    setSyncingList(true);
    setRefreshingIds(new Set(targetIds));
    try {
      await Promise.all(targetIds.map((id) => refreshSingleRouter(id)));
    } finally {
      setSyncingList(false);
    }
  }

  function handleRouterSaved(saved: RouterPublic) {
    setRouters((prev) => {
      const exists = prev.some((item) => item.id === saved.id);
      return exists ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev];
    });
    setFormOpen(false);
    setEditingRouter(null);
    // 保存后立刻对这台路由器执行一次独立状态采集
    void refreshSingleRouter(saved.id);
  }

  function handleRouterDeleted(routerId: string) {
    setRouters((prev) => prev.filter((item) => item.id !== routerId));
    setStatuses((prev) => {
      const next = { ...prev };
      delete next[routerId];
      return next;
    });
    setRefreshingIds((prev) => {
      const next = new Set(prev);
      next.delete(routerId);
      return next;
    });
    setConfigTarget((prev) => (prev?.id === routerId ? null : prev));
  }

  const isGlobalRefreshing = syncingList || refreshingIds.size > 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">路由管理</h1>
          <p className="text-xs opacity-65">
            通过 iKuai API
            纳管主路由与局域网路由器，实时监控在线终端、流量与系统状态，在「更多」菜单中管理静态路由、DHCP
            静态绑定、接口流量与防火墙 ACL。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <GlassButton
            size="sm"
            disabled={isGlobalRefreshing}
            onClick={() => void handleRefreshAll()}
          >
            <SpinnerIcon spinning={isGlobalRefreshing} />
            {isGlobalRefreshing ? "刷新中…" : "刷新全部"}
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            onClick={() => {
              setEditingRouter(null);
              setFormOpen(true);
            }}
          >
            + 添加路由器
          </GlassButton>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="opacity-70 hover:opacity-100"
          >
            关闭
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="h-44 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
          <div className="h-44 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
        </div>
      ) : routers.length === 0 ? (
        <ConsoleCard className="flex flex-col items-center justify-center gap-3 p-10 text-center">
          <span className="font-mono text-xs tracking-widest uppercase opacity-50">No Routers</span>
          <h3 className="text-base font-medium">尚未添加任何路由器</h3>
          <p className="max-w-md text-xs leading-relaxed opacity-70">
            填入 iKuai 路由器的管理地址与 API Token（高级设置 → 系统设置 → API
            Token），即可在弹窗内直接测试连接并纳管。
          </p>
          <div className="pt-2">
            <GlassButton
              material="tinted"
              className="bg-sky-600 text-white"
              onClick={() => {
                setEditingRouter(null);
                setFormOpen(true);
              }}
            >
              添加第一台路由器
            </GlassButton>
          </div>
        </ConsoleCard>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {routers.map((router) => (
            <RouterCard
              key={router.id}
              router={router}
              runtimeStatus={statuses[router.id]}
              refreshing={refreshingIds.has(router.id)}
              onRefresh={(id) => void refreshSingleRouter(id)}
              onOpenConfig={(target) => setConfigTarget(target)}
              onEdit={(target) => {
                setEditingRouter(target);
                setFormOpen(true);
              }}
              onDeleted={handleRouterDeleted}
            />
          ))}
        </div>
      )}

      <RouterConfigModal
        router={configTarget}
        status={configTarget ? statuses[configTarget.id] : undefined}
        onClose={() => setConfigTarget(null)}
        onStatusUpdate={(routerId, status) => {
          setStatuses((prev) => ({ ...prev, [routerId]: status }));
        }}
      />

      <RouterFormModal
        open={formOpen}
        initialRouter={editingRouter}
        onClose={() => setFormOpen(false)}
        onSaved={handleRouterSaved}
      />
    </div>
  );
}
