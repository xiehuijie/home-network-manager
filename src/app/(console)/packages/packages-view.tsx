"use client";

import { GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from "@home-network/liquid-glass/glass-dropdown-menu";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type {
  HostSoftwareState,
  SoftwareActionKind,
  SoftwareExtraAction,
  SoftwareStatusSnapshot,
  SystemActionCategory,
  SystemActionMeta,
  SystemAdapterId,
  SystemAdapterMeta,
  SystemUpgradablePackage,
} from "@/lib/software/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../components/console-feedback";
import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { useTerminalDesktop } from "../terminal-desktop-context";
import { Fail2banManagerModal } from "./fail2ban-manager-modal";

/**
 * 解析该软件通过后端统一注册机制声明的专属额外操作列表，
 * 同时向后兼容尚未重新刷新的旧缓存（仅含 webPreview 字段）。
 */
function resolveSoftwareExtraActions(item: SoftwareStatusSnapshot): SoftwareExtraAction[] {
  const base: SoftwareExtraAction[] =
    item.extraActions && item.extraActions.length > 0
      ? [...item.extraActions]
      : item.installed && item.webPreview
        ? [
            {
              id: "web-panel",
              label: item.webPreview.label || "Web 面板",
              kind: "web-preview",
              tone: "primary",
              preview: item.webPreview,
            },
          ]
        : [];

  if (
    item.id === "fail2ban" &&
    item.installed &&
    !base.some((a) => a.kind === "native-panel" && a.panelId === "fail2ban")
  ) {
    base.unshift({
      id: "fail2ban-panel",
      label: "打开 Fail2ban 管理面板",
      kind: "native-panel",
      panelId: "fail2ban",
      tone: "primary",
    });
  }

  return base;
}

function RefreshIcon({ spinning }: { spinning?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-3.5 ${spinning ? "animate-spin" : ""}`}
    >
      <path d="M16.5 10a6.5 6.5 0 1 1-1.65-4.33" />
      <path d="M16.5 3.75v3.5h-3.5" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="size-4">
      <circle cx="4.5" cy="10" r="1.4" />
      <circle cx="10" cy="10" r="1.4" />
      <circle cx="15.5" cy="10" r="1.4" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 opacity-70"
    >
      <path d="m5.5 7.75 4.5 4.5 4.5-4.5" />
    </svg>
  );
}

function formatRelativeTime(iso: string | undefined, nowMs: number): string {
  if (!iso) return "尚未刷新";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "尚未刷新";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 15) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

function formatInstallMethodLabel(method: SoftwareStatusSnapshot["installMethod"]): string {
  if (method === "apt") return "APT";
  if (method === "binary") return "Binary";
  return "Script";
}

function renderServiceBadge(item: SoftwareStatusSnapshot) {
  if (!item.inspected) {
    return <span className="text-xs opacity-45">未获取</span>;
  }

  if (item.installBroken) {
    return (
      <span
        title={item.installStateDetail}
        className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/12 px-2.5 py-0.5 text-xs font-medium text-rose-700 dark:text-rose-300"
      >
        <span className="size-1.5 rounded-full bg-rose-500" />
        安装未完成
      </span>
    );
  }

  if (!item.installed) {
    return <span className="text-xs opacity-45">—</span>;
  }

  const { active, enabled, unit } = item.service;
  if (active === "none" && !unit) {
    return <span className="text-xs opacity-45">无常驻服务</span>;
  }

  const activeDot =
    active === "active" ? "bg-emerald-500" : active === "failed" ? "bg-rose-500" : "bg-slate-400";
  const activeText =
    active === "active"
      ? "运行中"
      : active === "failed"
        ? "异常"
        : active === "inactive"
          ? "已停止"
          : "未运行";

  const enabledLabel =
    enabled === "enabled"
      ? "开机自启"
      : enabled === "disabled"
        ? "未自启"
        : enabled === "static"
          ? "静态单元"
          : null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span
        title={unit}
        className="inline-flex items-center gap-1.5 rounded-full bg-slate-900/5 px-2.5 py-0.5 text-xs font-medium dark:bg-white/10"
      >
        <span className={`size-1.5 rounded-full ${activeDot}`} />
        {activeText}
      </span>
      {enabledLabel ? (
        <span className="rounded-full bg-slate-900/5 px-2 py-0.5 text-[11px] opacity-70 dark:bg-white/10">
          {enabledLabel}
        </span>
      ) : null}
    </div>
  );
}

const SYSTEM_ACTION_CATEGORY_LABELS: Record<SystemActionCategory, string> = {
  source: "软件源",
  upgrade: "系统升级",
  cleanup: "空间清理",
  repair: "故障修复",
};

const SYSTEM_ACTION_CATEGORY_ORDER: SystemActionCategory[] = [
  "source",
  "upgrade",
  "cleanup",
  "repair",
];

function groupSystemActions(
  actions: SystemActionMeta[],
): Array<{ category: SystemActionCategory | "other"; label: string; items: SystemActionMeta[] }> {
  const buckets = new Map<SystemActionCategory | "other", SystemActionMeta[]>();
  for (const act of actions) {
    const key = act.category ?? "other";
    const list = buckets.get(key) ?? [];
    list.push(act);
    buckets.set(key, list);
  }
  const result: Array<{
    category: SystemActionCategory | "other";
    label: string;
    items: SystemActionMeta[];
  }> = [];
  for (const cat of SYSTEM_ACTION_CATEGORY_ORDER) {
    const items = buckets.get(cat);
    if (items && items.length > 0) {
      result.push({ category: cat, label: SYSTEM_ACTION_CATEGORY_LABELS[cat], items });
    }
  }
  const other = buckets.get("other");
  if (other && other.length > 0) {
    result.push({ category: "other", label: "其他操作", items: other });
  }
  return result;
}

export function PackagesView() {
  const [hosts, setHosts] = useState<SshHostPublic[]>([]);
  const [selectedHostId, setSelectedHostId] = useState<string>("");
  const [loadingHosts, setLoadingHosts] = useState(true);

  const [adapters, setAdapters] = useState<SystemAdapterMeta[]>([]);
  const [hostState, setHostState] = useState<HostSoftwareState | null>(null);
  const [selectedAdapterId, setSelectedAdapterId] = useState<SystemAdapterId>("debian");

  const [activeTab, setActiveTab] = useState<"presets" | "system">("presets");
  const [pkgSearch, setPkgSearch] = useState("");
  const [detailSoftwareId, setDetailSoftwareId] = useState<string | null>(null);
  const [fail2banPanelOpen, setFail2banPanelOpen] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [refreshingLocal, setRefreshingLocal] = useState(false);
  const [refreshingSoftwareId, setRefreshingSoftwareId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const { launchPackageTask, openServicePreview, taskWindows } = useTerminalDesktop();

  // 定时刷新相对时间显示
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeHostName = useMemo(
    () => hosts.find((h) => h.id === selectedHostId)?.name ?? "主机",
    [hosts, selectedHostId],
  );

  const activeAdapterMeta = useMemo(
    () => adapters.find((a) => a.id === selectedAdapterId) ?? null,
    [adapters, selectedAdapterId],
  );

  const hasRunningTask = useMemo(
    () => taskWindows.some((t) => t.hostId === selectedHostId && t.status === "running"),
    [taskWindows, selectedHostId],
  );

  const isRefreshing = refreshingLocal || Boolean(hostState?.refreshing);

  // 加载 SSH 主机列表
  useEffect(() => {
    void (async () => {
      setLoadingHosts(true);
      try {
        const res = await fetch("/api/ssh/hosts");
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          hosts?: SshHostPublic[];
        } | null;
        if (data?.ok && Array.isArray(data.hosts)) {
          setHosts(data.hosts);
          if (data.hosts.length > 0) {
            setSelectedHostId(data.hosts[0].id);
          }
        }
      } finally {
        setLoadingHosts(false);
      }
    })();
  }, []);

  /**
   * 仅从后端读取缓存状态（不触发远端 SSH 采集），保证任意窗口/浏览器展示一致。
   */
  const fetchCachedState = useCallback(async (hostId: string) => {
    if (!hostId) return;
    try {
      const res = await fetch(`/api/ssh/hosts/${hostId}/packages`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: HostSoftwareState;
        adapters?: SystemAdapterMeta[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.state) return;

      setHostState(data.state);
      if (Array.isArray(data.adapters)) {
        setAdapters(data.adapters);
      }
      if (data.state.adapterId) {
        setSelectedAdapterId(data.state.adapterId);
      } else {
        setSelectedAdapterId("debian");
      }
      setNowMs(Date.now());
    } catch {
      // ignore transient network errors on background sync
    }
  }, []);

  // 切换主机时立刻读取后端缓存
  useEffect(() => {
    if (!selectedHostId) return;
    setError(null);
    void fetchCachedState(selectedHostId);
  }, [selectedHostId, fetchCachedState]);

  // 多标签页/多浏览器一致性：窗口切回前台时自动拉取后端最新缓存
  useEffect(() => {
    if (!selectedHostId) return;
    const sync = () => {
      if (document.visibilityState === "visible") {
        void fetchCachedState(selectedHostId);
      }
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [selectedHostId, fetchCachedState]);

  // 当任意属于当前主机的任务（包括页面刷新后恢复的任务）结束时，自动拉取后端最新缓存
  const prevRunningTaskCountRef = useRef(0);
  useEffect(() => {
    if (!selectedHostId) return;
    const runningCount = taskWindows.filter(
      (t) => t.hostId === selectedHostId && t.status === "running",
    ).length;
    if (prevRunningTaskCountRef.current > 0 && runningCount < prevRunningTaskCountRef.current) {
      void fetchCachedState(selectedHostId);
    }
    prevRunningTaskCountRef.current = runningCount;
  }, [selectedHostId, taskWindows, fetchCachedState]);

  // 若后端正在刷新（例如另一个浏览器触发了刷新），短轮询直到刷新结束
  useEffect(() => {
    if (!selectedHostId || !hostState?.refreshing) return;
    const timer = window.setInterval(() => {
      void fetchCachedState(selectedHostId);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [selectedHostId, hostState?.refreshing, fetchCachedState]);

  /** 切换主机绑定的系统适配器（仅操作后端配置） */
  const handleSelectAdapter = async (adapterId: SystemAdapterId) => {
    if (!selectedHostId) return;
    setSelectedAdapterId(adapterId);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${selectedHostId}/packages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adapterId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: HostSoftwareState;
        adapters?: SystemAdapterMeta[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "切换系统适配器失败。");
        return;
      }
      setHostState(data.state);
      if (data.adapters) setAdapters(data.adapters);
    } catch {
      setError("切换系统适配器时发生网络错误。");
    }
  };

  /** 校验或自动识别目标主机的系统适配器 */
  const handleVerifyAdapter = async (autoDetect = false) => {
    if (!selectedHostId) return;
    setVerifying(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${selectedHostId}/packages/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          adapterId: autoDetect ? undefined : selectedAdapterId,
          autoDetect,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        adapters?: SystemAdapterMeta[];
        state?: HostSoftwareState;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "校验系统适配器失败。");
        return;
      }

      if (data.adapters) setAdapters(data.adapters);
      setHostState(data.state);
      if (data.state.adapterId) {
        setSelectedAdapterId(data.state.adapterId);
      }
      setNowMs(Date.now());
    } catch {
      setError("校验系统适配器时发生网络错误。");
    } finally {
      setVerifying(false);
    }
  };

  /** 触发后端向目标主机刷新状态并写入全局缓存 */
  const handleRefresh = async (softwareId?: string) => {
    if (!selectedHostId) return;
    setError(null);
    if (softwareId) {
      setRefreshingSoftwareId(softwareId);
    } else {
      setRefreshingLocal(true);
    }

    try {
      const res = await fetch(`/api/ssh/hosts/${selectedHostId}/packages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh", softwareId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: HostSoftwareState;
        adapters?: SystemAdapterMeta[];
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "刷新主机软件状态失败。");
        return;
      }

      setHostState(data.state);
      if (data.adapters) setAdapters(data.adapters);
      setNowMs(Date.now());
    } catch {
      setError("刷新主机软件状态时发生网络错误。");
    } finally {
      if (softwareId) {
        setRefreshingSoftwareId(null);
      } else {
        setRefreshingLocal(false);
      }
    }
  };

  /** 执行软件注册的专属额外操作（同域 Web 面板预览或后端任务命令） */
  const handleRunExtraAction = async (
    item: SoftwareStatusSnapshot,
    action: SoftwareExtraAction,
  ) => {
    if (!selectedHostId) return;
    if (action.kind === "native-panel") {
      if (action.panelId === "fail2ban") {
        setFail2banPanelOpen(true);
      }
      return;
    }

    if (action.kind === "web-preview") {
      openServicePreview({
        title: `${item.name} · ${action.label} · ${activeHostName}`,
        lanServiceOriginKey: `software:${selectedHostId}:${item.id}`,
        lanServiceName: `${item.name} · ${action.label}`,
        bindHost: action.preview.bindHost,
        mode: "ssh",
        hostId: selectedHostId,
        targetHost: "127.0.0.1",
        targetPort: action.preview.port,
        scheme: action.preview.scheme ?? "http",
        initialPath: action.preview.path ?? "/",
      });
      return;
    }

    if (
      action.confirmMessage &&
      !(await confirmAction(action.confirmMessage, {
        title: action.label,
        confirmLabel: "继续执行",
      }))
    ) {
      return;
    }

    launchPackageTask({
      kind: "software-extra",
      hostId: selectedHostId,
      hostName: activeHostName,
      title: `${action.label} · ${item.name}`,
      softwareId: item.id,
      extraActionId: action.id,
      onFinished: () => {
        void fetchCachedState(selectedHostId);
      },
    });
  };

  /** 打开悬浮流式窗口执行软件动作（完成后直接拉取后端已更新的缓存） */
  const handleRunSoftwareAction = (
    item: SoftwareStatusSnapshot,
    action: SoftwareActionKind,
    title: string,
  ) => {
    if (!selectedHostId) return;
    launchPackageTask({
      kind: "software",
      hostId: selectedHostId,
      hostName: activeHostName,
      title: `${title} · ${item.name}`,
      softwareId: item.id,
      action,
      onFinished: () => {
        void fetchCachedState(selectedHostId);
      },
    });
  };

  /** 打开悬浮流式窗口执行系统适配器特有维护动作 */
  const handleRunSystemAction = (sysAction: SystemActionMeta) => {
    if (!selectedHostId) return;
    launchPackageTask({
      kind: "system",
      hostId: selectedHostId,
      hostName: activeHostName,
      title: sysAction.label,
      actionId: sysAction.id,
      onFinished: () => {
        void fetchCachedState(selectedHostId);
      },
    });
  };

  /** 打开悬浮流式窗口升级单个系统级软件包 */
  const handleUpgradeSystemPackage = (pkg: SystemUpgradablePackage) => {
    if (!selectedHostId) return;
    launchPackageTask({
      kind: "system-pkg",
      hostId: selectedHostId,
      hostName: activeHostName,
      title: `升级系统包 · ${pkg.name}`,
      packageName: pkg.name,
      onFinished: () => {
        void fetchCachedState(selectedHostId);
      },
    });
  };

  const hostOptions = useMemo(
    () =>
      hosts.map((h) => ({
        value: h.id,
        label: `${h.name} (${h.host})`,
      })),
    [hosts],
  );

  const adapterOptions = useMemo(
    () =>
      adapters.map((a) => ({
        value: a.id,
        label: a.supported ? a.label : `${a.label}（规划中）`,
        disabled: !a.supported,
      })),
    [adapters],
  );

  const verified = Boolean(hostState?.verified && hostState.adapterId === selectedAdapterId);
  const verification = hostState?.verification;
  const softwareList = useMemo(() => hostState?.software ?? [], [hostState?.software]);
  const detailSoftware = useMemo(
    () => (detailSoftwareId ? (softwareList.find((s) => s.id === detailSoftwareId) ?? null) : null),
    [detailSoftwareId, softwareList],
  );
  const systemUpgradable = useMemo(
    () => hostState?.systemUpgradable ?? [],
    [hostState?.systemUpgradable],
  );
  const systemActions = useMemo(
    () => activeAdapterMeta?.systemActions ?? [],
    [activeAdapterMeta?.systemActions],
  );
  const groupedSystemActions = useMemo(() => groupSystemActions(systemActions), [systemActions]);
  const filteredSystemUpgradable = useMemo(() => {
    const q = pkgSearch.trim().toLowerCase();
    if (!q) return systemUpgradable;
    return systemUpgradable.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.repo?.toLowerCase().includes(q) ?? false) ||
        p.newVersion.toLowerCase().includes(q),
    );
  }, [pkgSearch, systemUpgradable]);
  const upgradeAllAction = useMemo(
    () => systemActions.find((a) => a.category === "upgrade"),
    [systemActions],
  );
  const updateSourceAction = useMemo(
    () => systemActions.find((a) => a.category === "source"),
    [systemActions],
  );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">主机软件与服务管理</h1>
        <p className="text-xs opacity-65">
          为主机绑定系统级管理适配器，统一查看与维护预置核心软件状态，后端缓存跨窗口实时一致。
        </p>
      </div>

      {loadingHosts ? (
        <div className="h-36 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
      ) : hosts.length === 0 ? (
        <GlassCard className="flex flex-col items-center justify-center gap-3 p-10 text-center">
          <span className="font-mono text-xs tracking-widest uppercase opacity-50">
            No SSH Hosts
          </span>
          <h3 className="text-base font-medium">尚未添加任何 SSH 主机</h3>
          <p className="max-w-md text-xs leading-relaxed opacity-70">
            请先前往「主机管理」添加主机，再回到此处绑定系统管理适配器。
          </p>
        </GlassCard>
      ) : (
        <>
          {/* 前提配置栏：主机 -> 系统级适配器 + 校验 */}
          <GlassCard className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-wrap items-end gap-4">
                <GlassSelect
                  label="目标主机"
                  value={selectedHostId}
                  onValueChange={(v) => {
                    if (v) setSelectedHostId(v);
                  }}
                  options={hostOptions}
                  placeholder="选择主机"
                  className="min-w-52"
                />

                <GlassSelect
                  label="系统管理适配器"
                  value={selectedAdapterId}
                  onValueChange={(v) => {
                    if (v) void handleSelectAdapter(v as SystemAdapterId);
                  }}
                  options={adapterOptions}
                  placeholder="选择系统适配器"
                  className="min-w-52"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <GlassButton
                  size="sm"
                  disabled={verifying || hasRunningTask}
                  onClick={() => void handleVerifyAdapter(true)}
                >
                  {verifying ? "识别中…" : "自动识别系统"}
                </GlassButton>
                <GlassButton
                  size="sm"
                  material={verified ? "clear" : "tinted"}
                  className={verified ? undefined : "bg-sky-600 text-white"}
                  disabled={verifying || hasRunningTask}
                  onClick={() => void handleVerifyAdapter(false)}
                >
                  {verifying ? "校验中…" : verified ? "重新校验" : "校验并启用"}
                </GlassButton>
              </div>
            </div>

            {verification && !verification.ok ? (
              <div
                role="alert"
                className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200"
              >
                {verification.message}
              </div>
            ) : verification?.ok && !verification.canElevate ? (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                {verification.message}
              </div>
            ) : null}
          </GlassCard>

          {error || hostState?.lastError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-200"
            >
              <span>{error ?? hostState?.lastError}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="opacity-70 hover:opacity-100"
              >
                关闭
              </button>
            </div>
          ) : null}

          {!verified ? (
            <GlassCard className="flex flex-col items-center justify-center gap-3 p-10 text-center">
              <span className="font-mono text-xs tracking-widest uppercase opacity-50">
                Adapter Verification Required
              </span>
              <h3 className="text-base font-medium">尚未完成系统适配器校验</h3>
              <p className="max-w-md text-xs leading-relaxed opacity-70">
                请先在上方为「{activeHostName}
                」选择对应的系统管理适配器并完成校验，校验通过后即可查看并维护该系统下的预置软件。
              </p>
              <div className="pt-1">
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-sky-600 text-white"
                  disabled={verifying}
                  onClick={() => void handleVerifyAdapter(true)}
                >
                  {verifying ? "正在自动识别…" : "自动识别并校验"}
                </GlassButton>
              </div>
            </GlassCard>
          ) : (
            <GlassCard className="flex flex-col gap-5 p-5">
              {/* 工作区顶栏：左侧固定位置 Tab 切换，右侧通用刷新与适配器专属操作菜单 */}
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <GlassTabs
                    aria-label="软件管理视图切换"
                    size="sm"
                    value={activeTab}
                    onValueChange={(v) => setActiveTab(v as "presets" | "system")}
                    options={[
                      { value: "presets", label: `预置核心软件 (${softwareList.length})` },
                      { value: "system", label: `系统可更新包 (${systemUpgradable.length})` },
                    ]}
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    <GlassButton
                      size="sm"
                      disabled={isRefreshing || hasRunningTask}
                      onClick={() => void handleRefresh()}
                    >
                      <RefreshIcon spinning={isRefreshing} />
                      {isRefreshing ? "刷新中…" : "刷新状态"}
                    </GlassButton>

                    {groupedSystemActions.length > 0 ? (
                      <GlassDropdownMenu>
                        <GlassDropdownMenuTrigger
                          disabled={hasRunningTask}
                          className="h-8! gap-1.5! px-3.5! text-xs!"
                        >
                          系统维护
                          <ChevronDownIcon />
                        </GlassDropdownMenuTrigger>
                        <GlassDropdownMenuContent align="end" className="min-w-72">
                          {groupedSystemActions.flatMap((group, groupIdx) => {
                            const nodes: ReactNode[] = [];
                            if (groupIdx > 0) {
                              nodes.push(
                                <GlassDropdownMenuSeparator key={`sep-${group.category}`} />,
                              );
                            }
                            nodes.push(
                              <div
                                key={`hdr-${group.category}`}
                                className="px-2.5 py-1 text-[11px] font-medium tracking-wide opacity-50"
                              >
                                {group.label}
                              </div>,
                            );
                            for (const act of group.items) {
                              nodes.push(
                                <GlassDropdownMenuItem
                                  key={act.id}
                                  className="h-auto! py-2!"
                                  onSelect={() => handleRunSystemAction(act)}
                                >
                                  <div className="flex flex-col gap-0.5">
                                    <span className="text-xs font-medium">{act.label}</span>
                                    <span className="font-mono text-[11px] opacity-55">
                                      {act.commandHint}
                                    </span>
                                  </div>
                                </GlassDropdownMenuItem>,
                              );
                            }
                            return nodes;
                          })}
                        </GlassDropdownMenuContent>
                      </GlassDropdownMenu>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs opacity-60">
                  <div className="flex flex-wrap items-center gap-2">
                    {verification?.osName ? (
                      <span>
                        {verification.osName}
                        {verification.arch ? ` · ${verification.arch}` : ""}
                      </span>
                    ) : null}
                  </div>
                  <span>
                    {isRefreshing
                      ? "后端正在向目标主机采集最新状态…"
                      : `后端缓存更新于 ${formatRelativeTime(hostState?.lastRefreshedAt, nowMs)}`}
                  </span>
                </div>
              </div>

              {activeTab === "presets" ? (
                /* 预置核心软件列表（固定操作列宽，确保表头与每行像素级对齐） */
                <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                  <div className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_minmax(0,1.1fr)_minmax(0,1.3fr)_7.5rem] items-center gap-4 bg-slate-900/[0.03] px-4 py-2.5 text-xs font-medium opacity-65 md:grid dark:bg-white/[0.04]">
                    <div>软件</div>
                    <div>安装状态 / 当前版本</div>
                    <div>最新版本</div>
                    <div>服务运行 &amp; 自启</div>
                    <div className="text-right">操作</div>
                  </div>

                  {softwareList.map((item) => {
                    const isSingleRefreshing = refreshingSoftwareId === item.id;
                    const canControlService = Boolean(item.installed && item.service.unit);
                    const extraActions = resolveSoftwareExtraActions(item);

                    const menuItems: ReactNode[] = [
                      <GlassDropdownMenuItem
                        key="details"
                        onSelect={() => setDetailSoftwareId(item.id)}
                      >
                        查看详情与状态
                      </GlassDropdownMenuItem>,
                      <GlassDropdownMenuItem
                        key="refresh"
                        disabled={isRefreshing || isSingleRefreshing}
                        onSelect={() => void handleRefresh(item.id)}
                      >
                        刷新此软件状态
                      </GlassDropdownMenuItem>,
                    ];

                    if (extraActions.length > 0) {
                      menuItems.push(<GlassDropdownMenuSeparator key="sep-extra" />);
                      for (const extra of extraActions) {
                        menuItems.push(
                          <GlassDropdownMenuItem
                            key={`extra-${extra.id}`}
                            disabled={extra.kind === "command" && hasRunningTask}
                            className={
                              extra.tone === "primary"
                                ? "font-medium text-sky-600 dark:text-sky-400"
                                : extra.tone === "danger"
                                  ? "text-rose-600 dark:text-rose-400"
                                  : undefined
                            }
                            onSelect={() => handleRunExtraAction(item, extra)}
                          >
                            <div className="flex w-full items-center justify-between gap-3">
                              <span>{extra.label}</span>
                              {extra.kind === "command" && extra.commandHint ? (
                                <span className="font-mono text-[10px] opacity-50">
                                  {extra.commandHint}
                                </span>
                              ) : null}
                            </div>
                          </GlassDropdownMenuItem>,
                        );
                      }
                    }

                    menuItems.push(<GlassDropdownMenuSeparator key="sep-install" />);

                    if (item.installBroken) {
                      menuItems.push(
                        <GlassDropdownMenuItem
                          key="repair-install"
                          disabled={hasRunningTask}
                          onSelect={() => handleRunSoftwareAction(item, "reinstall", "修复安装")}
                        >
                          修复 / 重新安装 {item.name}
                        </GlassDropdownMenuItem>,
                      );
                    } else if (!item.installed) {
                      menuItems.push(
                        <GlassDropdownMenuItem
                          key="install"
                          disabled={hasRunningTask}
                          onSelect={() => handleRunSoftwareAction(item, "install", "安装")}
                        >
                          安装 {item.name}
                        </GlassDropdownMenuItem>,
                      );
                    } else {
                      menuItems.push(
                        <GlassDropdownMenuItem
                          key="upgrade"
                          disabled={hasRunningTask}
                          onSelect={() => handleRunSoftwareAction(item, "upgrade", "升级")}
                        >
                          升级 / 检查更新
                        </GlassDropdownMenuItem>,
                        <GlassDropdownMenuItem
                          key="reinstall"
                          disabled={hasRunningTask}
                          onSelect={() => handleRunSoftwareAction(item, "reinstall", "重新安装")}
                        >
                          重新安装
                        </GlassDropdownMenuItem>,
                      );
                    }

                    if (canControlService) {
                      menuItems.push(<GlassDropdownMenuSeparator key="sep-svc" />);
                      if (item.service.active === "active") {
                        menuItems.push(
                          <GlassDropdownMenuItem
                            key="svc-restart"
                            disabled={hasRunningTask}
                            onSelect={() =>
                              handleRunSoftwareAction(item, "svc-restart", "重启服务")
                            }
                          >
                            重启服务
                          </GlassDropdownMenuItem>,
                          <GlassDropdownMenuItem
                            key="svc-stop"
                            disabled={hasRunningTask}
                            onSelect={() => handleRunSoftwareAction(item, "svc-stop", "停止服务")}
                          >
                            停止服务
                          </GlassDropdownMenuItem>,
                        );
                      } else {
                        menuItems.push(
                          <GlassDropdownMenuItem
                            key="svc-start"
                            disabled={hasRunningTask}
                            onSelect={() => handleRunSoftwareAction(item, "svc-start", "启动服务")}
                          >
                            启动服务
                          </GlassDropdownMenuItem>,
                        );
                      }

                      if (item.service.enabled === "enabled") {
                        menuItems.push(
                          <GlassDropdownMenuItem
                            key="svc-disable"
                            disabled={hasRunningTask}
                            onSelect={() =>
                              handleRunSoftwareAction(item, "svc-disable", "关闭开机自启")
                            }
                          >
                            关闭开机自启
                          </GlassDropdownMenuItem>,
                        );
                      } else if (item.service.enabled === "disabled") {
                        menuItems.push(
                          <GlassDropdownMenuItem
                            key="svc-enable"
                            disabled={hasRunningTask}
                            onSelect={() =>
                              handleRunSoftwareAction(item, "svc-enable", "开启开机自启")
                            }
                          >
                            开启开机自启
                          </GlassDropdownMenuItem>,
                        );
                      }
                    }

                    if (item.installed || item.installBroken) {
                      menuItems.push(
                        <GlassDropdownMenuSeparator key="sep-uninstall" />,
                        <GlassDropdownMenuItem
                          key="uninstall"
                          disabled={hasRunningTask}
                          className="text-rose-600 dark:text-rose-400"
                          onSelect={() =>
                            handleRunSoftwareAction(
                              item,
                              "uninstall",
                              item.installBroken ? "卸载清理" : "卸载",
                            )
                          }
                        >
                          {item.installBroken ? `卸载清理 ${item.name}` : `卸载 ${item.name}`}
                        </GlassDropdownMenuItem>,
                      );
                    }

                    return (
                      <div
                        key={item.id}
                        className="grid grid-cols-1 items-center gap-4 px-4 py-3.5 md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_minmax(0,1.1fr)_minmax(0,1.3fr)_7.5rem]"
                      >
                        {/* 软件名称与简介 */}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold">{item.name}</span>
                            <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wide uppercase opacity-65 dark:bg-white/10">
                              {formatInstallMethodLabel(item.installMethod)}
                            </span>
                          </div>
                          <p
                            className="mt-0.5 truncate text-xs opacity-60"
                            title={item.description}
                          >
                            {item.description}
                          </p>
                          {item.error ? (
                            <p className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-300">
                              探测异常：{item.error}
                            </p>
                          ) : null}
                        </div>

                        {/* 安装状态与当前版本 */}
                        <div className="min-w-0">
                          {!item.inspected ? (
                            <span className="text-xs opacity-45">未获取状态</span>
                          ) : item.installed ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                                <span className="size-1.5 rounded-full bg-emerald-500" />
                                已安装
                              </span>
                              {item.installedVersion ? (
                                <span
                                  className="truncate font-mono text-xs opacity-80"
                                  title={item.installedVersion}
                                >
                                  {item.installedVersion}
                                </span>
                              ) : null}
                            </div>
                          ) : item.installBroken ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                title={item.installStateDetail ?? "软件包安装或配置未完成"}
                                className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300"
                              >
                                <span className="size-1.5 rounded-full bg-rose-500" />
                                安装异常
                              </span>
                              {item.installedVersion ? (
                                <span
                                  className="truncate font-mono text-xs opacity-70"
                                  title={item.installedVersion}
                                >
                                  {item.installedVersion}
                                </span>
                              ) : null}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-900/6 px-2 py-0.5 text-[11px] font-medium opacity-65 dark:bg-white/10">
                              未安装
                            </span>
                          )}
                        </div>

                        {/* 最新版本 */}
                        <div className="min-w-0">
                          {!item.inspected ? (
                            <span className="text-xs opacity-45">—</span>
                          ) : item.latestVersion ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`truncate font-mono text-xs ${
                                  item.upgradable
                                    ? "font-semibold text-amber-600 dark:text-amber-300"
                                    : "opacity-75"
                                }`}
                                title={item.latestVersion}
                              >
                                {item.latestVersion}
                              </span>
                              {item.upgradable ? (
                                <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                  可升级
                                </span>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-xs opacity-45">—</span>
                          )}
                        </div>

                        {/* 服务运行 & 自启 */}
                        <div className="min-w-0">{renderServiceBadge(item)}</div>

                        {/* 操作区 */}
                        <div className="flex items-center justify-end gap-1.5">
                          {item.inspected && item.installBroken ? (
                            <GlassButton
                              size="sm"
                              material="tinted"
                              className="bg-rose-600 text-white"
                              disabled={hasRunningTask}
                              onClick={() => handleRunSoftwareAction(item, "reinstall", "修复安装")}
                            >
                              修复
                            </GlassButton>
                          ) : item.inspected && !item.installed ? (
                            <GlassButton
                              size="sm"
                              material="tinted"
                              className="bg-sky-600 text-white"
                              disabled={hasRunningTask}
                              onClick={() => handleRunSoftwareAction(item, "install", "安装")}
                            >
                              安装
                            </GlassButton>
                          ) : item.inspected && item.upgradable ? (
                            <GlassButton
                              size="sm"
                              material="tinted"
                              className="bg-amber-500 text-white"
                              disabled={hasRunningTask}
                              onClick={() => handleRunSoftwareAction(item, "upgrade", "升级")}
                            >
                              升级
                            </GlassButton>
                          ) : null}

                          <GlassDropdownMenu>
                            <GlassDropdownMenuTrigger
                              aria-label={`${item.name} 更多操作`}
                              disabled={isSingleRefreshing}
                              className="h-8! w-8! px-0! text-xs!"
                            >
                              {isSingleRefreshing ? <RefreshIcon spinning /> : <MoreIcon />}
                            </GlassDropdownMenuTrigger>
                            <GlassDropdownMenuContent align="end" className="min-w-44">
                              {menuItems}
                            </GlassDropdownMenuContent>
                          </GlassDropdownMenu>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* 整机可更新系统软件包视图 */
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="w-full max-w-xs">
                      <GlassInput
                        value={pkgSearch}
                        onValueChange={setPkgSearch}
                        placeholder="按包名、仓库或版本筛选…"
                        clearable
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {updateSourceAction ? (
                        <GlassButton
                          size="sm"
                          disabled={hasRunningTask}
                          onClick={() => handleRunSystemAction(updateSourceAction)}
                        >
                          {updateSourceAction.label}
                        </GlassButton>
                      ) : null}
                      {upgradeAllAction && systemUpgradable.length > 0 ? (
                        <GlassButton
                          size="sm"
                          material="tinted"
                          className="bg-amber-500 text-white"
                          disabled={hasRunningTask}
                          onClick={() => handleRunSystemAction(upgradeAllAction)}
                        >
                          全部升级 ({systemUpgradable.length})
                        </GlassButton>
                      ) : null}
                    </div>
                  </div>

                  {filteredSystemUpgradable.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-slate-900/10 bg-white/40 px-6 py-10 text-center dark:border-white/10 dark:bg-white/[0.03]">
                      <p className="text-sm font-medium">
                        {!hostState?.lastRefreshedAt
                          ? "尚未采集系统可更新包列表"
                          : pkgSearch.trim()
                            ? "未找到匹配的系统软件包"
                            : "当前所有系统软件包均为最新"}
                      </p>
                      <p className="text-xs opacity-60">
                        {!hostState?.lastRefreshedAt
                          ? "点击右上角「刷新状态」或先执行「更新软件源元数据」以同步最新列表。"
                          : "如需检查上游仓库最新安全补丁，可先执行「更新软件源元数据」。"}
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                      <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_5.5rem] items-center gap-4 bg-slate-900/[0.03] px-4 py-2.5 text-xs font-medium opacity-65 md:grid dark:bg-white/[0.04]">
                        <div>系统软件包</div>
                        <div>当前版本</div>
                        <div>可升级版本</div>
                        <div className="text-right">操作</div>
                      </div>

                      {filteredSystemUpgradable.map((pkg) => (
                        <div
                          key={`${pkg.name}-${pkg.arch ?? "any"}`}
                          className="grid grid-cols-1 items-center gap-4 px-4 py-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_5.5rem]"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate font-mono text-sm font-semibold">
                                {pkg.name}
                              </span>
                              {pkg.arch ? (
                                <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10px] opacity-65 dark:bg-white/10">
                                  {pkg.arch}
                                </span>
                              ) : null}
                            </div>
                            {pkg.repo ? (
                              <p
                                className="mt-0.5 truncate font-mono text-[11px] opacity-55"
                                title={pkg.repo}
                              >
                                {pkg.repo}
                              </p>
                            ) : null}
                          </div>

                          <div className="min-w-0">
                            <span
                              className="block truncate font-mono text-xs opacity-70"
                              title={pkg.currentVersion}
                            >
                              {pkg.currentVersion}
                            </span>
                          </div>

                          <div className="min-w-0">
                            <span
                              className="block truncate font-mono text-xs font-semibold text-amber-600 dark:text-amber-300"
                              title={pkg.newVersion}
                            >
                              {pkg.newVersion}
                            </span>
                          </div>

                          <div className="flex items-center justify-end">
                            <GlassButton
                              size="sm"
                              material="tinted"
                              className="bg-amber-500 text-white"
                              disabled={hasRunningTask}
                              onClick={() => handleUpgradeSystemPackage(pkg)}
                            >
                              升级
                            </GlassButton>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </GlassCard>
          )}
        </>
      )}

      {/* 软件元数据与运行状态详情弹窗（使用全站共通可拖动弹窗） */}
      <DraggableGlassDialog
        open={Boolean(detailSoftware)}
        onOpenChange={(open) => {
          if (!open) setDetailSoftwareId(null);
        }}
        title={detailSoftware?.name ?? "软件详情"}
        titleExtra={
          detailSoftware ? (
            <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase opacity-70 dark:bg-white/10">
              {formatInstallMethodLabel(detailSoftware.installMethod)}
            </span>
          ) : null
        }
        subtitle={detailSoftware?.description}
        headerActions={
          detailSoftware ? (
            <GlassButton
              size="sm"
              disabled={isRefreshing || refreshingSoftwareId === detailSoftware.id}
              onClick={() => void handleRefresh(detailSoftware.id)}
            >
              <RefreshIcon spinning={refreshingSoftwareId === detailSoftware.id} />
              刷新
            </GlassButton>
          ) : null
        }
        widthClassName="w-[min(92vw,36rem)]"
        maxHeightClassName="max-h-[82vh]"
        bodyClassName="space-y-4 px-5 py-4"
      >
        {detailSoftware
          ? (() => {
              const basicPairs: Array<{ label: string; value: string; mono?: boolean }> = [
                { label: "软件标识", value: detailSoftware.id, mono: true },
                {
                  label: "管理方式",
                  value:
                    detailSoftware.installMethod === "apt"
                      ? "系统包管理器 (APT)"
                      : detailSoftware.installMethod === "binary"
                        ? "独立二进制发布 (GitHub Release)"
                        : "脚本托管",
                },
                {
                  label: "安装状态",
                  value: !detailSoftware.inspected
                    ? "尚未探测"
                    : detailSoftware.installed
                      ? "已安装"
                      : detailSoftware.installBroken
                        ? `安装异常${detailSoftware.installStateDetail ? ` (${detailSoftware.installStateDetail})` : ""}`
                        : "未安装",
                },
                {
                  label: "当前版本",
                  value: detailSoftware.installedVersion ?? "—",
                  mono: true,
                },
                {
                  label: "最新版本",
                  value: detailSoftware.latestVersion
                    ? `${detailSoftware.latestVersion}${detailSoftware.upgradable ? " (可升级)" : ""}`
                    : "—",
                  mono: true,
                },
                {
                  label: "关联服务单元",
                  value: detailSoftware.service.unit ?? "无常驻服务",
                  mono: Boolean(detailSoftware.service.unit),
                },
                {
                  label: "服务运行 / 自启",
                  value: !detailSoftware.inspected
                    ? "尚未探测"
                    : `${
                        detailSoftware.service.active === "active"
                          ? "运行中"
                          : detailSoftware.service.active === "failed"
                            ? "异常"
                            : detailSoftware.service.active === "inactive"
                              ? "已停止"
                              : "未运行"
                      } · ${
                        detailSoftware.service.enabled === "enabled"
                          ? "开机自启"
                          : detailSoftware.service.enabled === "disabled"
                            ? "未自启"
                            : detailSoftware.service.enabled === "static"
                              ? "静态单元"
                              : "无自启配置"
                      }`,
                },
                {
                  label: "最近采集时间",
                  value: detailSoftware.checkedAt
                    ? formatRelativeTime(detailSoftware.checkedAt, nowMs)
                    : "尚未采集",
                },
              ];

              const extraDetails = detailSoftware.details ?? [];
              const runtimeDetails = extraDetails.filter((d) => d.group === "runtime");
              const configDetails = extraDetails.filter((d) => d.group !== "runtime");

              const renderKvSection = (
                title: string,
                rows: Array<{ label: string; value: string; mono?: boolean }>,
              ) => (
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold tracking-wide opacity-60">{title}</h4>
                  <dl className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/55 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.04]">
                    {rows.map((row) => (
                      <div
                        key={row.label}
                        className="grid grid-cols-[9.5rem_minmax(0,1fr)] items-start gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <dt className="shrink-0 opacity-60">{row.label}</dt>
                        <dd
                          className={`min-w-0 break-all text-right font-medium ${
                            row.mono ? "font-mono text-[11.5px]" : ""
                          }`}
                        >
                          {row.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              );

              return (
                <>
                  {renderKvSection("基础状态与版本", basicPairs)}
                  {runtimeDetails.length > 0
                    ? renderKvSection("实时运行指标", runtimeDetails)
                    : null}
                  {configDetails.length > 0
                    ? renderKvSection("路径与配置元数据", configDetails)
                    : null}
                  {detailSoftware.homepage ? (
                    <div className="flex items-center justify-between rounded-2xl border border-slate-900/10 bg-white/45 px-3.5 py-2.5 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                      <span className="opacity-60">官方主页</span>
                      <a
                        href={detailSoftware.homepage}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-sky-600 underline-offset-2 hover:underline dark:text-sky-400"
                      >
                        {detailSoftware.homepage}
                      </a>
                    </div>
                  ) : null}
                </>
              );
            })()
          : null}
      </DraggableGlassDialog>

      <Fail2banManagerModal
        host={fail2banPanelOpen ? (hosts.find((h) => h.id === selectedHostId) ?? null) : null}
        onClose={() => setFail2banPanelOpen(false)}
      />
    </div>
  );
}
