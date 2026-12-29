"use client";

import { GlassBadge, GlassButton, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { StaticRoute, StaticRouteInput } from "@/lib/router/types";

import { confirmAction } from "../../components/console-feedback";
import { isRowEnabled } from "./shared";

type StaticRoutesPanelProps = {
  routerId: string;
};

type RouteFormState = {
  name: string;
  dstAddr: string;
  gateway: string;
  netmask: string;
  iface: string;
  priority: string;
  comment: string;
  enabled: boolean;
};

const EMPTY_FORM: RouteFormState = {
  name: "",
  dstAddr: "",
  gateway: "",
  netmask: "",
  iface: "",
  priority: "",
  comment: "",
  enabled: true,
};

export function StaticRoutesPanel({ routerId }: StaticRoutesPanelProps) {
  const [routes, setRoutes] = useState<StaticRoute[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | number | null>(null);
  const [form, setForm] = useState<RouteFormState>(EMPTY_FORM);

  const loadRoutes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ ok: boolean; routes?: StaticRoute[] }>(
        `/api/routers/${routerId}/static-routes`,
        { fallbackError: "读取静态路由失败" },
      );
      setRoutes(Array.isArray(data.routes) ? data.routes : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "网络请求失败，无法读取静态路由表。");
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes]);

  function patchForm(patch: Partial<RouteFormState>) {
    setForm((prev) => ({ ...prev, ...patch }));
  }

  function resetForm() {
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  function startEdit(route: StaticRoute) {
    setEditingId(route.id);
    setForm({
      name: route.tagname ?? "",
      dstAddr: route.dst_addr ?? "",
      gateway: route.gateway ?? "",
      netmask: route.netmask ?? "",
      iface: route.interface ?? "",
      priority: route.prio !== undefined ? String(route.prio) : "",
      comment: route.comment ?? "",
      enabled: isRowEnabled(route.enabled),
    });
    setError(null);
    setSuccess(null);
  }

  function buildInput(): StaticRouteInput | string {
    if (!form.name.trim()) return "请填写路由名称。";
    if (!form.dstAddr.trim()) return "请填写目标网络地址。";
    if (!form.gateway.trim()) return "请填写下一跳网关。";
    if (!form.iface.trim()) return "请填写出接口。";
    const priority = form.priority.trim() ? Number.parseInt(form.priority.trim(), 10) : undefined;
    if (priority !== undefined && !Number.isFinite(priority)) {
      return "优先级必须是整数。";
    }
    return {
      name: form.name.trim(),
      dstAddr: form.dstAddr.trim(),
      gateway: form.gateway.trim(),
      netmask: form.netmask.trim() || undefined,
      interface: form.iface.trim(),
      priority,
      comment: form.comment.trim() || undefined,
      enabled: form.enabled,
    };
  }

  async function handleSubmit() {
    if (busy) return;
    const input = buildInput();
    if (typeof input === "string") {
      setError(input);
      return;
    }

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      if (editingId !== null) {
        await apiFetch(
          `/api/routers/${routerId}/static-routes/${encodeURIComponent(String(editingId))}`,
          {
            method: "PUT",
            body: JSON.stringify(input),
            fallbackError: "更新静态路由失败",
          },
        );
        setSuccess(`静态路由「${input.name}」已更新。`);
      } else {
        await apiFetch(`/api/routers/${routerId}/static-routes`, {
          method: "POST",
          body: JSON.stringify(input),
          fallbackError: "新增静态路由失败",
        });
        setSuccess(`静态路由「${input.name}」已添加。`);
      }
      resetForm();
      await loadRoutes();
    } catch (e) {
      setError(e instanceof Error ? e.message : "提交静态路由请求失败。");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggle(route: StaticRoute) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(
        `/api/routers/${routerId}/static-routes/${encodeURIComponent(String(route.id))}`,
        {
          method: "PATCH",
          body: JSON.stringify({ enabled: !isRowEnabled(route.enabled) }),
          fallbackError: "切换路由启用状态失败",
        },
      );
      await loadRoutes();
    } catch (e) {
      setError(e instanceof Error ? e.message : "切换路由启用状态请求失败。");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(route: StaticRoute) {
    if (busy) return;
    if (
      !(await confirmAction(
        `确定要删除静态路由「${route.tagname ?? String(route.id)}」（${route.dst_addr ?? "—"} → ${route.gateway ?? "—"}）吗？`,
        { title: "删除静态路由", confirmLabel: "确认删除" },
      ))
    )
      return;

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(
        `/api/routers/${routerId}/static-routes/${encodeURIComponent(String(route.id))}`,
        { method: "DELETE", fallbackError: "删除静态路由失败" },
      );
      if (editingId === route.id) resetForm();
      await loadRoutes();
      setSuccess(`已删除静态路由「${route.tagname ?? String(route.id)}」。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除静态路由请求失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <span className="text-sm font-semibold">静态路由表</span>
          <p className="text-[11px] opacity-60">
            通过 iKuai API 实时读写路由器静态路由（共 {routes.length} 条）
          </p>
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

      {/* 新增 / 编辑表单 */}
      <GlassCard className="flex flex-col gap-3 p-4">
        <div className="text-xs font-semibold">
          {editingId !== null ? `编辑静态路由 · #${editingId}` : "新增静态路由"}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">名称 *</span>
            <GlassInput
              placeholder="例如：办公网绕行"
              value={form.name}
              onValueChange={(v) => patchForm({ name: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">目标网络地址 *</span>
            <GlassInput
              className="font-mono"
              placeholder="192.168.100.0"
              value={form.dstAddr}
              onValueChange={(v) => patchForm({ dstAddr: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">下一跳网关 *</span>
            <GlassInput
              className="font-mono"
              placeholder="192.168.9.2"
              value={form.gateway}
              onValueChange={(v) => patchForm({ gateway: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">子网掩码（可选）</span>
            <GlassInput
              className="font-mono"
              placeholder="255.255.255.0"
              value={form.netmask}
              onValueChange={(v) => patchForm({ netmask: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">出接口 *</span>
            <GlassInput
              className="font-mono"
              placeholder="例如 lan0 / wan"
              value={form.iface}
              onValueChange={(v) => patchForm({ iface: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">优先级（可选）</span>
            <GlassInput
              placeholder="例如 10"
              value={form.priority}
              onValueChange={(v) => patchForm({ priority: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">备注（可选）</span>
            <GlassInput
              placeholder="用途说明"
              value={form.comment}
              onValueChange={(v) => patchForm({ comment: v })}
            />
          </label>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">启用状态</span>
            <div>
              <GlassButton
                size="sm"
                material={form.enabled ? "tinted" : undefined}
                className={form.enabled ? "bg-emerald-600 text-white" : undefined}
                onClick={() => patchForm({ enabled: !form.enabled })}
              >
                {form.enabled ? "已启用" : "已停用"}
              </GlassButton>
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          {editingId !== null ? (
            <GlassButton size="sm" type="button" onClick={resetForm}>
              取消编辑
            </GlassButton>
          ) : null}
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            {busy ? "写入中…" : editingId !== null ? "保存修改" : "添加路由"}
          </GlassButton>
        </div>
      </GlassCard>

      {/* 路由表 */}
      <div className="max-h-[42vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
            <tr>
              <th className="px-3 py-2 font-medium">ID</th>
              <th className="px-3 py-2 font-medium">名称</th>
              <th className="px-3 py-2 font-medium">目标网络</th>
              <th className="px-3 py-2 font-medium">网关</th>
              <th className="px-3 py-2 font-medium">掩码</th>
              <th className="px-3 py-2 font-medium">接口</th>
              <th className="px-3 py-2 font-medium">优先级</th>
              <th className="px-3 py-2 font-medium">状态</th>
              <th className="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/6 dark:divide-white/6">
            {routes.map((route, idx) => {
              const enabled = isRowEnabled(route.enabled);
              return (
                <tr
                  key={`${route.id}-${idx}`}
                  className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                >
                  <td className="px-3 py-2 font-mono opacity-60">{String(route.id)}</td>
                  <td className="px-3 py-2 font-medium">{route.tagname ?? "—"}</td>
                  <td className="px-3 py-2 font-mono">{route.dst_addr ?? "—"}</td>
                  <td className="px-3 py-2 font-mono">{route.gateway ?? "—"}</td>
                  <td className="px-3 py-2 font-mono opacity-75">{route.netmask ?? "—"}</td>
                  <td className="px-3 py-2 font-mono">{route.interface ?? "—"}</td>
                  <td className="px-3 py-2 font-mono opacity-75">{route.prio ?? "—"}</td>
                  <td className="px-3 py-2">
                    {enabled ? (
                      <GlassBadge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                        启用
                      </GlassBadge>
                    ) : (
                      <GlassBadge className="bg-slate-500/15 text-slate-600 dark:text-slate-300">
                        停用
                      </GlassBadge>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEdit(route)}
                        className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-700 transition hover:bg-sky-500/20 disabled:opacity-40 dark:text-sky-300"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggle(route)}
                        className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-700 transition hover:bg-amber-500/20 disabled:opacity-40 dark:text-amber-300"
                      >
                        {enabled ? "停用" : "启用"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDelete(route)}
                        className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-300"
                      >
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!loading && routes.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center opacity-55">
                  路由器上暂无静态路由
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
