"use client";

import { GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { useCallback, useEffect, useState } from "react";

import type { SshHostPublic, SshHostRuntimeStatus } from "@/lib/ssh/types";

import { useTerminalDesktop } from "../terminal-desktop-context";
import { HostCard } from "./host-card";
import { HostFormModal } from "./host-form-modal";
import { HostProxyModal } from "./host-proxy-modal";
import { HostSessionLogsModal } from "./host-session-logs-modal";
import { SshLogAuditPanel } from "./ssh-log-audit-panel";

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

export function SshManager() {
  const [hosts, setHosts] = useState<SshHostPublic[]>([]);
  const [statuses, setStatuses] = useState<Record<string, SshHostRuntimeStatus>>({});
  const [loading, setLoading] = useState(true);
  /** 正在执行刷新任务的主机 ID 集合；总刷新按钮与单台刷新按钮共享此状态源 */
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(() => new Set());
  const [syncingList, setSyncingList] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [modalOpen, setModalOpen] = useState(false);
  const [editingHost, setEditingHost] = useState<SshHostPublic | null>(null);
  const [proxyHost, setProxyHost] = useState<SshHostPublic | null>(null);
  const [sessionLogsHost, setSessionLogsHost] = useState<SshHostPublic | null>(null);
  const [viewTab, setViewTab] = useState<"hosts" | "logs">("hosts");
  const [auditHostId, setAuditHostId] = useState<string>("");

  const {
    openingHostId,
    lastError,
    clearError,
    openHostTerminal,
    openHostAiTerminal,
    openHostFileManager,
    removeHostSessionsLocally,
    refreshSessions,
    registerHosts,
  } = useTerminalDesktop();

  const fetchStatusesSnapshot = useCallback(async () => {
    try {
      const res = await fetch("/api/ssh/status");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        statuses?: Record<string, SshHostRuntimeStatus>;
      } | null;
      if (data?.ok && data.statuses) {
        setStatuses(data.statuses);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchHosts = useCallback(async () => {
    setLoading(true);
    try {
      const [hostsRes, statusRes] = await Promise.all([
        fetch("/api/ssh/hosts"),
        fetch("/api/ssh/status"),
      ]);
      const hostsData = (await hostsRes.json().catch(() => null)) as {
        ok?: boolean;
        hosts?: SshHostPublic[];
      } | null;
      const statusData = (await statusRes.json().catch(() => null)) as {
        ok?: boolean;
        statuses?: Record<string, SshHostRuntimeStatus>;
      } | null;

      if (hostsData?.ok && Array.isArray(hostsData.hosts)) {
        setHosts(hostsData.hosts);
      }
      if (statusData?.ok && statusData.statuses) {
        setStatuses(statusData.statuses);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchHosts();
  }, [fetchHosts]);

  useEffect(() => {
    if (!loading) {
      registerHosts(hosts);
    }
  }, [hosts, loading, registerHosts]);

  // 每 10 秒自动同步一次后台保活采集器的最新状态，同时刷新相对时间展示
  useEffect(() => {
    const statusTimer = setInterval(() => {
      void fetchStatusesSnapshot();
    }, 10_000);
    const clockTimer = setInterval(() => {
      setNowMs(Date.now());
    }, 5_000);
    return () => {
      clearInterval(statusTimer);
      clearInterval(clockTimer);
    };
  }, [fetchStatusesSnapshot]);

  const refreshSingleHost = useCallback(async (hostId: string) => {
    setRefreshingIds((prev) => {
      const next = new Set(prev);
      next.add(hostId);
      return next;
    });

    try {
      const res = await fetch(`/api/ssh/hosts/${hostId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceReconnect: false }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: SshHostRuntimeStatus;
      } | null;

      if (data?.ok && data.status) {
        setStatuses((prev) => ({
          ...prev,
          [hostId]: data.status!,
        }));
        setNowMs(Date.now());
      }
    } finally {
      setRefreshingIds((prev) => {
        const next = new Set(prev);
        next.delete(hostId);
        return next;
      });
    }
  }, []);

  /**
   * 全部刷新：一口气将所有主机都置为加载态，并发逐台请求；
   * 每一台完成后立即解除自身的加载态，全部结束后总刷新按钮才退出加载态。
   */
  async function handleRefreshAll() {
    if (syncingList || refreshingIds.size > 0) return;

    if (hosts.length === 0) {
      setSyncingList(true);
      try {
        await Promise.all([fetchHosts(), refreshSessions()]);
      } finally {
        setSyncingList(false);
      }
      return;
    }

    const targetIds = hosts.map((h) => h.id);
    setSyncingList(true);
    setRefreshingIds(new Set(targetIds));

    try {
      await Promise.all([refreshSessions(), ...targetIds.map((id) => refreshSingleHost(id))]);
    } finally {
      setSyncingList(false);
    }
  }

  function handleHostSaved(saved: SshHostPublic) {
    setHosts((prev) => {
      const exists = prev.some((item) => item.id === saved.id);
      return exists ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev];
    });
    setModalOpen(false);
    setEditingHost(null);
    // 保存后立刻对这台主机执行一次独立刷新（按钮同步进入加载态）
    void refreshSingleHost(saved.id);
  }

  function handleHostDeleted(hostId: string) {
    setHosts((prev) => prev.filter((item) => item.id !== hostId));
    setStatuses((prev) => {
      const next = { ...prev };
      delete next[hostId];
      return next;
    });
    setRefreshingIds((prev) => {
      const next = new Set(prev);
      next.delete(hostId);
      return next;
    });
    removeHostSessionsLocally(hostId);
  }

  async function handleOpenTerminal(host: SshHostPublic) {
    const ok = await openHostTerminal(host);
    if (ok && !host.trustedFingerprint && host.fingerprintPolicy === "tofu") {
      void fetchHosts();
    }
  }

  async function handleOpenAiTerminal(host: SshHostPublic) {
    const ok = await openHostAiTerminal(host);
    if (ok && !host.trustedFingerprint && host.fingerprintPolicy === "tofu") {
      void fetchHosts();
    }
  }

  const isGlobalRefreshing = syncingList || refreshingIds.size > 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">SSH 主机管理</h1>
          <p className="text-xs opacity-65">
            后台自动保活每台主机的 SSH 状态连接、审计登录与拦截日志，并随时打开多路悬浮终端。
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <GlassTabs
            aria-label="SSH 管理视图切换"
            size="sm"
            value={viewTab}
            onValueChange={(v) => setViewTab(v as "hosts" | "logs")}
            options={[
              { value: "hosts", label: "主机列表" },
              { value: "logs", label: "SSH 日志审计" },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2.5">
            {viewTab === "hosts" ? (
              <GlassButton
                size="sm"
                disabled={isGlobalRefreshing}
                onClick={() => void handleRefreshAll()}
              >
                <SpinnerIcon spinning={isGlobalRefreshing} />
                {isGlobalRefreshing ? "刷新中…" : "刷新全部"}
              </GlassButton>
            ) : null}
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              onClick={() => {
                setEditingHost(null);
                setModalOpen(true);
              }}
            >
              + 添加主机
            </GlassButton>
          </div>
        </div>
      </div>

      {lastError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-200"
        >
          <span>{lastError}</span>
          <button type="button" onClick={clearError} className="opacity-70 hover:opacity-100">
            关闭
          </button>
        </div>
      ) : null}

      {viewTab === "logs" ? (
        <SshLogAuditPanel
          hosts={hosts}
          selectedHostId={auditHostId || hosts[0]?.id || ""}
          onSelectHostId={setAuditHostId}
        />
      ) : loading ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="h-44 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
          <div className="h-44 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
        </div>
      ) : hosts.length === 0 ? (
        <GlassCard className="flex flex-col items-center justify-center gap-3 p-10 text-center">
          <span className="font-mono text-xs tracking-widest uppercase opacity-50">
            No SSH Hosts
          </span>
          <h3 className="text-base font-medium">尚未添加任何 SSH 主机</h3>
          <p className="max-w-md text-xs leading-relaxed opacity-70">
            添加你的路由器、软路由、NAS 或服务器节点，可在弹窗内直接测试连接并保存可信指纹。
          </p>
          <div className="pt-2">
            <GlassButton
              material="tinted"
              className="bg-sky-600 text-white"
              onClick={() => {
                setEditingHost(null);
                setModalOpen(true);
              }}
            >
              添加第一台主机
            </GlassButton>
          </div>
        </GlassCard>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {hosts.map((host) => (
            <HostCard
              key={host.id}
              host={host}
              runtimeStatus={statuses[host.id]}
              nowMs={nowMs}
              refreshing={refreshingIds.has(host.id)}
              openingTerminal={openingHostId === host.id}
              onRefresh={(id) => void refreshSingleHost(id)}
              onViewLogs={(id) => {
                setAuditHostId(id);
                setViewTab("logs");
              }}
              onViewSessionLogs={(target) => {
                setSessionLogsHost(target);
              }}
              onEditProxy={(target) => {
                setProxyHost(target);
              }}
              onEdit={(target) => {
                setEditingHost(target);
                setModalOpen(true);
              }}
              onDeleted={handleHostDeleted}
              onOpenTerminal={(target) => void handleOpenTerminal(target)}
              onOpenAiTerminal={(target) => void handleOpenAiTerminal(target)}
              onOpenFiles={(target) => openHostFileManager(target)}
            />
          ))}
        </div>
      )}

      <HostFormModal
        open={modalOpen}
        initialHost={editingHost}
        onClose={() => {
          setModalOpen(false);
        }}
        onSaved={handleHostSaved}
      />

      <HostProxyModal
        host={proxyHost}
        onClose={() => setProxyHost(null)}
        onSaved={(updated) => {
          setHosts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        }}
      />

      <HostSessionLogsModal host={sessionLogsHost} onClose={() => setSessionLogsHost(null)} />
    </div>
  );
}
