"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { HostRouteEntry } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../../components/console-feedback";

type RoutesPanelProps = {
  host: SshHostPublic;
};

export function RoutesPanel({ host }: RoutesPanelProps) {
  const [routes, setRoutes] = useState<HostRouteEntry[]>([]);
  const [familyFilter, setFamilyFilter] = useState<"ipv4" | "ipv6">("ipv4");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // 新增路由表单
  const [destination, setDestination] = useState("");
  const [gateway, setGateway] = useState("");
  const [dev, setDev] = useState("");
  const [metric, setMetric] = useState("");

  const loadRoutes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/routes`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        routes?: HostRouteEntry[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !Array.isArray(data.routes)) {
        setError(data?.error ?? "读取路由表失败。");
        return;
      }
      setRoutes(data.routes);
    } catch {
      setError("网络请求失败，无法读取路由表。");
    } finally {
      setLoading(false);
    }
  }, [host.id]);

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes]);

  const visibleRoutes = useMemo(
    () => routes.filter((r) => r.family === familyFilter),
    [routes, familyFilter],
  );

  async function handleAddRoute() {
    if (busy || !destination.trim()) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/routes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          family: familyFilter,
          destination: destination.trim(),
          gateway: gateway.trim() || undefined,
          dev: dev.trim() || undefined,
          metric: metric.trim() ? Number.parseInt(metric.trim(), 10) : undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        routes?: HostRouteEntry[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !Array.isArray(data.routes)) {
        setError(data?.error ?? "新增静态路由失败。");
        return;
      }
      setRoutes(data.routes);
      setDestination("");
      setGateway("");
      setDev("");
      setMetric("");
      setSuccess("静态路由已写入内核路由表并生效。");
    } catch {
      setError("提交新增路由请求失败。");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRoute(route: HostRouteEntry) {
    if (busy) return;
    const warn = route.isDefault
      ? "⚠️ 警告：你即将删除默认路由！这很可能导致主机立刻失联无法 SSH 访问。\n\n确定仍要删除该默认路由吗？"
      : `确定要删除路由「${route.destination}${route.gateway ? ` via ${route.gateway}` : ""}${route.dev ? ` dev ${route.dev}` : ""}」吗？`;
    if (!(await confirmAction(warn, { title: "删除路由规则", confirmLabel: "确认删除" }))) return;

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/routes`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          family: route.family,
          destination: route.destination,
          gateway: route.gateway,
          dev: route.dev,
          metric: route.metric,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        routes?: HostRouteEntry[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !Array.isArray(data.routes)) {
        setError(data?.error ?? "删除路由失败。");
        return;
      }
      setRoutes(data.routes);
      setSuccess(`已删除路由 ${route.destination}。`);
    } catch {
      setError("删除路由请求失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-3">
          <GlassTabs
            aria-label="路由协议栈切换"
            size="sm"
            value={familyFilter}
            onValueChange={(v) => setFamilyFilter(v as "ipv4" | "ipv6")}
            options={[
              {
                value: "ipv4",
                label: `IPv4 路由 (${routes.filter((r) => r.family === "ipv4").length})`,
              },
              {
                value: "ipv6",
                label: `IPv6 路由 (${routes.filter((r) => r.family === "ipv6").length})`,
              },
            ]}
          />
        </div>
        <GlassButton size="sm" disabled={loading || busy} onClick={() => void loadRoutes()}>
          {loading ? "读取中…" : "刷新路由表"}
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

      {success ? (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-200">
          {success}
        </div>
      ) : null}

      {/* 新增静态路由 */}
      <GlassCard className="flex flex-col gap-3 p-4">
        <div className="text-xs font-semibold">
          新增 {familyFilter.toUpperCase()} 静态路由（实时写入内核路由表）
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">目标网段 (CIDR / default)</span>
            <GlassInput
              placeholder={familyFilter === "ipv4" ? "192.168.100.0/24" : "fd00::/64"}
              value={destination}
              onValueChange={setDestination}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">下一跳网关 (via)</span>
            <GlassInput
              placeholder={familyFilter === "ipv4" ? "192.168.10.1" : "fe80::1"}
              value={gateway}
              onValueChange={setGateway}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">出接口 (dev，可选)</span>
            <GlassInput placeholder="例如 eth0 / wg0" value={dev} onValueChange={setDev} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">跃点数 Metric（可选）</span>
            <GlassInput placeholder="例如 100" value={metric} onValueChange={setMetric} />
          </label>
        </div>
        <div className="flex justify-end">
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={busy || !destination.trim() || (!gateway.trim() && !dev.trim())}
            onClick={() => void handleAddRoute()}
          >
            {busy ? "写入中…" : "添加路由"}
          </GlassButton>
        </div>
      </GlassCard>

      {/* 路由表 */}
      <div className="max-h-[42vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
            <tr>
              <th className="px-3 py-2 font-medium">目标网段</th>
              <th className="px-3 py-2 font-medium">网关 (via)</th>
              <th className="px-3 py-2 font-medium">出接口</th>
              <th className="px-3 py-2 font-medium">来源 / 协议</th>
              <th className="px-3 py-2 font-medium">Metric</th>
              <th className="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/6 dark:divide-white/6">
            {visibleRoutes.map((route, idx) => (
              <tr
                key={`${route.family}-${route.destination}-${route.gateway ?? ""}-${route.dev ?? ""}-${idx}`}
                className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
              >
                <td className="px-3 py-2 font-mono font-medium">
                  <div className="flex items-center gap-1.5">
                    <span>{route.destination}</span>
                    {route.isDefault ? (
                      <GlassBadge className="bg-sky-500/15 text-sky-700 dark:text-sky-300">
                        默认
                      </GlassBadge>
                    ) : null}
                  </div>
                </td>
                <td className="px-3 py-2 font-mono">{route.gateway ?? "直连"}</td>
                <td className="px-3 py-2 font-mono">{route.dev ?? "—"}</td>
                <td className="px-3 py-2 font-mono text-[11px] opacity-70">
                  {route.protocol ?? "—"}
                  {route.scope ? ` · ${route.scope}` : ""}
                </td>
                <td className="px-3 py-2 font-mono opacity-75">{route.metric ?? "—"}</td>
                <td className="px-3 py-2 text-right">
                  {route.protocol === "kernel" && route.scope === "link" ? (
                    <span className="text-[10px] opacity-40">内核直连</span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteRoute(route)}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-300"
                    >
                      删除
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!loading && visibleRoutes.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center opacity-55">
                  当前协议栈无路由记录
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
