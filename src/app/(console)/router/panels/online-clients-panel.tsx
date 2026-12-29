"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { OnlineClient } from "@/lib/router/types";

import { confirmAction } from "../../components/console-feedback";
import { formatBps, formatUptimeCn } from "./shared";

type OnlineClientsPanelProps = {
  routerId: string;
};

function clientLabel(client: OnlineClient): string {
  return client.name || client.username || client.hostname || "未命名终端";
}

export function OnlineClientsPanel({ routerId }: OnlineClientsPanelProps) {
  const [clients, setClients] = useState<OnlineClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [kickingId, setKickingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadClients = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ ok: boolean; clients?: OnlineClient[] }>(
        `/api/routers/${routerId}/clients`,
        { fallbackError: "读取在线终端失败" },
      );
      setClients(Array.isArray(data.clients) ? data.clients : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "网络请求失败，无法读取在线终端列表。");
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void loadClients();
  }, [loadClients]);

  async function handleKick(client: OnlineClient) {
    if (busy || !client.sessionId) return;
    if (
      !(await confirmAction(
        `确定要将终端「${clientLabel(client)}」（${client.ip ?? "—"} / ${client.mac ?? "—"}）踢下线吗？该设备需要重新认证才能上网。`,
        { title: "踢下线", confirmLabel: "确认踢下线" },
      ))
    )
      return;

    setBusy(true);
    setKickingId(client.sessionId);
    setError(null);
    setSuccess(null);
    try {
      await apiFetch(
        `/api/routers/${routerId}/clients/${encodeURIComponent(client.sessionId)}/kick`,
        { method: "POST", fallbackError: "踢下线请求失败" },
      );
      setSuccess(`终端「${clientLabel(client)}」已被踢下线。`);
      await loadClients();
    } catch (e) {
      setError(e instanceof Error ? e.message : "踢下线请求失败。");
    } finally {
      setBusy(false);
      setKickingId(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <span className="text-sm font-semibold">在线终端</span>
          <p className="text-[11px] opacity-60">
            当前通过认证在线的终端（共 {clients.length} 台），可逐个踢下线
          </p>
        </div>
        <GlassButton size="sm" disabled={loading || busy} onClick={() => void loadClients()}>
          {loading ? "读取中…" : "刷新列表"}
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

      <div className="max-h-[52vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
            <tr>
              <th className="px-3 py-2 font-medium">名称 / 用户</th>
              <th className="px-3 py-2 font-medium">IP 地址</th>
              <th className="px-3 py-2 font-medium">MAC 地址</th>
              <th className="px-3 py-2 font-medium">主机名</th>
              <th className="px-3 py-2 font-medium">接口</th>
              <th className="px-3 py-2 font-medium">↓ 速率</th>
              <th className="px-3 py-2 font-medium">↑ 速率</th>
              <th className="px-3 py-2 font-medium">在线时长</th>
              <th className="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/6 dark:divide-white/6">
            {clients.map((client, idx) => (
              <tr
                key={client.sessionId ?? `${client.mac ?? "x"}-${client.ip ?? "x"}-${idx}`}
                className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
              >
                <td className="px-3 py-2 font-medium">{clientLabel(client)}</td>
                <td className="px-3 py-2 font-mono">{client.ip ?? "—"}</td>
                <td className="px-3 py-2 font-mono">{client.mac ?? "—"}</td>
                <td className="px-3 py-2 font-mono opacity-75">{client.hostname ?? "—"}</td>
                <td className="px-3 py-2 font-mono opacity-75">{client.interface ?? "—"}</td>
                <td className="px-3 py-2 font-mono">{formatBps(client.downloadSpeed)}</td>
                <td className="px-3 py-2 font-mono">{formatBps(client.uploadSpeed)}</td>
                <td className="px-3 py-2 font-mono opacity-75">
                  {formatUptimeCn(client.onlineTimeSeconds)}
                </td>
                <td className="px-3 py-2 text-right">
                  {client.sessionId ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleKick(client)}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-300"
                    >
                      {kickingId === client.sessionId ? "踢下线中…" : "踢下线"}
                    </button>
                  ) : (
                    <span className="text-[10px] opacity-40">无会话 ID</span>
                  )}
                </td>
              </tr>
            ))}
            {!loading && clients.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center opacity-55">
                  当前没有在线终端
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
