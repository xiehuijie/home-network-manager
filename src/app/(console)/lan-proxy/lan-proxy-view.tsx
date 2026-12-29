"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  LAN_SERVICE_CATEGORY_LABELS,
  type LanProxyAccessContext,
  type LanServiceUpstreamHostPolicy,
  type LanServiceView,
} from "@/lib/lan-proxy/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../components/console-feedback";
import { useTerminalDesktop } from "../terminal-desktop-context";
import { LanServiceModal, type LanProxyPayload } from "./lan-service-modal";

type ActiveTab = "all" | "auto" | "manual";

const POLICY_LABELS: Record<LanServiceUpstreamHostPolicy, string> = {
  endpoint: "首个有效端点",
  loopback: "主机回环",
  custom: "自定义地址",
};

/** 默认遮蔽查询参数的值，避免面板地址与凭据在列表里一览无余 */
function maskEntryUrl(url: string, revealed: boolean): string {
  if (revealed) return url;
  const idx = url.indexOf("?");
  if (idx < 0) return url;
  const masked = url
    .slice(idx + 1)
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      return eq > 0 ? `${pair.slice(0, eq)}=***` : `${pair}=***`;
    })
    .join("&");
  return `${url.slice(0, idx + 1)}${masked}`;
}

export function LanProxyView() {
  const { openServicePreview } = useTerminalDesktop();
  const [services, setServices] = useState<LanServiceView[]>([]);
  const [hosts, setHosts] = useState<SshHostPublic[]>([]);
  const [access, setAccess] = useState<LanProxyAccessContext | null>(null);
  const [tab, setTab] = useState<ActiveTab>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<LanServiceView | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());

  const applyPayload = useCallback((payload: LanProxyPayload | null) => {
    if (!payload) return;
    if (Array.isArray(payload.services)) setServices(payload.services);
    if (payload.access) setAccess(payload.access);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [proxyRes, hostsRes] = await Promise.all([
        fetch("/api/lan-proxy"),
        fetch("/api/ssh/hosts"),
      ]);
      const proxyData = (await proxyRes.json().catch(() => null)) as LanProxyPayload | null;
      const hostsData = (await hostsRes.json().catch(() => null)) as {
        ok?: boolean;
        hosts?: SshHostPublic[];
      } | null;
      if (!proxyRes.ok || !proxyData?.ok) {
        setError(proxyData?.error ?? "加载内网服务注册表失败。");
        return;
      }
      applyPayload(proxyData);
      if (Array.isArray(hostsData?.hosts)) setHosts(hostsData.hosts);
    } catch {
      setError("加载内网服务注册表失败。");
    } finally {
      setLoading(false);
    }
  }, [applyPayload]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const visible = useMemo(
    () =>
      services.filter((item) =>
        tab === "all" ? true : tab === "auto" ? item.source === "auto" : item.source === "manual",
      ),
    [services, tab],
  );

  const counts = useMemo(
    () => ({
      total: services.length,
      enabled: services.filter((item) => item.proxyEnabled).length,
      auto: services.filter((item) => item.source === "auto").length,
      manual: services.filter((item) => item.source === "manual").length,
    }),
    [services],
  );

  const handleToggle = async (item: LanServiceView, enabled: boolean) => {
    try {
      const res = await fetch("/api/lan-proxy/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, enabled }),
      });
      const data = (await res.json().catch(() => null)) as LanProxyPayload | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "更新启用状态失败。");
        return;
      }
      applyPayload(data);
      setNotice(`内网服务「${item.name}」已${enabled ? "启用" : "停用"}反向代理。`);
    } catch {
      setError("更新启用状态失败。");
    }
  };

  const handleDelete = async (item: LanServiceView) => {
    const reRegisterHint =
      item.source === "auto"
        ? "\n下次软件状态刷新时可能会重新注册，如需长期屏蔽请改用「停用」。"
        : "";
    if (!(await confirmAction(`确定删除内网服务「${item.name}」吗？${reRegisterHint}`))) return;
    try {
      const res = await fetch(`/api/lan-proxy/services?id=${encodeURIComponent(item.id)}`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => null)) as LanProxyPayload | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "删除内网服务失败。");
        return;
      }
      applyPayload(data);
      setNotice(`已删除内网服务「${item.name}」。`);
    } catch {
      setError("删除内网服务失败。");
    }
  };

  const handleOpen = (item: LanServiceView) => {
    openServicePreview({
      title: item.name,
      lanServiceId: item.id,
    });
  };

  const toggleRevealed = (id: string) => {
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">内网反向代理</h1>
          <p className="mt-1 text-xs opacity-70">
            登记需要经由控制台打开的内网 Web 服务，域名访问时通过泛域名安全隧道转发， IP
            访问时直接按注册的内网地址打开。
          </p>
        </div>
        <GlassButton
          size="sm"
          material="tinted"
          className="bg-sky-600 text-white"
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
        >
          添加内网服务
        </GlassButton>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-300"
        >
          <div className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <button
              type="button"
              className="cursor-pointer opacity-70 hover:opacity-100"
              onClick={() => setError(null)}
            >
              关闭
            </button>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          <div className="flex items-center justify-between gap-3">
            <span>{notice}</span>
            <button
              type="button"
              className="cursor-pointer opacity-70 hover:opacity-100"
              onClick={() => setNotice(null)}
            >
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <GlassCard className="p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <span className="font-medium">
            {access?.deliveryMode === "subdomain"
              ? `当前以域名访问 · 内网服务经 *.${access.domain} 泛域名隧道代理`
              : "当前以 IP 访问 · 内网服务直接以其注册的内网地址打开"}
          </span>
          <GlassBadge className="bg-black/6 text-neutral-700 dark:bg-white/10 dark:text-neutral-200">
            {`共 ${counts.total} 条`}
          </GlassBadge>
          <GlassBadge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
            {`已启用 ${counts.enabled}`}
          </GlassBadge>
          <GlassBadge className="bg-sky-500/15 text-sky-700 dark:text-sky-300">
            {`自动注册 ${counts.auto}`}
          </GlassBadge>
          <GlassBadge className="bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
            {`手动添加 ${counts.manual}`}
          </GlassBadge>
        </div>
        <p className="mt-2 text-[11px] opacity-60">
          这里的转发由控制台自身完成，不会改动任何远端设备；若要为家庭内所有设备提供长期独立域名访问，
          请在「服务管理」中下发 Nginx 网关配置。
        </p>
      </GlassCard>

      {loading ? (
        <div className="h-64 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
      ) : (
        <GlassCard className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <GlassTabs
              aria-label="内网服务来源"
              size="sm"
              value={tab}
              onValueChange={(v) => setTab((v as ActiveTab) ?? "all")}
              options={[
                { value: "all", label: `全部 (${counts.total})` },
                { value: "auto", label: `自动注册 (${counts.auto})` },
                { value: "manual", label: `手动添加 (${counts.manual})` },
              ]}
            />
            <GlassButton size="sm" onClick={() => void loadAll()}>
              刷新
            </GlassButton>
          </div>

          {visible.length === 0 ? (
            <div className="py-10 text-center text-xs opacity-60">
              暂无内网服务。可手动添加路由器管理后台等内网服务，或在软件管理中刷新主机状态自动注册
              Web 面板。
            </div>
          ) : (
            <div className="mt-3 divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
              {visible.map((item) => {
                const shownUrl = item.directUrl
                  ? maskEntryUrl(item.directUrl, revealed.has(item.id))
                  : (item.resolveError ?? "—");
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{item.name}</span>
                        <GlassBadge
                          className={
                            item.source === "auto"
                              ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                              : "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                          }
                        >
                          {item.source === "auto" ? "自动" : "手动"}
                        </GlassBadge>
                        {item.customized ? (
                          <GlassBadge className="bg-amber-500/15 text-amber-700 dark:text-amber-300">
                            已定制
                          </GlassBadge>
                        ) : null}
                        {item.category ? (
                          <GlassBadge className="bg-black/6 text-[10px] text-neutral-700 dark:bg-white/10 dark:text-neutral-200">
                            {LAN_SERVICE_CATEGORY_LABELS[item.category]}
                          </GlassBadge>
                        ) : null}
                        {!item.proxyEnabled ? (
                          <GlassBadge className="bg-rose-500/15 text-rose-700 dark:text-rose-300">
                            已停用
                          </GlassBadge>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] opacity-70">
                        <span>
                          {item.accessMode === "ssh"
                            ? `SSH 隧道 · ${item.hostName ?? "主机已删除"}`
                            : "内网直连"}
                        </span>
                        <span>{POLICY_LABELS[item.upstreamHostPolicy]}</span>
                        {item.endpointLabel ? <span>端点 {item.endpointLabel}</span> : null}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5">
                        <span
                          className={`min-w-0 truncate font-mono text-[11px] ${
                            item.resolveError ? "text-rose-600 dark:text-rose-400" : ""
                          }`}
                          title={item.directUrl ?? item.resolveError ?? ""}
                        >
                          {shownUrl}
                        </span>
                        {item.query ? (
                          <button
                            type="button"
                            className="shrink-0 cursor-pointer text-[10.5px] text-sky-600 hover:underline dark:text-sky-400"
                            onClick={() => toggleRevealed(item.id)}
                          >
                            {revealed.has(item.id) ? "隐藏参数" : "显示参数"}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <GlassCheckbox
                        size="sm"
                        checked={item.proxyEnabled}
                        onChange={(checked) => void handleToggle(item, checked)}
                        label="代理"
                      />
                      <GlassButton
                        size="sm"
                        material="tinted"
                        className="bg-sky-600 text-white"
                        disabled={!item.proxyEnabled || !item.resolvedHost}
                        onClick={() => handleOpen(item)}
                      >
                        打开
                      </GlassButton>
                      <GlassButton
                        size="sm"
                        onClick={() => {
                          setEditing(item);
                          setModalOpen(true);
                        }}
                      >
                        编辑
                      </GlassButton>
                      <button
                        type="button"
                        className="cursor-pointer text-xs text-rose-600 hover:underline dark:text-rose-400"
                        onClick={() => void handleDelete(item)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </GlassCard>
      )}

      <LanServiceModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        editing={editing}
        hosts={hosts}
        onSaved={(payload, message) => {
          applyPayload(payload);
          setNotice(message);
          setError(null);
        }}
        onError={(message) => setError(message)}
      />
    </div>
  );
}
