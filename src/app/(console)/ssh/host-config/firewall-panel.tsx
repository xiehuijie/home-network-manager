"use client";

import { GlassButton, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useState } from "react";

import type { FirewallRuleEntry, HostFirewallSnapshot } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../../components/console-feedback";

type FirewallPanelProps = {
  host: SshHostPublic;
};

export function FirewallPanel({ host }: FirewallPanelProps) {
  const [snapshot, setSnapshot] = useState<HostFirewallSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  // 新增规则表单
  const [action, setAction] = useState<"allow" | "deny" | "reject">("allow");
  const [port, setPort] = useState("");
  const [protocol, setProtocol] = useState<"tcp" | "udp" | "any">("tcp");
  const [from, setFrom] = useState("any");
  const [comment, setComment] = useState("");

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/firewall`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostFirewallSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "读取防火墙状态失败。");
        return;
      }
      setSnapshot(data.snapshot);
    } catch {
      setError("网络请求失败，无法读取防火墙配置。");
    } finally {
      setLoading(false);
    }
  }, [host.id]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  async function handleToggle(enable: boolean) {
    if (busy) return;
    const msg = enable
      ? `确定要启用主机防火墙吗？\n系统会在启用前自动添加放行当前 SSH 端口 (${host.port}/tcp) 的保护规则，避免失联。`
      : "确定要停用主机防火墙吗？停用后所有入站端口将不再受防火墙拦截。";
    if (
      !(await confirmAction(msg, {
        title: enable ? "启用防火墙" : "停用防火墙",
        confirmLabel: enable ? "确认启用" : "确认停用",
        destructive: !enable,
      }))
    )
      return;

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/firewall`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "toggle", enable }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostFirewallSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "切换防火墙状态失败。");
        return;
      }
      setSnapshot(data.snapshot);
      setSuccess(
        enable ? `防火墙已启用（已自动放行 SSH 端口 ${host.port}/tcp）。` : "防火墙已停用。",
      );
    } catch {
      setError("切换防火墙状态请求失败。");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddRule() {
    if (busy || !port.trim()) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/firewall`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "add",
          action,
          port: port.trim(),
          protocol,
          from: from.trim() || "any",
          comment: comment.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostFirewallSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "新增防火墙规则失败。");
        return;
      }
      setSnapshot(data.snapshot);
      setPort("");
      setComment("");
      setSuccess("防火墙规则已添加并生效。");
    } catch {
      setError("提交新增规则请求失败。");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRule(rule: FirewallRuleEntry) {
    if (busy) return;
    const isSshPort = rule.to.includes(String(host.port)) || rule.to.toLowerCase().includes("ssh");
    const confirmText = isSshPort
      ? `⚠️ 高危提示：该规则疑似涉及当前 SSH 端口 (${host.port})！删除后可能导致无法继续连接主机。\n规则：${rule.rawLine}\n\n确定仍要删除吗？`
      : `确定要删除防火墙规则「${rule.to} (${rule.action} from ${rule.from})」吗？`;
    if (!(await confirmAction(confirmText, { title: "删除防火墙规则", confirmLabel: "删除" })))
      return;

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/firewall`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          number: rule.number,
          rawSpec: rule.rawLine,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostFirewallSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "删除防火墙规则失败。");
        return;
      }
      setSnapshot(data.snapshot);
      setSuccess("已删除指定防火墙规则。");
    } catch {
      setError("删除规则请求失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">防火墙管理</h3>
            {snapshot ? (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  snapshot.active
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${
                    snapshot.active ? "bg-emerald-500" : "bg-slate-400"
                  }`}
                />
                {snapshot.active ? "默认拒绝已启用" : "默认放行模式"}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs opacity-65">
            后端：{snapshot?.backendLabel ?? "探测中…"}
            {snapshot?.defaultIncoming
              ? ` · 默认策略：入站 ${snapshot.defaultIncoming} / 出站 ${snapshot.defaultOutgoing ?? "allow"}`
              : snapshot?.defaultZone
                ? ` · 默认区域：${snapshot.defaultZone}`
                : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {snapshot?.canManageRules ? (
            <GlassButton
              size="sm"
              material={snapshot.active ? "clear" : "tinted"}
              className={
                snapshot.active ? "text-amber-700 dark:text-amber-300" : "bg-emerald-600 text-white"
              }
              disabled={busy || loading}
              onClick={() => void handleToggle(!snapshot.active)}
            >
              {snapshot.active ? "停用防火墙" : "启用防火墙"}
            </GlassButton>
          ) : null}
          <GlassButton size="sm" onClick={() => setShowRaw((v) => !v)}>
            {showRaw ? "隐藏原始输出" : "查看原始规则"}
          </GlassButton>
          <GlassButton size="sm" disabled={loading || busy} onClick={() => void loadSnapshot()}>
            {loading ? "读取中…" : "刷新"}
          </GlassButton>
        </div>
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

      {/* 可视化新增规则（UFW / firewalld） */}
      {snapshot?.canManageRules ? (
        <GlassCard className="flex flex-col gap-3 p-4">
          <div className="text-xs font-semibold">新增端口 / 来源规则</div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <GlassSelect
              label="动作"
              className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
              value={action}
              options={[
                { value: "allow", label: "放行 (ALLOW)" },
                { value: "deny", label: "丢弃 (DENY)" },
                { value: "reject", label: "拒绝 (REJECT)" },
              ]}
              onValueChange={(v) => {
                if (v === "allow" || v === "deny" || v === "reject") setAction(v);
              }}
            />
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-70">端口 / 范围</span>
              <GlassInput
                size="sm"
                placeholder="例如 80 或 8000:8100"
                value={port}
                onValueChange={setPort}
              />
            </label>
            <GlassSelect
              label="协议"
              className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
              value={protocol}
              options={[
                { value: "tcp", label: "TCP" },
                { value: "udp", label: "UDP" },
                { value: "any", label: "TCP + UDP" },
              ]}
              onValueChange={(v) => {
                if (v === "tcp" || v === "udp" || v === "any") setProtocol(v);
              }}
            />
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-70">来源 IP / 网段</span>
              <GlassInput
                size="sm"
                placeholder="any 或 192.168.10.0/24"
                value={from}
                onValueChange={setFrom}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-70">备注（可选）</span>
              <GlassInput
                size="sm"
                placeholder="例如 Web 服务"
                value={comment}
                onValueChange={setComment}
              />
            </label>
          </div>
          <div className="flex justify-end">
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={busy || !port.trim()}
              onClick={() => void handleAddRule()}
            >
              {busy ? "写入中…" : "添加规则"}
            </GlassButton>
          </div>
        </GlassCard>
      ) : null}

      {/* 规则列表或原始规则集 */}
      {snapshot?.canManageRules && !showRaw ? (
        <div className="max-h-[40vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
              <tr>
                <th className="px-3 py-2 font-medium">#</th>
                <th className="px-3 py-2 font-medium">目标端口 / 服务</th>
                <th className="px-3 py-2 font-medium">动作</th>
                <th className="px-3 py-2 font-medium">来源</th>
                <th className="px-3 py-2 font-medium">备注</th>
                <th className="px-3 py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/6 dark:divide-white/6">
              {snapshot.rules.map((rule) => (
                <tr key={rule.id} className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]">
                  <td className="px-3 py-2 font-mono opacity-65">{rule.number ?? "—"}</td>
                  <td className="px-3 py-2 font-mono font-medium">{rule.to}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                        rule.action === "ALLOW"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : rule.action === "LIMIT"
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                      }`}
                    >
                      {`${rule.action} ${rule.direction}`}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono">{rule.from}</td>
                  <td className="px-3 py-2 opacity-70">{rule.comment ?? "—"}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteRule(rule)}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-300"
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
              {snapshot.rules.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center opacity-55">
                    {snapshot.backend === "nftables"
                      ? "托管表 inet hnc_firewall 中暂无自定义规则（Docker / WireGuard 等系统规则独立保留，可点击「查看原始规则」查看）。"
                      : "当前无自定义防火墙规则"}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : (
        <pre className="max-h-[44vh] overflow-auto rounded-2xl border border-black/10 bg-slate-950/90 p-4 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-100 dark:border-white/10">
          {snapshot?.rawOutput || "正在加载规则输出…"}
        </pre>
      )}
    </div>
  );
}
