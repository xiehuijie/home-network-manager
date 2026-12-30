"use client";

import {
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
  GlassCard,
  GlassTabs,
} from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { Switch as GlassSwitch } from "@home-network/liquid-glass/controls/Switch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DeployJobState } from "@/lib/deploy/deploy-job-manager";
import type { DeployHistoryEntry } from "@/lib/deploy/history-types";

import { getDnsProviderLabel } from "@/lib/services/dns-provider-meta";
import type {
  DefaultSiteSettings,
  IpAccessControl,
  NginxHostCapability,
  ProxyServiceConfig,
  ServiceNodeDeployResult,
  SslCertificatePublic,
  StreamForwardConfig,
} from "@/lib/services/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { ConfigDiffDialog } from "../components/config-diff-dialog";
import { ConfigPreviewDialog } from "../components/config-preview-dialog";
import { confirmAction } from "../components/console-feedback";
import { DeployHistoryDialog } from "../components/deploy-history-dialog";
import { useTerminalDesktop } from "../terminal-desktop-context";
import { DefaultSiteModal } from "./default-site-modal";
import { ReverseProxyModal } from "./reverse-proxy-modal";
import { SslCertModal } from "./ssl-cert-modal";
import { StreamForwardModal } from "./stream-forward-modal";
import { TrafficPanel } from "./traffic-panel";

type ServicesPublicState = {
  version: number;
  targetHostIds: string[];
  capabilities: Record<string, NginxHostCapability>;
  proxies: ProxyServiceConfig[];
  streams: StreamForwardConfig[];
  certificates: SslCertificatePublic[];
  defaultSite: DefaultSiteSettings;
  lastDeploy?: {
    deployedAt: string;
    overallOk: boolean;
    results: ServiceNodeDeployResult[];
  };
  deployHistory?: DeployHistoryEntry[];
  updatedAt: string;
};

type ActiveTab = "proxies" | "streams" | "certs" | "traffic";

function accessControlBadge(ac?: IpAccessControl): string | null {
  if (!ac || ac.mode === "off") return null;
  if (ac.mode === "lan-only") return "内网限定";
  const count = ac.rules.filter((r) => r.trim()).length;
  return ac.mode === "allowlist" ? `白名单·${count}` : `黑名单·${count}`;
}

export function ServicesView() {
  const [hosts, setHosts] = useState<SshHostPublic[]>([]);
  const [state, setState] = useState<ServicesPublicState | null>(null);
  const [httpConfig, setHttpConfig] = useState("");
  const [streamConfig, setStreamConfig] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<ActiveTab>("proxies");

  // 多节点分发选择
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([]);
  const [savingHosts, setSavingHosts] = useState(false);
  const [verifyingHosts, setVerifyingHosts] = useState(false);
  const [deployJob, setDeployJob] = useState<DeployJobState | null>(null);
  const [verifyJob, setVerifyJob] = useState<DeployJobState | null>(null);
  const lastFinishedJobIdsRef = useRef<Record<string, string | null>>({});
  const { launchPackageTask, taskWindows } = useTerminalDesktop();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  // 弹窗开关与当前编辑项
  const [proxyDialogOpen, setProxyDialogOpen] = useState(false);
  const [editingProxy, setEditingProxy] = useState<ProxyServiceConfig | null>(null);
  const [streamDialogOpen, setStreamDialogOpen] = useState(false);
  const [editingStream, setEditingStream] = useState<StreamForwardConfig | null>(null);
  const [certDialogOpen, setCertDialogOpen] = useState(false);
  const [editingCert, setEditingCert] = useState<SslCertificatePublic | null>(null);
  const [defaultSiteDialogOpen, setDefaultSiteDialogOpen] = useState(false);
  const [deployDiffOpen, setDeployDiffOpen] = useState(false);
  const [issuingCertId, setIssuingCertId] = useState<string | null>(null);
  const [togglingAutoRenewId, setTogglingAutoRenewId] = useState<string | null>(null);

  const applyPayload = useCallback(
    (
      data: {
        state?: ServicesPublicState;
        httpConfig?: string;
        streamConfig?: string;
        deployJob?: DeployJobState;
        verifyJob?: DeployJobState;
      },
      options?: { silentFinishNotice?: boolean },
    ) => {
      if (data.state) {
        setState(data.state);
        setSelectedHostIds(data.state.targetHostIds);
      }
      if (typeof data.httpConfig === "string") setHttpConfig(data.httpConfig);
      if (typeof data.streamConfig === "string") setStreamConfig(data.streamConfig);

      const syncJob = (key: "deploy" | "verify", job?: DeployJobState) => {
        if (!job) return;
        if (key === "deploy") setDeployJob(job);
        else setVerifyJob(job);
        if (job.status !== "running" && job.jobId) {
          const isNewFinish = lastFinishedJobIdsRef.current[key] !== job.jobId;
          lastFinishedJobIdsRef.current[key] = job.jobId;
          if (isNewFinish && !options?.silentFinishNotice) {
            if (job.error) setError(job.error);
            else if (job.summary) setNotice(job.summary);
          }
        }
      };

      syncJob("deploy", data.deployJob);
      syncJob("verify", data.verifyJob);
    },
    [],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [hostsRes, svcRes] = await Promise.all([
        fetch("/api/ssh/hosts"),
        fetch("/api/services"),
      ]);
      const hostsJson = (await hostsRes.json().catch(() => null)) as {
        ok?: boolean;
        hosts?: SshHostPublic[];
      } | null;
      const svcJson = (await svcRes.json().catch(() => null)) as {
        ok?: boolean;
        state?: ServicesPublicState;
        httpConfig?: string;
        streamConfig?: string;
        error?: string;
      } | null;

      if (hostsJson?.ok && Array.isArray(hostsJson.hosts)) {
        setHosts(hostsJson.hosts);
      }
      if (svcJson?.ok && svcJson.state) {
        applyPayload(svcJson, { silentFinishNotice: true });
      } else if (svcJson?.error) {
        setError(svcJson.error);
      }
    } catch {
      setError("加载服务管理配置失败。");
    } finally {
      setLoading(false);
    }
  }, [applyPayload]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const savedHostKey = useMemo(
    () => [...(state?.targetHostIds ?? [])].toSorted().join(","),
    [state?.targetHostIds],
  );
  const currentHostKey = useMemo(
    () => [...selectedHostIds].toSorted().join(","),
    [selectedHostIds],
  );
  const hostsChanged = savedHostKey !== currentHostKey;

  const toggleTargetHost = (hostId: string) => {
    setSelectedHostIds((prev) =>
      prev.includes(hostId) ? prev.filter((id) => id !== hostId) : [...prev, hostId],
    );
  };

  const handleSaveTargetHosts = async (runVerify = false): Promise<boolean> => {
    setError(null);
    setNotice(null);

    if (hostsChanged) {
      setSavingHosts(true);
      try {
        const res = await fetch("/api/services", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetHostIds: selectedHostIds }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          state?: ServicesPublicState;
          httpConfig?: string;
          streamConfig?: string;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok) {
          setError(data?.error ?? "保存分发目标主机失败。");
          return false;
        }
        applyPayload(data);
        if (!runVerify) {
          setNotice(`已更新 Nginx 统一分发目标（共 ${selectedHostIds.length} 台主机）。`);
        }
      } finally {
        setSavingHosts(false);
      }
    }

    if (runVerify && selectedHostIds.length > 0) {
      if (isVerifyRunning) return true;
      setVerifyingHosts(true);
      try {
        const res = await fetch("/api/services/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hostIds: selectedHostIds }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          alreadyRunning?: boolean;
          state?: ServicesPublicState;
          httpConfig?: string;
          streamConfig?: string;
          deployJob?: DeployJobState;
          verifyJob?: DeployJobState;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok) {
          setError(data?.error ?? "检测目标主机 Nginx 环境失败。");
          return false;
        }
        applyPayload(data, { silentFinishNotice: true });
        setNotice(
          data.alreadyRunning
            ? "后端正在检测目标节点 Nginx 环境，已同步当前进度…"
            : "已启动后台环境检测，正在探测各节点 Nginx 状态（刷新页面不中断）…",
        );
      } finally {
        setVerifyingHosts(false);
      }
    }

    return true;
  };

  const handleDeployAll = async () => {
    if (isDeployRunning) return;
    if (hostsChanged) {
      const ok = await handleSaveTargetHosts();
      if (!ok) return;
    }
    setError(null);
    setNotice(null);
    setDeployDiffOpen(true);
  };

  const executeDeployAll = () => {
    if (isDeployRunning) return;
    setError(null);
    setNotice(null);
    launchPackageTask({
      kind: "services-deploy",
      hostName: "Nginx 服务网关",
      title: `下发 Nginx 服务配置 (${selectedHostIds.length} 节点)`,
      hostIds: selectedHostIds,
      onFinished: (ok) => {
        void loadAll();
        setNotice(
          ok
            ? "已将全局 Nginx 反向代理、端口转发及 SSL 证书推送至全部选定主机并重载生效。"
            : "部分节点下发失败，请在任务终端窗口中查看详细日志。",
        );
      },
    });
  };

  // ------------- 反向代理弹窗操作 -------------
  const openProxyModal = (proxy?: ProxyServiceConfig) => {
    setEditingProxy(proxy ?? null);
    setProxyDialogOpen(true);
  };

  const handleToggleProxy = async (proxy: ProxyServiceConfig) => {
    const res = await fetch("/api/services/proxies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...proxy, enabled: !proxy.enabled }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: ServicesPublicState;
      httpConfig?: string;
      streamConfig?: string;
    } | null;
    if (res.ok && data?.ok) applyPayload(data);
  };

  const handleDeleteProxy = async (proxy: ProxyServiceConfig) => {
    if (
      !(await confirmAction(`确定删除反向代理服务「${proxy.name}」吗？`, {
        title: "删除反向代理",
        confirmLabel: "删除",
      }))
    )
      return;
    const res = await fetch(`/api/services/proxies?id=${encodeURIComponent(proxy.id)}`, {
      method: "DELETE",
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: ServicesPublicState;
      httpConfig?: string;
      streamConfig?: string;
    } | null;
    if (res.ok && data?.ok) applyPayload(data);
  };

  // ------------- 端口转发弹窗操作 -------------
  const openStreamModal = (stream?: StreamForwardConfig) => {
    setEditingStream(stream ?? null);
    setStreamDialogOpen(true);
  };

  const handleDeleteStream = async (stream: StreamForwardConfig) => {
    if (
      !(await confirmAction(`确定删除端口转发「${stream.name}」吗？`, {
        title: "删除端口转发",
        confirmLabel: "删除",
      }))
    )
      return;
    const res = await fetch(`/api/services/streams?id=${encodeURIComponent(stream.id)}`, {
      method: "DELETE",
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: ServicesPublicState;
      httpConfig?: string;
      streamConfig?: string;
    } | null;
    if (res.ok && data?.ok) applyPayload(data);
  };

  // ------------- SSL 证书弹窗与 DDNS-Go 导入 -------------
  const openCertModal = (cert?: SslCertificatePublic) => {
    setEditingCert(cert ?? null);
    setCertDialogOpen(true);
  };

  const handleIssueCert = async (cert: SslCertificatePublic) => {
    setIssuingCertId(cert.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/services/certificates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "issue", id: cert.id }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: ServicesPublicState;
        httpConfig?: string;
        streamConfig?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "ACME 签发证书失败。");
        return;
      }
      applyPayload(data);
      setNotice(`已提交「${cert.name}」后台签发任务，正在执行 ACME DNS-01 校验（刷新页面不中断）…`);
    } finally {
      setIssuingCertId(null);
    }
  };

  const handleToggleAutoRenew = async (cert: SslCertificatePublic, nextAutoRenew: boolean) => {
    setTogglingAutoRenewId(cert.id);
    setError(null);
    try {
      const res = await fetch("/api/services/certificates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle-auto-renew",
          id: cert.id,
          autoRenew: nextAutoRenew,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: ServicesPublicState;
        httpConfig?: string;
        streamConfig?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "更新自动续签状态失败。");
        return;
      }
      applyPayload(data);
      setNotice(
        nextAutoRenew
          ? `已开启「${cert.name}」到期前 7 日自动续签。`
          : `已关闭「${cert.name}」自动续签。`,
      );
    } finally {
      setTogglingAutoRenewId(null);
    }
  };

  const handleDownloadCert = (cert: SslCertificatePublic) => {
    const url = `/api/services/certificates?id=${encodeURIComponent(cert.id)}`;
    const link = document.createElement("a");
    link.href = url;
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleDeleteCert = async (cert: SslCertificatePublic) => {
    if (
      !(await confirmAction(`确定删除证书「${cert.name}」吗？关联的反代服务将自动关闭 SSL。`, {
        title: "删除 SSL 证书",
        confirmLabel: "删除",
      }))
    ) {
      return;
    }
    const res = await fetch(`/api/services/certificates?id=${encodeURIComponent(cert.id)}`, {
      method: "DELETE",
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: ServicesPublicState;
      httpConfig?: string;
      streamConfig?: string;
    } | null;
    if (res.ok && data?.ok) applyPayload(data);
  };

  const proxies = state?.proxies ?? [];
  const streams = state?.streams ?? [];
  const certs = state?.certificates ?? [];
  const capabilities = state?.capabilities ?? {};

  const hasIssuingCerts = useMemo(() => certs.some((c) => c.status === "issuing"), [certs]);
  const hasRunningServicesDeployTask = useMemo(
    () => taskWindows.some((t) => t.kind === "services-deploy" && t.status === "running"),
    [taskWindows],
  );
  const isDeployRunning = deployJob?.status === "running" || hasRunningServicesDeployTask;
  const isVerifyRunning = verifyingHosts || verifyJob?.status === "running";
  const hasActiveBackendTask =
    hasIssuingCerts || deployJob?.status === "running" || verifyJob?.status === "running";

  // 当后端存在证书签发、节点能力检测或配置下发任务时，定时轮询后端最新状态，刷新页面后状态不丢失
  useEffect(() => {
    if (!hasActiveBackendTask) return;
    let active = true;
    const timer = setInterval(() => {
      void fetch("/api/services")
        .then((res) => res.json())
        .then(
          (
            data: {
              ok?: boolean;
              state?: ServicesPublicState;
              httpConfig?: string;
              streamConfig?: string;
              deployJob?: DeployJobState;
              verifyJob?: DeployJobState;
            } | null,
          ) => {
            if (!active || !data?.ok) return;
            applyPayload(data);
          },
        )
        .catch(() => {});
    }, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [hasActiveBackendTask, applyPayload]);

  const certSelectOptions = useMemo(
    () => [
      { value: "__none__", label: "不绑定证书" },
      ...certs.map((c) => ({
        value: c.id,
        label: `${c.name} (${c.domains[0] ?? ""})${c.hasCertFiles ? "" : " · 待签发"}`,
      })),
    ],
    [certs],
  );

  const hostSelectOptions = useMemo(
    () => hosts.map((h) => ({ value: h.id, label: `${h.name} (${h.host})` })),
    [hosts],
  );

  return (
    <div className="flex flex-col gap-6">
      {/* 顶栏标题与一键下发 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight">Nginx 服务管理</h1>
            {state ? (
              <span className="rounded-full bg-slate-900/6 px-2 py-0.5 font-mono text-[11px] opacity-65 dark:bg-white/10">
                v{state.version}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs opacity-65">
            全局统一管理反向代理、TCP/UDP 端口转发与 Node 后端单一签发 SSL 证书，一键推送多台 Nginx
            节点并汇总 SQLite 流量统计。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <GlassButton size="sm" onClick={() => setDefaultSiteDialogOpen(true)}>
            默认站点
          </GlassButton>
          <GlassButton size="sm" onClick={() => setPreviewOpen(true)}>
            预览配置
          </GlassButton>
          <GlassButton size="sm" onClick={() => setHistoryOpen(true)}>
            {state?.lastDeploy ? (
              <span
                className={`inline-block size-1.5 rounded-full ${
                  state.lastDeploy.overallOk ? "bg-emerald-500" : "bg-rose-500"
                }`}
              />
            ) : null}
            下发记录
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={isDeployRunning || selectedHostIds.length === 0}
            onClick={() => void handleDeployAll()}
          >
            {isDeployRunning ? "正在下发…" : `下发配置 (${selectedHostIds.length} 节点)`}
          </GlassButton>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="opacity-70 hover:opacity-100"
          >
            关闭
          </button>
        </div>
      ) : null}

      {notice ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-4 py-3 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-70 hover:opacity-100"
          >
            关闭
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="h-64 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
      ) : (
        <>
          {/* 全局分发目标 Nginx 节点与能力校验 */}
          <GlassCard className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">
                  分发目标 Nginx 节点与环境检测 ({selectedHostIds.length}/{hosts.length})
                </h2>
                <p className="mt-0.5 text-xs opacity-60">
                  勾选需要同步下发相同 Nginx 配置与 SSL 证书的主机节点，并检测 Nginx
                  版本、SSL/HTTP2/Stream 模块及配置状态。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hostsChanged ? (
                  <GlassButton
                    size="sm"
                    disabled={savingHosts || isVerifyRunning}
                    onClick={() => void handleSaveTargetHosts(false)}
                  >
                    {savingHosts ? "保存中…" : "仅保存选择"}
                  </GlassButton>
                ) : null}
                <GlassButton
                  size="sm"
                  material={hostsChanged ? "tinted" : "clear"}
                  className={hostsChanged ? "bg-sky-600 text-white" : undefined}
                  disabled={savingHosts || isVerifyRunning || selectedHostIds.length === 0}
                  onClick={() => void handleSaveTargetHosts(true)}
                >
                  {isVerifyRunning ? "正在检测…" : hostsChanged ? "保存并检测环境" : "检测所选节点"}
                </GlassButton>
              </div>
            </div>

            {hosts.length === 0 ? (
              <p className="text-xs opacity-60">尚未添加主机，请先前往「主机管理」。</p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {hosts.map((host) => {
                  const checked = selectedHostIds.includes(host.id);
                  const cap = capabilities[host.id];
                  return (
                    <div
                      key={host.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleTargetHost(host.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleTargetHost(host.id);
                        }
                      }}
                      className={`flex cursor-pointer items-start justify-between gap-3 rounded-2xl border px-3.5 py-3 text-left transition ${
                        checked
                          ? "border-sky-500/60 bg-sky-500/10 shadow-sm dark:border-sky-400/50 dark:bg-sky-500/15"
                          : "border-slate-900/10 bg-white/50 hover:bg-white/75 dark:border-white/10 dark:bg-white/[0.04]"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-semibold">{host.name}</span>
                          {checked && cap ? (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                cap.ok
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              }`}
                            >
                              {cap.ok ? "环境就绪" : "存在缺项"}
                            </span>
                          ) : checked ? (
                            <span className="rounded-full bg-slate-900/8 px-2 py-0.5 text-[11px] opacity-60 dark:bg-white/10">
                              待检测
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] opacity-60">
                          {host.username}@{host.host}:{host.port}
                        </div>
                        {checked && cap ? (
                          <p
                            className={`mt-1 truncate text-[11px] ${
                              cap.ok ? "opacity-75" : "text-rose-600 dark:text-rose-300"
                            }`}
                            title={
                              cap.warnings.length > 0
                                ? `${cap.message}\n${cap.warnings.join("\n")}`
                                : cap.message
                            }
                          >
                            {cap.message}
                          </p>
                        ) : null}
                      </div>
                      <div
                        className="mt-0.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <GlassCheckbox
                          size="sm"
                          label=""
                          checked={checked}
                          onChange={() => toggleTargetHost(host.id)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>

          {/* 固定左对齐四视图切换 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <GlassTabs
              aria-label="服务管理视图切换"
              size="sm"
              value={tab}
              onValueChange={(v) => setTab(v as ActiveTab)}
              options={[
                { value: "proxies", label: `反向代理 (${proxies.length})` },
                { value: "streams", label: `端口转发 (${streams.length})` },
                { value: "certs", label: `SSL 证书 (${certs.length})` },
                { value: "traffic", label: "流量统计" },
              ]}
            />

            {tab === "proxies" ? (
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-sky-600 text-white"
                onClick={() => openProxyModal()}
              >
                + 添加反向代理
              </GlassButton>
            ) : tab === "streams" ? (
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-sky-600 text-white"
                onClick={() => openStreamModal()}
              >
                + 添加端口转发
              </GlassButton>
            ) : tab === "certs" ? (
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-sky-600 text-white"
                onClick={() => openCertModal()}
              >
                + 添加 / 签发证书
              </GlassButton>
            ) : null}
          </div>

          {/* 视图 1：HTTP(S) 反向代理 */}
          {tab === "proxies" ? (
            <GlassCard className="flex flex-col gap-3 p-5">
              {proxies.length === 0 ? (
                <div className="py-10 text-center text-xs opacity-60">
                  暂无反向代理服务，点击右上角「+ 添加反向代理」配置你的第一个内网服务入口。
                </div>
              ) : (
                <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                  {proxies.map((proxy) => {
                    const cert = certs.find((c) => c.id === proxy.sslCertId);
                    return (
                      <div
                        key={proxy.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold">{proxy.name}</span>
                            <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10.5px] dark:bg-white/10">
                              :{proxy.listenPort}
                            </span>
                            {proxy.sslEnabled ? (
                              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                                HTTPS{cert ? ` · ${cert.name}` : ""}
                              </span>
                            ) : null}
                            {proxy.websocketSupport ? (
                              <span className="rounded-md bg-sky-500/12 px-1.5 py-0.5 font-mono text-[10px] text-sky-700 dark:text-sky-300">
                                WS
                              </span>
                            ) : null}
                            {accessControlBadge(proxy.accessControl) ? (
                              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                                {accessControlBadge(proxy.accessControl)}
                              </span>
                            ) : null}
                            {!proxy.enabled ? (
                              <span className="rounded-full bg-slate-900/10 px-2 py-0.5 text-[10px] opacity-65 dark:bg-white/10">
                                已停用
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs opacity-70">
                            <span>{proxy.domains.join(", ")}</span>
                            <span className="opacity-45">→</span>
                            <span>
                              {proxy.upstreamScheme}://{proxy.upstreamHost}:{proxy.upstreamPort}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <GlassButton size="sm" onClick={() => openProxyModal(proxy)}>
                            编辑
                          </GlassButton>
                          <GlassButton size="sm" onClick={() => void handleToggleProxy(proxy)}>
                            {proxy.enabled ? "停用" : "启用"}
                          </GlassButton>
                          <GlassButton
                            size="sm"
                            className="text-rose-600 dark:text-rose-400"
                            onClick={() => void handleDeleteProxy(proxy)}
                          >
                            删除
                          </GlassButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </GlassCard>
          ) : tab === "streams" ? (
            /* 视图 2：TCP/UDP 端口转发 */
            <GlassCard className="flex flex-col gap-3 p-5">
              {streams.length === 0 ? (
                <div className="py-10 text-center text-xs opacity-60">
                  暂无四层端口转发规则，点击右上角「+ 添加端口转发」配置 TCP / UDP 转发。
                </div>
              ) : (
                <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                  {streams.map((stream) => (
                    <div
                      key={stream.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{stream.name}</span>
                          <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10.5px] uppercase dark:bg-white/10">
                            {stream.protocol === "both" ? "TCP + UDP" : stream.protocol}
                          </span>
                          <span className="font-mono text-xs opacity-75">
                            :{stream.listenPort} → {stream.upstreamHost}:{stream.upstreamPort}
                          </span>
                          {accessControlBadge(stream.accessControl) ? (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                              {accessControlBadge(stream.accessControl)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <GlassButton size="sm" onClick={() => openStreamModal(stream)}>
                          编辑
                        </GlassButton>
                        <GlassButton
                          size="sm"
                          className="text-rose-600 dark:text-rose-400"
                          onClick={() => void handleDeleteStream(stream)}
                        >
                          删除
                        </GlassButton>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>
          ) : tab === "certs" ? (
            /* 视图 3：SSL 证书单一签发与托管 */
            <GlassCard className="flex flex-col gap-3 p-5">
              {certs.length === 0 ? (
                <div className="py-10 text-center text-xs opacity-60">
                  暂无 SSL 证书。点击右上角「+ 添加 / 签发证书」，可一键导入 DDNS-Go
                  凭证由本机后端签发 Let&apos;s Encrypt 证书并推送给所有 Nginx 节点。
                </div>
              ) : (
                <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                  {certs.map((cert) => {
                    const isIssuing = cert.status === "issuing" || issuingCertId === cert.id;
                    return (
                      <div
                        key={cert.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold">{cert.name}</span>
                            <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-white/10">
                              {cert.source === "acme"
                                ? `ACME · ${cert.dnsProvider ? getDnsProviderLabel(cert.dnsProvider) : "DNS-01"}`
                                : "手动证书"}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                isIssuing
                                  ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                                  : cert.status === "valid" && cert.hasCertFiles
                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                    : cert.status === "error"
                                      ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                              }`}
                            >
                              {isIssuing ? (
                                <span className="size-1.5 animate-pulse rounded-full bg-sky-500" />
                              ) : null}
                              {isIssuing
                                ? "签发中…"
                                : cert.status === "valid" && cert.hasCertFiles
                                  ? "有效"
                                  : cert.status === "error"
                                    ? "签发失败"
                                    : "待签发"}
                            </span>
                          </div>
                          <div className="mt-1 font-mono text-xs opacity-70">
                            {cert.domains.join(", ")}
                          </div>
                          {cert.notAfter ? (
                            <div className="mt-0.5 text-[11px] opacity-55">
                              到期时间：{new Date(cert.notAfter).toLocaleDateString("zh-CN")}
                              {(() => {
                                const daysLeft = Math.ceil(
                                  (Date.parse(cert.notAfter) - Date.now()) / (24 * 60 * 60 * 1000),
                                );
                                if (!Number.isFinite(daysLeft)) return "";
                                if (daysLeft <= 0) return "（已过期）";
                                return `（剩余 ${daysLeft} 天）`;
                              })()}
                              {cert.issuer ? ` · ${cert.issuer}` : ""}
                            </div>
                          ) : null}
                          {cert.lastError ? (
                            <div className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-300">
                              {cert.lastError}
                            </div>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          {cert.source === "acme" ? (
                            <div className="flex items-center">
                              <GlassSwitch
                                size="sm"
                                label="7天自动续签"
                                labelSide="left"
                                checked={cert.autoRenew !== false}
                                disabled={isIssuing || togglingAutoRenewId === cert.id}
                                onChange={(checked) => void handleToggleAutoRenew(cert, checked)}
                              />
                            </div>
                          ) : null}

                          <GlassButtonGroup
                            size="sm"
                            material="clear"
                            aria-label={`${cert.name} 证书操作`}
                          >
                            {cert.source === "acme" ? (
                              <GlassButtonGroupItem
                                disabled={isIssuing}
                                className="text-sky-600 dark:text-sky-400"
                                onClick={() => void handleIssueCert(cert)}
                              >
                                {isIssuing ? "签发中…" : cert.hasCertFiles ? "续签" : "立即签发"}
                              </GlassButtonGroupItem>
                            ) : null}
                            {cert.hasCertFiles ? (
                              <GlassButtonGroupItem
                                disabled={isIssuing}
                                onClick={() => handleDownloadCert(cert)}
                              >
                                下载
                              </GlassButtonGroupItem>
                            ) : null}
                            <GlassButtonGroupItem
                              disabled={isIssuing}
                              onClick={() => openCertModal(cert)}
                            >
                              编辑
                            </GlassButtonGroupItem>
                            <GlassButtonGroupSeparator />
                            <GlassButtonGroupItem
                              disabled={isIssuing}
                              className="text-rose-600 dark:text-rose-400"
                              onClick={() => void handleDeleteCert(cert)}
                            >
                              删除
                            </GlassButtonGroupItem>
                          </GlassButtonGroup>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </GlassCard>
          ) : (
            /* 视图 4：流量统计大屏（SQLite 聚合） */
            <TrafficPanel
              proxies={proxies}
              streams={streams}
              hasTargetHosts={selectedHostIds.length > 0}
            />
          )}
        </>
      )}

      {/* 反向代理新增/编辑弹窗 */}
      <ReverseProxyModal
        open={proxyDialogOpen}
        onOpenChange={setProxyDialogOpen}
        editingProxy={editingProxy}
        defaultCertId={state?.certificates[0]?.id ?? ""}
        certSelectOptions={certSelectOptions}
        onSaved={(payload, msg) => {
          applyPayload(payload);
          setError(null);
          setNotice(msg);
        }}
        onError={(msg) => setError(msg)}
      />

      {/* 端口转发新增/编辑弹窗 */}
      <StreamForwardModal
        open={streamDialogOpen}
        onOpenChange={setStreamDialogOpen}
        editingStream={editingStream}
        onSaved={(payload, msg) => {
          applyPayload(payload);
          setError(null);
          setNotice(msg);
        }}
        onError={(msg) => setError(msg)}
      />

      {/* 默认站点设置弹窗 */}
      <DefaultSiteModal
        open={defaultSiteDialogOpen}
        onOpenChange={setDefaultSiteDialogOpen}
        settings={state?.defaultSite}
        certificates={certs}
        onSaved={(payload, msg) => {
          applyPayload(payload);
          setError(null);
          setNotice(msg);
        }}
        onError={(msg) => setError(msg)}
      />

      {/* SSL 证书新增 / ACME 签发 / DDNS-Go 导入弹窗 */}
      <SslCertModal
        open={certDialogOpen}
        onOpenChange={setCertDialogOpen}
        editingCert={editingCert}
        hosts={hosts}
        hostSelectOptions={hostSelectOptions}
        onSaved={(payload, msg) => {
          applyPayload(payload);
          setError(null);
          setNotice(msg);
        }}
        onNotice={(msg) => setNotice(msg)}
        onError={(msg) => setError(msg)}
      />

      {/* 统一预览配置弹窗 */}
      <ConfigPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title="预览配置 · Nginx 服务网关"
        subtitle="以下配置将在下发时统一写入所有勾选节点并校验重载"
        files={[
          {
            id: "hnc-services.conf",
            label: "HTTP 反向代理",
            path: "/etc/nginx/conf.d/hnc-services.conf",
            language: "nginx",
            content: httpConfig,
          },
          {
            id: "hnc-stream.conf",
            label: "TCP/UDP 端口转发",
            path: "/etc/nginx/hnc-stream.conf",
            language: "nginx",
            content: streamConfig,
          },
        ]}
      />

      {/* 统一配置下发记录弹窗 */}
      <DeployHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="配置下发记录 · 服务管理"
        history={
          state?.deployHistory && state.deployHistory.length > 0
            ? state.deployHistory
            : state?.lastDeploy
              ? [
                  {
                    id: "legacy-services-last",
                    module: "services",
                    deployedAt: state.lastDeploy.deployedAt,
                    overallOk: state.lastDeploy.overallOk,
                    summary: state.lastDeploy.overallOk
                      ? "最近一次 Nginx 配置下发成功"
                      : "最近一次 Nginx 配置部分节点失败",
                    nodeResults: state.lastDeploy.results.map((r) => ({
                      hostId: r.hostId,
                      hostName: r.hostName,
                      ok: r.ok,
                      stdout: r.log,
                      error: r.error,
                    })),
                    files: [],
                  } satisfies DeployHistoryEntry,
                ]
              : []
        }
      />

      {/* 下发前配置差分比对弹窗 */}
      <ConfigDiffDialog
        open={deployDiffOpen}
        onOpenChange={setDeployDiffOpen}
        diffEndpoint="/api/services/deploy/diff"
        hostIds={selectedHostIds}
        title="下发前配置差分比对 · 服务管理"
        subtitle="核对各 Nginx 节点即将写入的反代配置、Stream 转发、nginx.conf 及 SSL 证书变更"
        deploying={isDeployRunning}
        onConfirmDeploy={executeDeployAll}
      />
    </div>
  );
}
