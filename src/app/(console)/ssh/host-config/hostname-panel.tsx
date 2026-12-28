"use client";

import { GlassButton, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useState } from "react";

import type { HostnameInfo } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

type HostnamePanelProps = {
  host: SshHostPublic;
  onEditConnection: () => void;
  onEditProxy: () => void;
};

export function HostnamePanel({ host, onEditConnection, onEditProxy }: HostnamePanelProps) {
  const [info, setInfo] = useState<HostnameInfo | null>(null);
  const [hostnameInput, setHostnameInput] = useState("");
  const [syncEtcHosts, setSyncEtcHosts] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/hostname`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        info?: HostnameInfo;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.info) {
        setError(data?.error ?? "读取主机名信息失败。");
        return;
      }
      setInfo(data.info);
      setHostnameInput(data.info.hostname);
    } catch {
      setError("网络异常，无法读取主机名信息。");
    } finally {
      setLoading(false);
    }
  }, [host.id]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  async function handleSave() {
    if (saving || !hostnameInput.trim()) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/hostname`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hostname: hostnameInput.trim(),
          syncEtcHosts,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        info?: HostnameInfo;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.info) {
        setError(data?.error ?? "修改主机名失败。");
        return;
      }
      setInfo(data.info);
      setHostnameInput(data.info.hostname);
      setSuccess(`主机名已成功更新为「${data.info.hostname}」。`);
    } catch {
      setError("提交修改主机名请求失败。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">主机名与系统概览</h3>
          <p className="text-xs opacity-65">
            查看操作系统、内核与硬件架构，在线修改远端主机名（支持同步更新 /etc/hosts）。
          </p>
        </div>
        <GlassButton size="sm" disabled={loading} onClick={() => void loadInfo()}>
          {loading ? "读取中…" : "刷新"}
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

      <GlassCard className="flex flex-col gap-4 p-4">
        <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">当前主机名</div>
            <div className="mt-1 truncate font-mono font-semibold">
              {loading ? "…" : info?.hostname || "—"}
            </div>
          </div>
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">操作系统</div>
            <div className="mt-1 truncate font-medium">
              {loading ? "…" : info?.operatingSystem || "—"}
            </div>
          </div>
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">内核与架构</div>
            <div className="mt-1 truncate font-mono font-medium">
              {loading
                ? "…"
                : `${info?.kernel || "—"} ${info?.architecture ? `(${info.architecture})` : ""}`}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-black/8 pt-4 dark:border-white/10">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-60 flex-1 flex-col gap-1">
              <span className="text-[11px] font-medium opacity-70">修改主机名 (Hostname)</span>
              <GlassInput
                placeholder="例如 debian-nas 或 router-hz"
                value={hostnameInput}
                onValueChange={setHostnameInput}
              />
            </label>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={
                saving ||
                loading ||
                !hostnameInput.trim() ||
                hostnameInput.trim() === info?.hostname
              }
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : "应用新主机名"}
            </GlassButton>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs opacity-80">
            <input
              type="checkbox"
              checked={syncEtcHosts}
              onChange={(e) => setSyncEtcHosts(e.target.checked)}
              className="size-3.5 rounded accent-sky-600"
            />
            <span>
              同步更新 /etc/hosts 中的 127.0.1.1 映射记录（推荐，避免 sudo 解析主机名超时）
            </span>
          </label>
        </div>
      </GlassCard>

      <GlassCard className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <div className="text-xs font-semibold">控制台连接与外网代理</div>
          <p className="mt-0.5 font-mono text-[11px] opacity-65">
            {host.username}@{host.host}:{host.port}
            {host.proxy?.enabled && host.proxy.url ? ` · 代理: ${host.proxy.url}` : " · 未启用代理"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <GlassButton size="sm" onClick={onEditProxy}>
            主机代理设置
          </GlassButton>
          <GlassButton size="sm" onClick={onEditConnection}>
            编辑连接凭证
          </GlassButton>
        </div>
      </GlassCard>
    </div>
  );
}
