"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { Fail2banManagedJailConfig, Fail2banSnapshot } from "@/lib/fail2ban/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../components/console-feedback";
import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

type Fail2banManagerModalProps = {
  host: SshHostPublic | null;
  onClose: () => void;
};

type Fail2banTab = "bans" | "jails" | "whitelist" | "logs";

function formatRemaining(sec: number | undefined): string {
  if (sec === undefined) return "—";
  if (sec <= 0) return "即将过期";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  if (h > 0) return `${h}小时 ${m}分`;
  return `${Math.max(1, m)}分钟`;
}

export function Fail2banManagerModal({ host, onClose }: Fail2banManagerModalProps) {
  const [tab, setTab] = useState<Fail2banTab>("bans");
  const [snapshot, setSnapshot] = useState<Fail2banSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // 封禁列表筛选与手动封禁
  const [jailFilter, setJailFilter] = useState<string>("all");
  const [banKeyword, setBanKeyword] = useState("");
  const [manualJail, setManualJail] = useState("sshd");
  const [manualIp, setManualIp] = useState("");

  // 规则与白名单编辑态
  const [editableJails, setEditableJails] = useState<Fail2banManagedJailConfig[]>([]);
  const [editableIgnoreIps, setEditableIgnoreIps] = useState<string[]>([]);
  const [newWhitelistIp, setNewWhitelistIp] = useState("");

  // 事件日志筛选
  const [logActionFilter, setLogActionFilter] = useState<string>("all");
  const [logKeyword, setLogKeyword] = useState("");

  const syncFromSnapshot = useCallback((snap: Fail2banSnapshot) => {
    setSnapshot(snap);
    setEditableJails(snap.managedJails.map((j) => ({ ...j })));
    setEditableIgnoreIps([...snap.ignoreIps]);
    if (snap.jails.length > 0) {
      setManualJail((prev) =>
        snap.jails.some((j) => j.name === prev) ? prev : snap.jails[0]!.name,
      );
    }
  }, []);

  const loadSnapshot = useCallback(async () => {
    if (!host) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/fail2ban`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: Fail2banSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "读取 Fail2ban 状态失败。");
        return;
      }
      syncFromSnapshot(data.snapshot);
    } catch {
      setError("网络请求失败，无法连接 Fail2ban 服务。");
    } finally {
      setLoading(false);
    }
  }, [host, syncFromSnapshot]);

  useEffect(() => {
    if (host) {
      setTab("bans");
      setSuccess(null);
      setError(null);
      void loadSnapshot();
    }
  }, [host, loadSnapshot]);

  const allBannedRows = useMemo(() => {
    if (!snapshot) return [];
    const rows = snapshot.jails.flatMap((j) => j.bannedIps);
    const q = banKeyword.trim().toLowerCase();
    return rows.filter((r) => {
      if (jailFilter !== "all" && r.jail !== jailFilter) return false;
      if (q && !r.ip.toLowerCase().includes(q) && !r.jail.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [snapshot, jailFilter, banKeyword]);

  const filteredEvents = useMemo(() => {
    if (!snapshot) return [];
    const q = logKeyword.trim().toLowerCase();
    return snapshot.events.filter((ev) => {
      if (logActionFilter !== "all" && ev.action !== logActionFilter) return false;
      if (
        q &&
        !ev.ip.toLowerCase().includes(q) &&
        !ev.jail.toLowerCase().includes(q) &&
        !ev.action.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [snapshot, logActionFilter, logKeyword]);

  async function runAction(
    payload:
      | { action: "ban"; jail: string; ip: string }
      | { action: "unban"; jail?: string; ip: string }
      | { action: "reload" },
    successMsg: string,
  ) {
    if (!host || busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/fail2ban`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: Fail2banSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "执行操作失败。");
        return;
      }
      syncFromSnapshot(data.snapshot);
      setSuccess(successMsg);
    } catch {
      setError("网络请求异常，操作未完成。");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveConfig() {
    if (!host || busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/fail2ban`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ignoreIps: editableIgnoreIps,
          jails: editableJails,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: Fail2banSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "保存配置失败。");
        return;
      }
      syncFromSnapshot(data.snapshot);
      setSuccess("Fail2ban 配置已通过语法校验并重载生效。");
    } catch {
      setError("提交配置请求失败。");
    } finally {
      setBusy(false);
    }
  }

  function handleAddWhitelistIp() {
    const val = newWhitelistIp.trim();
    if (!val) return;
    if (!editableIgnoreIps.includes(val)) {
      setEditableIgnoreIps((prev) => [...prev, val]);
    }
    setNewWhitelistIp("");
  }

  function handleUpdateJail(name: string, patch: Partial<Fail2banManagedJailConfig>) {
    setEditableJails((prev) => prev.map((j) => (j.name === name ? { ...j, ...patch } : j)));
  }

  const jailSelectOptions = (snapshot?.jails ?? []).map((j) => ({
    value: j.name,
    label: `${j.name} (已封 ${j.currentlyBanned})`,
  }));

  return (
    <DraggableGlassDialog
      open={Boolean(host)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={host ? `Fail2ban 入侵防护控制台 · ${host.name}` : "Fail2ban 入侵防护控制台"}
      subtitle={
        host
          ? `${host.username}@${host.host}:${host.port}${snapshot?.version ? ` · ${snapshot.version}` : ""}`
          : undefined
      }
      headerActions={
        host ? (
          <div className="flex items-center gap-2">
            <GlassButton
              size="sm"
              disabled={busy || loading || !snapshot?.running}
              onClick={() => void runAction({ action: "reload" }, "Fail2ban 防护规则已重新加载。")}
            >
              重载规则
            </GlassButton>
            <GlassButton size="sm" disabled={loading || busy} onClick={() => void loadSnapshot()}>
              {loading ? "采集中…" : "刷新"}
            </GlassButton>
          </div>
        ) : undefined
      }
      widthClassName="w-[min(96vw,74rem)]"
      maxHeightClassName="max-h-[90vh]"
    >
      <div className="flex flex-col gap-4">
        {/* 顶部 4 项概览指标 */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <GlassCard className="p-3.5 text-xs">
            <div className="text-[11px] opacity-60">服务状态</div>
            <div className="mt-1.5 flex items-center gap-2">
              <GlassBadge
                className={
                  snapshot?.running
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                }
              >
                {snapshot ? (snapshot.running ? "运行中" : "未运行") : "检测中"}
              </GlassBadge>
            </div>
          </GlassCard>

          <GlassCard className="p-3.5 text-xs">
            <div className="text-[11px] opacity-60">活跃防护 Jail</div>
            <div className="mt-1 font-mono text-base font-semibold">
              {snapshot ? `${snapshot.jails.length} 个` : "—"}
            </div>
          </GlassCard>

          <GlassCard className="p-3.5 text-xs">
            <div className="text-[11px] opacity-60">当前封禁 IP 数</div>
            <div className="mt-1 font-mono text-base font-semibold text-rose-600 dark:text-rose-400">
              {snapshot ? snapshot.totalCurrentlyBanned : "—"}
            </div>
          </GlassCard>

          <GlassCard className="p-3.5 text-xs">
            <div className="text-[11px] opacity-60">累计拦截封禁次数</div>
            <div className="mt-1 font-mono text-base font-semibold text-sky-700 dark:text-sky-300">
              {snapshot ? snapshot.totalBannedAllTime : "—"}
            </div>
          </GlassCard>
        </div>

        {/* 导航 Tab */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <GlassTabs
            aria-label="Fail2ban 功能切换"
            size="sm"
            value={tab}
            onValueChange={(v) => setTab(v as Fail2banTab)}
            options={[
              { value: "bans", label: `封禁列表 (${snapshot?.totalCurrentlyBanned ?? 0})` },
              { value: "jails", label: `Jail 规则 (${editableJails.length})` },
              { value: "whitelist", label: `白名单 (${editableIgnoreIps.length})` },
              { value: "logs", label: `拦截日志 (${snapshot?.events.length ?? 0})` },
            ]}
          />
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

        {/* Tab 1: 封禁 IP 管理 */}
        {tab === "bans" ? (
          <div className="flex flex-col gap-3.5">
            {/* 手动封禁快捷栏 */}
            <GlassCard className="flex flex-wrap items-end justify-between gap-3 p-3.5">
              <div className="flex flex-wrap items-end gap-2.5">
                {jailSelectOptions.length > 0 ? (
                  <GlassSelect
                    label="目标 Jail"
                    className="w-44 gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
                    value={manualJail}
                    options={jailSelectOptions}
                    onValueChange={(v) => {
                      if (v) setManualJail(v);
                    }}
                  />
                ) : null}
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium opacity-70">手动封禁 IP</span>
                  <GlassInput
                    size="sm"
                    className="w-52"
                    placeholder="例如 203.0.113.45"
                    value={manualIp}
                    onValueChange={setManualIp}
                  />
                </label>
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-rose-600 text-white"
                  disabled={busy || !manualIp.trim() || !manualJail}
                  onClick={() => {
                    const ip = manualIp.trim();
                    void runAction(
                      { action: "ban", jail: manualJail, ip },
                      `已通过 Jail「${manualJail}」封禁 ${ip}。`,
                    ).then(() => setManualIp(""));
                  }}
                >
                  立即封禁
                </GlassButton>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <GlassInput
                  size="sm"
                  className="w-44"
                  placeholder="搜索已封禁 IP…"
                  value={banKeyword}
                  onValueChange={setBanKeyword}
                />
                {snapshot && snapshot.jails.length > 1 ? (
                  <GlassSelect
                    label="筛选 Jail"
                    className="w-36 gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
                    value={jailFilter}
                    options={[
                      { value: "all", label: "全部 Jail" },
                      ...snapshot.jails.map((j) => ({ value: j.name, label: j.name })),
                    ]}
                    onValueChange={(v) => {
                      if (v) setJailFilter(v);
                    }}
                  />
                ) : null}
                {snapshot && snapshot.totalCurrentlyBanned > 0 ? (
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    className="text-amber-700 dark:text-amber-300"
                    onClick={async () => {
                      if (
                        !(await confirmAction("确定要一键解封所有 Jail 下的全部 IP 吗？", {
                          title: "全部解封",
                          confirmLabel: "确认解封",
                        }))
                      )
                        return;
                      void runAction({ action: "unban", ip: "__ALL__" }, "已解封全部被封禁 IP。");
                    }}
                  >
                    全部解封
                  </GlassButton>
                ) : null}
              </div>
            </GlassCard>

            <div className="max-h-[42vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
                  <tr>
                    <th className="px-3.5 py-2 font-medium">被封禁 IP</th>
                    <th className="px-3.5 py-2 font-medium">触发规则 (Jail)</th>
                    <th className="px-3.5 py-2 font-medium">封禁时间</th>
                    <th className="px-3.5 py-2 font-medium">预计解封 / 剩余</th>
                    <th className="px-3.5 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/6 dark:divide-white/6">
                  {allBannedRows.map((row) => (
                    <tr
                      key={`${row.jail}-${row.ip}`}
                      className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                    >
                      <td className="px-3.5 py-2 font-mono font-semibold text-rose-600 dark:text-rose-400">
                        {row.ip}
                      </td>
                      <td className="px-3.5 py-2">
                        <GlassBadge className="bg-sky-500/15 text-sky-700 dark:text-sky-300">
                          {row.jail}
                        </GlassBadge>
                      </td>
                      <td className="px-3.5 py-2 font-mono text-[11px] opacity-75">
                        {row.bannedAt ?? "—"}
                      </td>
                      <td className="px-3.5 py-2 font-mono text-[11px] opacity-80">
                        {row.expiresAt ? (
                          <span>
                            {row.expiresAt}
                            {row.remainingSeconds !== undefined
                              ? ` (${formatRemaining(row.remainingSeconds)})`
                              : ""}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3.5 py-2 text-right">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(
                              { action: "unban", jail: row.jail, ip: row.ip },
                              `已从「${row.jail}」解封 ${row.ip}。`,
                            )
                          }
                          className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-500/20 disabled:opacity-40 dark:text-emerald-300"
                        >
                          解封
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!loading && allBannedRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center opacity-60">
                        当前无被封禁的 IP 地址
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        ) : tab === "jails" ? (
          /* Tab 2: Jail 规则配置 */
          <div className="flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs opacity-70">
                配置将写入 <code className="font-mono">{snapshot?.managedConfigPath}</code>
                ，保存前自动执行 <code className="font-mono">fail2ban-client -t</code>{" "}
                校验并热重载。
              </p>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-sky-600 text-white"
                disabled={busy}
                onClick={() => void handleSaveConfig()}
              >
                {busy ? "校验并重载中…" : "保存规则并重载"}
              </GlassButton>
            </div>

            <div className="flex max-h-[46vh] flex-col gap-2.5 overflow-auto pr-1">
              {editableJails.map((jail) => {
                const live = snapshot?.jails.find((j) => j.name === jail.name);
                return (
                  <GlassCard key={jail.name} className="flex flex-col gap-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <label className="flex cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={jail.enabled}
                            onChange={(e) =>
                              handleUpdateJail(jail.name, { enabled: e.target.checked })
                            }
                            className="size-3.5 rounded accent-sky-600"
                          />
                          <span className="font-mono text-xs font-semibold">{jail.name}</span>
                        </label>
                        {live ? (
                          <GlassBadge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                            {`运行中 · 封禁 ${live.currentlyBanned} / 累计 ${live.totalBanned}`}
                          </GlassBadge>
                        ) : (
                          <span className="rounded-full bg-black/6 px-2 py-0.5 text-[10px] opacity-55 dark:bg-white/10">
                            未激活
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] opacity-65">最大失败次数 (maxretry)</span>
                        <GlassInput
                          size="sm"
                          value={String(jail.maxretry)}
                          onValueChange={(v) =>
                            handleUpdateJail(jail.name, {
                              maxretry: Number.parseInt(v, 10) || 1,
                            })
                          }
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] opacity-65">统计窗口 (findtime)</span>
                        <GlassInput
                          size="sm"
                          placeholder="10m"
                          value={jail.findtime}
                          onValueChange={(v) => handleUpdateJail(jail.name, { findtime: v })}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] opacity-65">封禁时长 (bantime, -1永久)</span>
                        <GlassInput
                          size="sm"
                          placeholder="1h"
                          value={jail.bantime}
                          onValueChange={(v) => handleUpdateJail(jail.name, { bantime: v })}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] opacity-65">防护端口 (port)</span>
                        <GlassInput
                          size="sm"
                          placeholder="ssh / http,https"
                          value={jail.port ?? ""}
                          onValueChange={(v) =>
                            handleUpdateJail(jail.name, { port: v || undefined })
                          }
                        />
                      </label>
                    </div>
                  </GlassCard>
                );
              })}
            </div>
          </div>
        ) : tab === "whitelist" ? (
          /* Tab 3: 白名单管理 */
          <GlassCard className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold">全局白名单（ignoreip）</h4>
                <p className="mt-0.5 text-[11px] opacity-65">
                  白名单内的 IP 或网段（CIDR）永远不会被 Fail2ban 封禁，建议保留本机回环及局域网段。
                </p>
              </div>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-sky-600 text-white"
                disabled={busy}
                onClick={() => void handleSaveConfig()}
              >
                {busy ? "保存中…" : "保存白名单并重载"}
              </GlassButton>
            </div>

            <div className="flex flex-wrap gap-2">
              {editableIgnoreIps.map((ip) => (
                <span
                  key={ip}
                  className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/25 bg-sky-500/10 px-3 py-1 font-mono text-xs text-sky-800 dark:text-sky-200"
                >
                  <span>{ip}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditableIgnoreIps((prev) => prev.filter((item) => item !== ip))
                    }
                    className="opacity-60 hover:text-rose-500 hover:opacity-100"
                    title="移除"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-black/8 pt-3 dark:border-white/10">
              <GlassInput
                size="sm"
                className="w-64"
                placeholder="输入 IP 或 CIDR，例如 192.168.10.0/24"
                value={newWhitelistIp}
                onValueChange={setNewWhitelistIp}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddWhitelistIp();
                  }
                }}
              />
              <GlassButton size="sm" onClick={handleAddWhitelistIp}>
                + 添加到白名单
              </GlassButton>
            </div>
          </GlassCard>
        ) : (
          /* Tab 4: 拦截事件日志 */
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(["all", "Ban", "Unban", "Found"] as const).map((act) => (
                  <button
                    key={act}
                    type="button"
                    onClick={() => setLogActionFilter(act)}
                    className={`rounded-full px-3 py-1 text-xs transition ${
                      logActionFilter === act
                        ? "bg-sky-600 text-white"
                        : "bg-black/[0.04] opacity-75 hover:opacity-100 dark:bg-white/[0.06]"
                    }`}
                  >
                    {act === "all" ? "全部事件" : act}
                  </button>
                ))}
              </div>
              <GlassInput
                size="sm"
                className="w-52"
                placeholder="搜索 IP 或 Jail…"
                value={logKeyword}
                onValueChange={setLogKeyword}
              />
            </div>

            <div className="max-h-[44vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
                  <tr>
                    <th className="px-3 py-2 font-medium">时间</th>
                    <th className="px-3 py-2 font-medium">动作</th>
                    <th className="px-3 py-2 font-medium">Jail</th>
                    <th className="px-3 py-2 font-medium">来源 IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/6 dark:divide-white/6">
                  {filteredEvents.map((ev) => (
                    <tr key={ev.id} className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]">
                      <td className="px-3 py-2 font-mono text-[11px] opacity-75">{ev.timestamp}</td>
                      <td className="px-3 py-2">
                        <GlassBadge
                          className={
                            ev.action === "Ban" || ev.action === "Restore Ban"
                              ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              : ev.action === "Unban"
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          }
                        >
                          {ev.action}
                        </GlassBadge>
                      </td>
                      <td className="px-3 py-2 font-mono">{ev.jail}</td>
                      <td className="px-3 py-2 font-mono font-medium">{ev.ip}</td>
                    </tr>
                  ))}
                  {filteredEvents.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center opacity-55">
                        暂无匹配的拦截日志记录
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </DraggableGlassDialog>
  );
}
