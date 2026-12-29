"use client";

import { GlassBadge, GlassButton, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { DhcpStaticBinding, DhcpStaticBindingInput } from "@/lib/router/types";

import { confirmAction } from "../../components/console-feedback";
import { isRowEnabled } from "./shared";

type DhcpStaticPanelProps = {
  routerId: string;
};

type BindingFormState = {
  name: string;
  ipAddr: string;
  mac: string;
  iface: string;
  gateway: string;
  hostname: string;
  comment: string;
  enabled: boolean;
};

const EMPTY_FORM: BindingFormState = {
  name: "",
  ipAddr: "",
  mac: "",
  iface: "",
  gateway: "",
  hostname: "",
  comment: "",
  enabled: true,
};

export function DhcpStaticPanel({ routerId }: DhcpStaticPanelProps) {
  const [bindings, setBindings] = useState<DhcpStaticBinding[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | number | null>(null);
  const [form, setForm] = useState<BindingFormState>(EMPTY_FORM);

  const loadBindings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ ok: boolean; bindings?: DhcpStaticBinding[] }>(
        `/api/routers/${routerId}/dhcp-static`,
        { fallbackError: "读取 DHCP 静态绑定失败" },
      );
      setBindings(Array.isArray(data.bindings) ? data.bindings : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "网络请求失败，无法读取 DHCP 静态绑定。");
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void loadBindings();
  }, [loadBindings]);

  function patchForm(patch: Partial<BindingFormState>) {
    setForm((prev) => ({ ...prev, ...patch }));
  }

  function resetForm() {
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  function startEdit(binding: DhcpStaticBinding) {
    setEditingId(binding.id);
    setForm({
      name: binding.tagname ?? "",
      ipAddr: binding.ip_addr ?? "",
      mac: binding.mac ?? "",
      iface: binding.interface ?? "",
      gateway: binding.gateway ?? "",
      hostname: binding.hostname ?? "",
      comment: binding.comment ?? "",
      enabled: isRowEnabled(binding.enabled),
    });
    setError(null);
    setSuccess(null);
  }

  function buildInput(): DhcpStaticBindingInput | string {
    if (!form.name.trim()) return "请填写绑定名称。";
    if (!form.ipAddr.trim()) return "请填写分配的 IP 地址。";
    if (!form.mac.trim()) return "请填写 MAC 地址。";
    if (!form.iface.trim()) return "请填写所属接口。";
    return {
      name: form.name.trim(),
      ipAddr: form.ipAddr.trim(),
      mac: form.mac.trim().toUpperCase(),
      interface: form.iface.trim(),
      gateway: form.gateway.trim() || undefined,
      hostname: form.hostname.trim() || undefined,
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
          `/api/routers/${routerId}/dhcp-static/${encodeURIComponent(String(editingId))}`,
          {
            method: "PUT",
            body: JSON.stringify(input),
            fallbackError: "更新 DHCP 静态绑定失败",
          },
        );
        setSuccess(`绑定「${input.name}」已更新。`);
      } else {
        await apiFetch(`/api/routers/${routerId}/dhcp-static`, {
          method: "POST",
          body: JSON.stringify(input),
          fallbackError: "新增 DHCP 静态绑定失败",
        });
        setSuccess(`绑定「${input.name}」已添加。`);
      }
      resetForm();
      await loadBindings();
    } catch (e) {
      setError(e instanceof Error ? e.message : "提交 DHCP 静态绑定请求失败。");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggle(binding: DhcpStaticBinding) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(
        `/api/routers/${routerId}/dhcp-static/${encodeURIComponent(String(binding.id))}`,
        {
          method: "PATCH",
          body: JSON.stringify({ enabled: !isRowEnabled(binding.enabled) }),
          fallbackError: "切换绑定启用状态失败",
        },
      );
      await loadBindings();
    } catch (e) {
      setError(e instanceof Error ? e.message : "切换绑定启用状态请求失败。");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(binding: DhcpStaticBinding) {
    if (busy) return;
    if (
      !(await confirmAction(
        `确定要删除 DHCP 静态绑定「${binding.tagname ?? String(binding.id)}」（${binding.ip_addr ?? "—"} ↔ ${binding.mac ?? "—"}）吗？`,
        { title: "删除 DHCP 绑定", confirmLabel: "确认删除" },
      ))
    )
      return;

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(
        `/api/routers/${routerId}/dhcp-static/${encodeURIComponent(String(binding.id))}`,
        { method: "DELETE", fallbackError: "删除 DHCP 静态绑定失败" },
      );
      if (editingId === binding.id) resetForm();
      await loadBindings();
      setSuccess(`已删除绑定「${binding.tagname ?? String(binding.id)}」。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除 DHCP 静态绑定请求失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <span className="text-sm font-semibold">DHCP 静态绑定</span>
          <p className="text-[11px] opacity-60">
            通过 iKuai API 管理 MAC ↔ IP 固定分配（共 {bindings.length} 条）
          </p>
        </div>
        <GlassButton size="sm" disabled={loading || busy} onClick={() => void loadBindings()}>
          {loading ? "读取中…" : "刷新绑定表"}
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
          {editingId !== null ? `编辑静态绑定 · #${editingId}` : "新增 DHCP 静态绑定"}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">名称 *</span>
            <GlassInput
              placeholder="例如：NAS 固定地址"
              value={form.name}
              onValueChange={(v) => patchForm({ name: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">IP 地址 *</span>
            <GlassInput
              className="font-mono"
              placeholder="192.168.9.50"
              value={form.ipAddr}
              onValueChange={(v) => patchForm({ ipAddr: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">MAC 地址 *</span>
            <GlassInput
              className="font-mono"
              placeholder="AA:BB:CC:DD:EE:FF"
              value={form.mac}
              onValueChange={(v) => patchForm({ mac: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">所属接口 *</span>
            <GlassInput
              className="font-mono"
              placeholder="例如 lan0"
              value={form.iface}
              onValueChange={(v) => patchForm({ iface: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">网关（可选）</span>
            <GlassInput
              className="font-mono"
              placeholder="留空使用 DHCP 默认网关"
              value={form.gateway}
              onValueChange={(v) => patchForm({ gateway: v })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">主机名（可选）</span>
            <GlassInput
              placeholder="例如 nas-home"
              value={form.hostname}
              onValueChange={(v) => patchForm({ hostname: v })}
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
            {busy ? "写入中…" : editingId !== null ? "保存修改" : "添加绑定"}
          </GlassButton>
        </div>
      </GlassCard>

      {/* 绑定表 */}
      <div className="max-h-[42vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
            <tr>
              <th className="px-3 py-2 font-medium">ID</th>
              <th className="px-3 py-2 font-medium">名称</th>
              <th className="px-3 py-2 font-medium">IP 地址</th>
              <th className="px-3 py-2 font-medium">MAC 地址</th>
              <th className="px-3 py-2 font-medium">接口</th>
              <th className="px-3 py-2 font-medium">主机名</th>
              <th className="px-3 py-2 font-medium">状态</th>
              <th className="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/6 dark:divide-white/6">
            {bindings.map((binding, idx) => {
              const enabled = isRowEnabled(binding.enabled);
              return (
                <tr
                  key={`${binding.id}-${idx}`}
                  className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                >
                  <td className="px-3 py-2 font-mono opacity-60">{String(binding.id)}</td>
                  <td className="px-3 py-2 font-medium">{binding.tagname ?? "—"}</td>
                  <td className="px-3 py-2 font-mono">{binding.ip_addr ?? "—"}</td>
                  <td className="px-3 py-2 font-mono">{binding.mac ?? "—"}</td>
                  <td className="px-3 py-2 font-mono">{binding.interface ?? "—"}</td>
                  <td className="px-3 py-2 font-mono opacity-75">{binding.hostname ?? "—"}</td>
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
                        onClick={() => startEdit(binding)}
                        className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-700 transition hover:bg-sky-500/20 disabled:opacity-40 dark:text-sky-300"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggle(binding)}
                        className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-700 transition hover:bg-amber-500/20 disabled:opacity-40 dark:text-amber-300"
                      >
                        {enabled ? "停用" : "启用"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDelete(binding)}
                        className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-300"
                      >
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!loading && bindings.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center opacity-55">
                  路由器上暂无 DHCP 静态绑定
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
