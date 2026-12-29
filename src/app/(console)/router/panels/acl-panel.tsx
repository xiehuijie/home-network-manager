"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { AclRule } from "@/lib/router/types";

import { isRowEnabled } from "./shared";

type AclPanelProps = {
  routerId: string;
};

/** ACL 规则只读展示：首版不支持在本面板增删改，请前往路由器 Web 管理界面操作 */
export function AclPanel({ routerId }: AclPanelProps) {
  const [rules, setRules] = useState<AclRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ ok: boolean; rules?: AclRule[] }>(
        `/api/routers/${routerId}/acl`,
        { fallbackError: "读取防火墙 ACL 规则失败" },
      );
      setRules(Array.isArray(data.rules) ? data.rules : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "网络请求失败，无法读取防火墙 ACL 规则。");
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">防火墙 ACL 规则</span>
              <GlassBadge className="bg-slate-500/15 text-slate-600 dark:text-slate-300">
                只读
              </GlassBadge>
            </div>
            <p className="text-[11px] opacity-60">
              仅展示路由器上的 ACL 规则（共 {rules.length} 条）；增删改请前往路由器 Web 管理界面。
            </p>
          </div>
        </div>
        <GlassButton size="sm" disabled={loading} onClick={() => void loadRules()}>
          {loading ? "读取中…" : "刷新规则"}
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
              <th className="px-3 py-2 font-medium">ID</th>
              <th className="px-3 py-2 font-medium">名称</th>
              <th className="px-3 py-2 font-medium">动作</th>
              <th className="px-3 py-2 font-medium">协议</th>
              <th className="px-3 py-2 font-medium">源 → 目的</th>
              <th className="px-3 py-2 font-medium">端口</th>
              <th className="px-3 py-2 font-medium">状态</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/6 dark:divide-white/6">
            {rules.map((rule, idx) => {
              const enabled = isRowEnabled(rule.enabled);
              const action = rule.action?.toLowerCase();
              const isDeny = action === "deny" || action === "block" || action === "drop";
              return (
                <tr
                  key={`${rule.id ?? "rule"}-${idx}`}
                  className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                >
                  <td className="px-3 py-2 font-mono opacity-60">
                    {rule.id !== undefined ? String(rule.id) : "—"}
                  </td>
                  <td className="px-3 py-2 font-medium">{rule.tagname ?? "—"}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        isDeny
                          ? "text-rose-600 dark:text-rose-300"
                          : "text-emerald-600 dark:text-emerald-300"
                      }`}
                    >
                      {rule.action ?? "—"}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono opacity-75">{rule.protocol ?? "—"}</td>
                  <td className="px-3 py-2 font-mono">
                    {rule.src_addr ?? "任意"} → {rule.dst_addr ?? "任意"}
                  </td>
                  <td className="px-3 py-2 font-mono opacity-75">
                    {(rule.src_port ?? rule.dst_port)
                      ? `${rule.src_port || "*"} → ${rule.dst_port || "*"}`
                      : "—"}
                  </td>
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
                </tr>
              );
            })}
            {!loading && rules.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center opacity-55">
                  路由器上暂无 ACL 规则
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
