"use client";

import { GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DeployJobState } from "@/lib/deploy/deploy-job-manager";
import type { DeployHistoryEntry } from "@/lib/deploy/history-types";
import type {
  ProxyAdblockAction,
  ProxyAdblockPreset,
  ProxyDnsEnhancedMode,
  ProxyDnsHostEntry,
  ProxyGlobalConfig,
  ProxyLogLevel,
  ProxyNameserverPolicyEntry,
  ProxyRuleProviderBehavior,
  ProxyRunMode,
  ProxySubscriptionProvider,
  ProxyTunStack,
  TransparentProxyWorkspaceState,
} from "@/lib/proxy/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { ConfigDiffDialog } from "../components/config-diff-dialog";
import { confirmAction } from "../components/console-feedback";
import { ConfigPreviewDialog } from "../components/config-preview-dialog";
import { DeployHistoryDialog } from "../components/deploy-history-dialog";
import { useTerminalDesktop } from "../terminal-desktop-context";
import { SubscriptionModal } from "./subscription-modal";

type ActiveTab = "subscriptions" | "core" | "enhance" | "rules";

function parseLines(raw: string): string[] {
  return raw
    .split(/[,\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function makeEntryId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2, 12);
}

const FIELD_SELECT_CLASS =
  "w-full gap-1! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!";

const ROW_LABEL_CLASS = "text-[11px] opacity-60";

export function ProxyView() {
  const [hosts, setHosts] = useState<SshHostPublic[]>([]);
  const [state, setState] = useState<TransparentProxyWorkspaceState | null>(null);
  const [configYaml, setConfigYaml] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<ActiveTab>("subscriptions");

  // 节点选择与运维状态
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([]);
  const [savingHosts, setSavingHosts] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [deployJob, setDeployJob] = useState<DeployJobState | null>(null);
  const [verifyJob, setVerifyJob] = useState<DeployJobState | null>(null);
  const lastFinishedJobIdsRef = useRef<Record<string, string | null>>({});
  const [controllingHostId, setControllingHostId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);

  // 配置表单草稿
  const [draft, setDraft] = useState<ProxyGlobalConfig | null>(null);
  const [directDnsText, setDirectDnsText] = useState("");
  const [proxyDnsText, setProxyDnsText] = useState("");
  const [hostIpsText, setHostIpsText] = useState<Record<string, string>>({});
  const [policyServersText, setPolicyServersText] = useState<Record<string, string>>({});
  const [configDirty, setConfigDirty] = useState(false);

  // 订阅弹窗
  const [subDialogOpen, setSubDialogOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<ProxySubscriptionProvider | null>(null);

  // YAML 预览弹窗
  const [previewYamlOpen, setPreviewYamlOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deployDiffOpen, setDeployDiffOpen] = useState(false);

  const { openServicePreview, launchPackageTask, taskWindows } = useTerminalDesktop();

  const applyPayload = useCallback(
    (
      data: {
        state?: TransparentProxyWorkspaceState;
        configYaml?: string;
        deployJob?: DeployJobState;
        verifyJob?: DeployJobState;
      },
      preserveDraft = false,
      options?: { silentFinishNotice?: boolean },
    ) => {
      if (data.state) {
        setState(data.state);
        setSelectedHostIds(data.state.targetHostIds);
        if (!preserveDraft) {
          setDraft(data.state.config);
          setDirectDnsText(data.state.config.directNameservers.join(", "));
          setProxyDnsText(data.state.config.proxyNameservers.join(", "));
          setHostIpsText(
            Object.fromEntries(
              (data.state.config.dnsHostEntries ?? []).map((entry) => [
                entry.id,
                entry.ips.join(", "),
              ]),
            ),
          );
          setPolicyServersText(
            Object.fromEntries(
              (data.state.config.nameserverPolicyEntries ?? []).map((entry) => [
                entry.id,
                entry.servers.join(", "),
              ]),
            ),
          );
          setConfigDirty(false);
        }
      }
      if (typeof data.configYaml === "string") {
        setConfigYaml(data.configYaml);
      }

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
      const [hostsRes, proxyRes] = await Promise.all([
        fetch("/api/ssh/hosts"),
        fetch("/api/proxy"),
      ]);
      const hostsJson = (await hostsRes.json().catch(() => null)) as {
        ok?: boolean;
        hosts?: SshHostPublic[];
      } | null;
      const proxyJson = (await proxyRes.json().catch(() => null)) as {
        ok?: boolean;
        state?: TransparentProxyWorkspaceState;
        configYaml?: string;
        error?: string;
      } | null;

      if (hostsJson?.ok && Array.isArray(hostsJson.hosts)) {
        setHosts(hostsJson.hosts);
      }
      if (proxyJson?.ok && proxyJson.state) {
        applyPayload(proxyJson, false, { silentFinishNotice: true });
      } else if (proxyJson?.error) {
        setError(proxyJson.error);
      }
    } catch {
      setError("加载透明代理配置失败。");
    } finally {
      setLoading(false);
    }
  }, [applyPayload]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const hasRunningProxyDeployTask = useMemo(
    () => taskWindows.some((t) => t.kind === "proxy-deploy" && t.status === "running"),
    [taskWindows],
  );
  const isDeployRunning = deployJob?.status === "running" || hasRunningProxyDeployTask;
  const isVerifyRunning = verifying || verifyJob?.status === "running";
  const hasActiveBackendJob = deployJob?.status === "running" || verifyJob?.status === "running";

  // 后端透明代理下发或环境检测进行中时，定时轮询后端最新状态，刷新页面不丢失进度
  useEffect(() => {
    if (!hasActiveBackendJob) return;
    let active = true;
    const timer = setInterval(() => {
      void fetch("/api/proxy")
        .then((res) => res.json())
        .then(
          (
            data: {
              ok?: boolean;
              state?: TransparentProxyWorkspaceState;
              configYaml?: string;
              deployJob?: DeployJobState;
              verifyJob?: DeployJobState;
            } | null,
          ) => {
            if (!active || !data?.ok) return;
            applyPayload(data, true);
          },
        )
        .catch(() => {});
    }, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [hasActiveBackendJob, applyPayload]);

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

  const updateDraft = (patch: Partial<ProxyGlobalConfig>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setConfigDirty(true);
  };

  const patchHostEntry = (id: string, patch: Partial<ProxyDnsHostEntry>) => {
    if (!draft) return;
    updateDraft({
      dnsHostEntries: (draft.dnsHostEntries ?? []).map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry,
      ),
    });
  };

  const addHostEntry = () => {
    if (!draft) return;
    const id = makeEntryId();
    updateDraft({
      dnsHostEntries: [...(draft.dnsHostEntries ?? []), { id, domain: "", ips: [], enabled: true }],
    });
    setHostIpsText((prev) => ({ ...prev, [id]: "" }));
  };

  const removeHostEntry = (id: string) => {
    if (!draft) return;
    updateDraft({
      dnsHostEntries: (draft.dnsHostEntries ?? []).filter((entry) => entry.id !== id),
    });
    setHostIpsText((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const patchPolicyEntry = (id: string, patch: Partial<ProxyNameserverPolicyEntry>) => {
    if (!draft) return;
    updateDraft({
      nameserverPolicyEntries: (draft.nameserverPolicyEntries ?? []).map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry,
      ),
    });
  };

  const addPolicyEntry = () => {
    if (!draft) return;
    const id = makeEntryId();
    updateDraft({
      nameserverPolicyEntries: [
        ...(draft.nameserverPolicyEntries ?? []),
        { id, matcher: "", servers: [], enabled: true },
      ],
    });
    setPolicyServersText((prev) => ({ ...prev, [id]: "" }));
  };

  const removePolicyEntry = (id: string) => {
    if (!draft) return;
    updateDraft({
      nameserverPolicyEntries: (draft.nameserverPolicyEntries ?? []).filter(
        (entry) => entry.id !== id,
      ),
    });
    setPolicyServersText((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const patchAdblockProvider = (
    id: string,
    patch: Partial<{
      name: string;
      url: string;
      enabled: boolean;
      behavior: ProxyRuleProviderBehavior;
    }>,
  ) => {
    if (!draft) return;
    updateDraft({
      customAdblockProviders: (draft.customAdblockProviders ?? []).map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry,
      ),
    });
  };

  const addAdblockProvider = () => {
    if (!draft) return;
    updateDraft({
      customAdblockProviders: [
        ...(draft.customAdblockProviders ?? []),
        {
          id: makeEntryId(),
          name: "",
          url: "",
          enabled: true,
          behavior: "domain",
          intervalSeconds: 86400,
        },
      ],
    });
  };

  const removeAdblockProvider = (id: string) => {
    if (!draft) return;
    updateDraft({
      customAdblockProviders: (draft.customAdblockProviders ?? []).filter(
        (entry) => entry.id !== id,
      ),
    });
  };

  const handleSaveAndVerifyHosts = async (runVerify: boolean): Promise<boolean> => {
    setError(null);
    setNotice(null);

    if (hostsChanged) {
      setSavingHosts(true);
      try {
        const res = await fetch("/api/proxy", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetHostIds: selectedHostIds }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          state?: TransparentProxyWorkspaceState;
          configYaml?: string;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok) {
          setError(data?.error ?? "保存目标代理节点失败。");
          return false;
        }
        applyPayload(data, configDirty);
        if (!runVerify) {
          setNotice(`已更新透明代理目标节点（共 ${selectedHostIds.length} 台主机）。`);
        }
      } finally {
        setSavingHosts(false);
      }
    }

    if (runVerify && selectedHostIds.length > 0) {
      if (isVerifyRunning) return true;
      setVerifying(true);
      try {
        const res = await fetch("/api/proxy/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hostIds: selectedHostIds }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          alreadyRunning?: boolean;
          state?: TransparentProxyWorkspaceState;
          configYaml?: string;
          deployJob?: DeployJobState;
          verifyJob?: DeployJobState;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok) {
          setError(data?.error ?? "检测透明代理节点环境失败。");
          return false;
        }
        applyPayload(data, configDirty, { silentFinishNotice: true });
        setNotice(
          data.alreadyRunning
            ? "后端正在检测透明代理节点环境，已同步当前进度…"
            : "已启动后台环境检测，正在探测 Mihomo、TUN 与面板状态（刷新页面不中断）…",
        );
      } finally {
        setVerifying(false);
      }
    }
    return true;
  };

  const handleSaveConfig = async (): Promise<boolean> => {
    if (!draft) return false;
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    try {
      const nextDirect = parseLines(directDnsText);
      const nextProxy = parseLines(proxyDnsText);
      const payloadConfig: ProxyGlobalConfig = {
        ...draft,
        directNameservers: nextDirect.length > 0 ? nextDirect : ["223.5.5.5", "119.29.29.29"],
        defaultNameservers: nextDirect.length > 0 ? nextDirect : ["223.5.5.5", "119.29.29.29"],
        proxyNameservers:
          nextProxy.length > 0
            ? nextProxy
            : ["https://dns.cloudflare.com/dns-query", "https://dns.google/dns-query"],
        dnsHostEntries: (draft.dnsHostEntries ?? []).map((entry) => ({
          ...entry,
          ips: parseLines(hostIpsText[entry.id] ?? entry.ips.join(", ")),
        })),
        nameserverPolicyEntries: (draft.nameserverPolicyEntries ?? []).map((entry) => ({
          ...entry,
          servers: parseLines(policyServersText[entry.id] ?? entry.servers.join(", ")),
        })),
      };
      const res = await fetch("/api/proxy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: payloadConfig }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: TransparentProxyWorkspaceState;
        configYaml?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "保存透明代理配置失败。");
        return false;
      }
      applyPayload(data, false);
      setNotice("透明代理配置已保存，点击「一键下发」推送到节点生效。");
      return true;
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDeployAll = async () => {
    if (isDeployRunning) return;
    if (hostsChanged) {
      const ok = await handleSaveAndVerifyHosts(false);
      if (!ok) return;
    }
    if (configDirty) {
      const ok = await handleSaveConfig();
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
      kind: "proxy-deploy",
      hostName: "Mihomo 透明代理",
      title: `下发透明代理配置 (${selectedHostIds.length} 节点)`,
      hostIds: selectedHostIds,
      onFinished: (ok) => {
        void loadAll();
        setNotice(
          ok
            ? "透明代理配置已下发至全部目标节点并成功启动 Mihomo。"
            : "部分节点下发失败，请在任务终端窗口中查看详细日志。",
        );
      },
    });
  };

  const handleControlService = async (hostId: string, action: "start" | "stop" | "restart") => {
    setControllingHostId(hostId);
    setError(null);
    try {
      const res = await fetch("/api/proxy/service", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hostId, action }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: TransparentProxyWorkspaceState;
        configYaml?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "控制 Mihomo 服务失败。");
        return;
      }
      applyPayload(data, configDirty);
    } finally {
      setControllingHostId(null);
    }
  };

  const openVisualPanel = (host: SshHostPublic) => {
    const port = draft?.externalControllerPort ?? state?.config.externalControllerPort ?? 9090;
    const bindHost = draft?.externalControllerBind ?? state?.config.externalControllerBind;
    const secret = draft?.secret ?? state?.config.secret ?? "";
    openServicePreview({
      title: `Mihomo 可视化面板 (Zashboard) · ${host.name}`,
      subtitle: secret
        ? `Node 后端 SSH 隧道同域转发 · 127.0.0.1:${port}/ui/ · Secret: ${secret}`
        : `Node 后端 SSH 隧道同域转发 · 127.0.0.1:${port}/ui/`,
      lanServiceOriginKey: `software:${host.id}:mihomo`,
      lanServiceName: `Mihomo 可视化面板 · ${host.name}`,
      bindHost,
      mode: "ssh",
      hostId: host.id,
      targetHost: "127.0.0.1",
      targetPort: port,
      scheme: "http",
      initialPath: "/ui/",
    });
  };

  // 订阅弹窗操作
  const openSubModal = (sub?: ProxySubscriptionProvider) => {
    setEditingSub(sub ?? null);
    setSubDialogOpen(true);
  };

  const handleToggleSub = async (sub: ProxySubscriptionProvider) => {
    const res = await fetch("/api/proxy/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...sub, enabled: !sub.enabled }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: TransparentProxyWorkspaceState;
      configYaml?: string;
    } | null;
    if (res.ok && data?.ok) applyPayload(data, configDirty);
  };

  const handleDeleteSub = async (sub: ProxySubscriptionProvider) => {
    if (
      !(await confirmAction(`确定删除订阅源「${sub.name}」吗？`, {
        title: "删除订阅源",
        confirmLabel: "删除",
      }))
    )
      return;
    const res = await fetch(`/api/proxy/subscriptions?id=${encodeURIComponent(sub.id)}`, {
      method: "DELETE",
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: TransparentProxyWorkspaceState;
      configYaml?: string;
    } | null;
    if (res.ok && data?.ok) applyPayload(data, configDirty);
  };

  const subscriptions = state?.subscriptions ?? [];
  const capabilities = state?.capabilities ?? {};
  const busy = savingHosts || isVerifyRunning || isDeployRunning || savingConfig;

  return (
    <div className="flex flex-col gap-6">
      {/* 顶栏标题与一键下发 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight">透明代理 (Mihomo)</h1>
            {state ? (
              <span className="rounded-full bg-slate-900/6 px-2 py-0.5 font-mono text-[11px] opacity-65 dark:bg-white/10">
                v{state.version}
              </span>
            ) : null}
            {configDirty ? (
              <span className="text-xs font-medium text-amber-600 dark:text-amber-300">
                有未保存配置
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs opacity-65">
            基于 Mihomo (Clash Meta) 的局域网透明代理服务，支持订阅托管、TUN / DNS
            接管与内置可视化控制面板。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <GlassButton size="sm" onClick={() => setPreviewYamlOpen(true)}>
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
            material={configDirty ? "tinted" : "clear"}
            className={configDirty ? "bg-sky-600 text-white" : undefined}
            disabled={savingConfig || !configDirty}
            onClick={() => void handleSaveConfig()}
          >
            {savingConfig ? "保存中…" : configDirty ? "保存配置" : "已保存"}
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={busy || selectedHostIds.length === 0}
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

      {loading || !draft ? (
        <div className="h-64 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
      ) : (
        <>
          {/* 目标透明代理节点选择、能力校验与可视化面板入口 */}
          <GlassCard className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">
                  透明代理节点与运行状态 ({selectedHostIds.length}/{hosts.length})
                </h2>
                <p className="mt-0.5 text-xs opacity-60">
                  勾选提供透明代理服务的节点，检测 Mihomo 核心、TUN
                  设备与面板状态，并可直接打开可视化控制面板。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hostsChanged ? (
                  <GlassButton
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleSaveAndVerifyHosts(false)}
                  >
                    {savingHosts ? "保存中…" : "仅保存选择"}
                  </GlassButton>
                ) : null}
                <GlassButton
                  size="sm"
                  material={hostsChanged ? "tinted" : "clear"}
                  className={hostsChanged ? "bg-sky-600 text-white" : undefined}
                  disabled={busy || selectedHostIds.length === 0}
                  onClick={() => void handleSaveAndVerifyHosts(true)}
                >
                  {isVerifyRunning ? "正在检测…" : hostsChanged ? "保存并检测环境" : "检测所选节点"}
                </GlassButton>
              </div>
            </div>

            {hosts.length === 0 ? (
              <p className="text-xs opacity-60">尚未添加主机，请先前往「主机管理」。</p>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {hosts.map((host) => {
                  const checked = selectedHostIds.includes(host.id);
                  const cap = capabilities[host.id];
                  const isControlling = controllingHostId === host.id;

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
                      className={`flex cursor-pointer flex-col gap-2.5 rounded-2xl border px-3.5 py-3 text-left transition ${
                        checked
                          ? "border-sky-500/60 bg-sky-500/10 shadow-sm dark:border-sky-400/50 dark:bg-sky-500/15"
                          : "border-slate-900/10 bg-white/50 hover:bg-white/75 dark:border-white/10 dark:bg-white/[0.04]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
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

                      {checked ? (
                        <div
                          className="flex flex-wrap items-center justify-end gap-1.5 border-t border-slate-900/8 pt-2 dark:border-white/10"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          {cap?.mihomoInstalled ? (
                            <GlassButton
                              size="sm"
                              disabled={isControlling}
                              onClick={() =>
                                void handleControlService(
                                  host.id,
                                  cap.serviceActive ? "restart" : "start",
                                )
                              }
                            >
                              {isControlling
                                ? "执行中…"
                                : cap.serviceActive
                                  ? "重启服务"
                                  : "启动服务"}
                            </GlassButton>
                          ) : null}
                          <GlassButton
                            size="sm"
                            material="tinted"
                            className="bg-sky-600 text-white"
                            onClick={() => openVisualPanel(host)}
                          >
                            可视化面板
                          </GlassButton>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>

          {/* 固定左对齐四视图切换 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <GlassTabs
              aria-label="透明代理视图切换"
              size="sm"
              value={tab}
              onValueChange={(v) => setTab(v as ActiveTab)}
              options={[
                { value: "subscriptions", label: `订阅源管理 (${subscriptions.length})` },
                { value: "core", label: "代理与 TUN / DNS 配置" },
                { value: "enhance", label: "去广告与内网解析" },
                { value: "rules", label: "分流规则与高级覆写" },
              ]}
            />
          </div>

          {/* 视图一：订阅源管理 */}
          {tab === "subscriptions" ? (
            <GlassCard className="flex flex-col gap-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">代理订阅源 (Proxy Providers)</h2>
                  <p className="mt-0.5 text-xs opacity-60">
                    添加机场或自建节点订阅链接，Mihomo 将按周期自动拉取节点并进行延迟测速。
                  </p>
                </div>
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-sky-600 text-white"
                  onClick={() => openSubModal()}
                >
                  + 添加订阅源
                </GlassButton>
              </div>

              {subscriptions.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-900/15 p-10 text-center text-xs opacity-60 dark:border-white/15">
                  暂无订阅源，点击右上角「+ 添加订阅源」接入代理节点。
                </div>
              ) : (
                <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                  {subscriptions.map((sub) => (
                    <div
                      key={sub.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{sub.name}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              sub.enabled
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "bg-slate-900/8 opacity-60 dark:bg-white/10"
                            }`}
                          >
                            {sub.enabled ? "已启用" : "已停用"}
                          </span>
                          <span className="font-mono text-[11px] opacity-55">
                            更新周期 {sub.intervalSeconds}s
                          </span>
                        </div>
                        <p className="mt-0.5 truncate font-mono text-xs opacity-65" title={sub.url}>
                          {sub.url}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <GlassButton size="sm" onClick={() => void handleToggleSub(sub)}>
                          {sub.enabled ? "停用" : "启用"}
                        </GlassButton>
                        <GlassButton size="sm" onClick={() => openSubModal(sub)}>
                          编辑
                        </GlassButton>
                        <GlassButton
                          size="sm"
                          className="text-rose-600 dark:text-rose-400"
                          onClick={() => void handleDeleteSub(sub)}
                        >
                          删除
                        </GlassButton>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>
          ) : null}

          {/* 视图二：代理与 TUN / DNS 配置 */}
          {tab === "core" ? (
            <GlassCard className="flex flex-col gap-5 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">Mihomo 核心、TUN 透明接管与 DNS 参数</h2>
                  <p className="mt-0.5 text-xs opacity-60">
                    配置运行模式、TUN 虚拟网卡栈、内置 DNS 解析及可视化控制面板端口与密钥。
                  </p>
                </div>
              </div>

              {/* 基础参数 */}
              <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/45 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <h3 className="text-xs font-semibold opacity-75">基础运行参数</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <GlassSelect
                    label="代理模式"
                    className="w-full gap-1! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
                    value={draft.mode}
                    onValueChange={(v) => {
                      if (v) updateDraft({ mode: v as ProxyRunMode });
                    }}
                    options={[
                      { value: "rule", label: "规则分流" },
                      { value: "global", label: "全局" },
                      { value: "direct", label: "直连" },
                    ]}
                  />
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs opacity-65">混合代理端口 (HTTP/SOCKS5)</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={String(draft.mixedPort)}
                      onValueChange={(v) => updateDraft({ mixedPort: Number(v) || 7890 })}
                    />
                  </div>
                  <GlassSelect
                    label="日志级别"
                    className="w-full gap-1! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
                    value={draft.logLevel}
                    onValueChange={(v) => {
                      if (v) updateDraft({ logLevel: v as ProxyLogLevel });
                    }}
                    options={[
                      { value: "info", label: "Info" },
                      { value: "warning", label: "Warn" },
                      { value: "error", label: "Error" },
                    ]}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-5 pt-1">
                  <GlassCheckbox
                    size="sm"
                    checked={draft.allowLan}
                    onChange={(v) => updateDraft({ allowLan: v })}
                    label="允许局域网设备连接混合端口"
                  />
                  <GlassCheckbox
                    size="sm"
                    checked={draft.ipv6}
                    onChange={(v) => updateDraft({ ipv6: v })}
                    label="启用 IPv6 支持"
                  />
                </div>
              </div>

              {/* TUN 透明代理参数 */}
              <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/45 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold opacity-75">TUN 透明流量接管</h3>
                  <GlassCheckbox
                    size="sm"
                    checked={draft.tunEnabled}
                    onChange={(v) => updateDraft({ tunEnabled: v })}
                    label="启用 TUN 模式"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <GlassSelect
                    label="网络协议栈 (Stack)"
                    className="w-full gap-1! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
                    value={draft.tunStack}
                    onValueChange={(v) => {
                      if (v) updateDraft({ tunStack: v as ProxyTunStack });
                    }}
                    options={[
                      { value: "mixed", label: "Mixed（推荐）" },
                      { value: "system", label: "System" },
                      { value: "gvisor", label: "gVisor" },
                    ]}
                  />
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs opacity-65">TUN 虚拟网卡名称</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={draft.tunDevice}
                      onValueChange={(v) => updateDraft({ tunDevice: v })}
                      placeholder="Mihomo"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-5 pt-1">
                  <GlassCheckbox
                    size="sm"
                    checked={draft.autoRoute}
                    onChange={(v) => updateDraft({ autoRoute: v })}
                    label="自动配置全局路由 (auto-route)"
                  />
                  <GlassCheckbox
                    size="sm"
                    checked={draft.autoDetectInterface}
                    onChange={(v) => updateDraft({ autoDetectInterface: v })}
                    label="自动识别出口网卡"
                  />
                  <GlassCheckbox
                    size="sm"
                    checked={draft.strictRoute}
                    onChange={(v) => updateDraft({ strictRoute: v })}
                    label="严格路由防泄露 (strict-route，开启可能阻断 IPv6 入站)"
                  />
                </div>
              </div>

              {/* 内置 DNS 参数 */}
              <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/45 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold opacity-75">内置 DNS 解析服务</h3>
                  <GlassCheckbox
                    size="sm"
                    checked={draft.dnsEnabled}
                    onChange={(v) => updateDraft({ dnsEnabled: v })}
                    label="启用内置 DNS"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs opacity-65">DNS 监听端口</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={String(draft.dnsListenPort)}
                      onValueChange={(v) => updateDraft({ dnsListenPort: Number(v) || 53 })}
                    />
                  </div>
                  <GlassSelect
                    label="DNS 增强模式"
                    className="w-full gap-1! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
                    value={draft.dnsEnhancedMode}
                    onValueChange={(v) => {
                      if (v) updateDraft({ dnsEnhancedMode: v as ProxyDnsEnhancedMode });
                    }}
                    options={[
                      { value: "fake-ip", label: "Fake-IP（推荐）" },
                      { value: "redir-host", label: "Redir-Host" },
                    ]}
                  />
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs opacity-65">Fake-IP 网段</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={draft.fakeIpRange}
                      onValueChange={(v) => updateDraft({ fakeIpRange: v })}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1 sm:col-span-3 md:col-span-1">
                    <span className="text-xs opacity-65">国内直连 DNS（逗号分隔）</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={directDnsText}
                      onValueChange={(v) => {
                        setDirectDnsText(v);
                        setConfigDirty(true);
                      }}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1 sm:col-span-3 md:col-span-2">
                    <span className="text-xs opacity-65">海外加密上游 DNS（逗号分隔）</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={proxyDnsText}
                      onValueChange={(v) => {
                        setProxyDnsText(v);
                        setConfigDirty(true);
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* 可视化控制面板 & External Controller */}
              <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/45 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <h3 className="text-xs font-semibold opacity-75">
                  可视化控制面板 · Zashboard (External Controller)
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs opacity-65">控制器监听地址</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full! font-mono"
                      value={draft.externalControllerBind}
                      onValueChange={(v) => updateDraft({ externalControllerBind: v })}
                      placeholder="0.0.0.0"
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs opacity-65">控制器端口</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={String(draft.externalControllerPort)}
                      onValueChange={(v) =>
                        updateDraft({ externalControllerPort: Number(v) || 9090 })
                      }
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs opacity-65">访问密钥 (Secret)</span>
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-full!"
                      value={draft.secret}
                      onValueChange={(v) => updateDraft({ secret: v })}
                      placeholder="留空表示无密钥"
                    />
                  </div>
                </div>
              </div>
            </GlassCard>
          ) : null}

          {/* 视图三：分流规则与高级覆写 */}
          {/* 视图三：去广告与自定义内网域名解析 */}
          {tab === "enhance" ? (
            <div className="flex flex-col gap-4">
              <GlassCard className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold">去广告规则集</h2>
                    <p className="mt-0.5 text-xs opacity-60">
                      以 Mihomo rule-providers
                      下发广告域名集，命中后拒绝解析与连接；优先级低于「分流规则」中的自定义规则，可用其放行白名单域名。
                    </p>
                  </div>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="bg-sky-600 text-white"
                    disabled={savingConfig || !configDirty}
                    onClick={() => void handleSaveConfig()}
                  >
                    {savingConfig ? "保存中…" : "保存配置"}
                  </GlassButton>
                </div>

                <GlassCheckbox
                  size="sm"
                  checked={draft.adblockEnabled}
                  onChange={(v) => updateDraft({ adblockEnabled: v })}
                  label="启用去广告（下发内置规则集与已勾选的自定义规则集）"
                />

                {draft.adblockEnabled ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <GlassSelect
                      label="内置规则集"
                      className={FIELD_SELECT_CLASS}
                      value={draft.adblockPreset}
                      onValueChange={(v) => {
                        if (v) updateDraft({ adblockPreset: v as ProxyAdblockPreset });
                      }}
                      options={[
                        { value: "antiad", label: "Anti-AD（域名集，约 10 万条）" },
                        { value: "blackmatrix7", label: "blackmatrix7 AdvertisingLite" },
                      ]}
                    />
                    <GlassSelect
                      label="命中动作"
                      className={FIELD_SELECT_CLASS}
                      value={draft.adblockAction}
                      onValueChange={(v) => {
                        if (v) updateDraft({ adblockAction: v as ProxyAdblockAction });
                      }}
                      options={[
                        { value: "REJECT", label: "REJECT（拒绝并返回错误）" },
                        { value: "REJECT-DROP", label: "REJECT-DROP（静默丢弃）" },
                      ]}
                    />
                  </div>
                ) : null}

                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs opacity-65">
                      自定义规则集（Clash 规则集链接，格式 yaml）
                    </span>
                    <GlassButton size="sm" onClick={addAdblockProvider}>
                      添加规则集
                    </GlassButton>
                  </div>
                  {(draft.customAdblockProviders ?? []).length === 0 ? (
                    <p className="text-xs opacity-50">暂无自定义规则集。</p>
                  ) : (
                    (draft.customAdblockProviders ?? []).map((provider) => (
                      <div
                        key={provider.id}
                        className="flex flex-wrap items-end gap-2.5 rounded-2xl border border-slate-900/10 bg-white/45 p-3 dark:border-white/10 dark:bg-white/[0.03]"
                      >
                        <div className="flex min-w-[8rem] flex-1 flex-col gap-1">
                          <span className={ROW_LABEL_CLASS}>名称</span>
                          <GlassInput
                            size="sm"
                            clearable={false}
                            className="w-full!"
                            value={provider.name}
                            onValueChange={(v) => patchAdblockProvider(provider.id, { name: v })}
                            placeholder="my-ads"
                          />
                        </div>
                        <div className="flex min-w-[16rem] flex-[2] flex-col gap-1">
                          <span className={ROW_LABEL_CLASS}>规则集 URL</span>
                          <GlassInput
                            size="sm"
                            clearable={false}
                            className="w-full!"
                            value={provider.url}
                            onValueChange={(v) => patchAdblockProvider(provider.id, { url: v })}
                            placeholder="https://example.com/rules.yaml"
                          />
                        </div>
                        <div className="w-[9rem]">
                          <GlassSelect
                            label="匹配类型"
                            className={FIELD_SELECT_CLASS}
                            value={provider.behavior}
                            onValueChange={(v) => {
                              if (v)
                                patchAdblockProvider(provider.id, {
                                  behavior: v as ProxyRuleProviderBehavior,
                                });
                            }}
                            options={[
                              { value: "domain", label: "domain" },
                              { value: "ipcidr", label: "ipcidr" },
                              { value: "classical", label: "classical" },
                            ]}
                          />
                        </div>
                        <GlassCheckbox
                          size="sm"
                          label="启用"
                          checked={provider.enabled}
                          onChange={(v) => patchAdblockProvider(provider.id, { enabled: v })}
                        />
                        <GlassButton
                          size="sm"
                          className="text-rose-600 dark:text-rose-400"
                          onClick={() => removeAdblockProvider(provider.id)}
                        >
                          删除
                        </GlassButton>
                      </div>
                    ))
                  )}
                </div>
              </GlassCard>

              <GlassCard className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold">内网域名静态解析 (hosts)</h2>
                    <p className="mt-0.5 text-xs opacity-60">
                      将域名直接解析到指定内网 IP，写入 Mihomo hosts 段并自动加入
                      fake-ip-filter，返回真实地址。
                    </p>
                  </div>
                  <GlassButton size="sm" onClick={addHostEntry}>
                    添加条目
                  </GlassButton>
                </div>

                {(draft.dnsHostEntries ?? []).length === 0 ? (
                  <p className="text-xs opacity-50">
                    暂无静态解析条目，例如{" "}
                    <span className="font-mono">nas.home.lan → 192.168.1.10</span>。
                  </p>
                ) : (
                  (draft.dnsHostEntries ?? []).map((entry) => (
                    <div
                      key={entry.id}
                      className="flex flex-wrap items-end gap-2.5 rounded-2xl border border-slate-900/10 bg-white/45 p-3 dark:border-white/10 dark:bg-white/[0.03]"
                    >
                      <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
                        <span className={ROW_LABEL_CLASS}>域名（支持通配，如 *.home.lan）</span>
                        <GlassInput
                          size="sm"
                          clearable={false}
                          className="w-full!"
                          value={entry.domain}
                          onValueChange={(v) => patchHostEntry(entry.id, { domain: v })}
                          placeholder="nas.home.lan"
                        />
                      </div>
                      <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
                        <span className={ROW_LABEL_CLASS}>IP 地址（多个用逗号分隔）</span>
                        <GlassInput
                          size="sm"
                          clearable={false}
                          className="w-full!"
                          value={hostIpsText[entry.id] ?? entry.ips.join(", ")}
                          onValueChange={(v) =>
                            setHostIpsText((prev) => ({ ...prev, [entry.id]: v }))
                          }
                          placeholder="192.168.1.10"
                        />
                      </div>
                      <GlassCheckbox
                        size="sm"
                        label="启用"
                        checked={entry.enabled}
                        onChange={(v) => patchHostEntry(entry.id, { enabled: v })}
                      />
                      <GlassButton
                        size="sm"
                        className="text-rose-600 dark:text-rose-400"
                        onClick={() => removeHostEntry(entry.id)}
                      >
                        删除
                      </GlassButton>
                    </div>
                  ))
                )}
              </GlassCard>

              <GlassCard className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold">按域名指定内网 DNS</h2>
                    <p className="mt-0.5 text-xs opacity-60">
                      命中域名交给内网 DNS 服务器解析（nameserver-policy），适合 AD
                      域、软路由等统一解析场景。
                    </p>
                  </div>
                  <GlassButton size="sm" onClick={addPolicyEntry}>
                    添加条目
                  </GlassButton>
                </div>

                {(draft.nameserverPolicyEntries ?? []).length === 0 ? (
                  <p className="text-xs opacity-50">
                    暂无条目，例如 <span className="font-mono">+.corp.internal → 192.168.1.53</span>
                    。
                  </p>
                ) : (
                  (draft.nameserverPolicyEntries ?? []).map((entry) => (
                    <div
                      key={entry.id}
                      className="flex flex-wrap items-end gap-2.5 rounded-2xl border border-slate-900/10 bg-white/45 p-3 dark:border-white/10 dark:bg-white/[0.03]"
                    >
                      <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
                        <span className={ROW_LABEL_CLASS}>
                          域名匹配（支持 +. 通配、geosite:xxx、rule-set:xxx）
                        </span>
                        <GlassInput
                          size="sm"
                          clearable={false}
                          className="w-full!"
                          value={entry.matcher}
                          onValueChange={(v) => patchPolicyEntry(entry.id, { matcher: v })}
                          placeholder="+.corp.internal"
                        />
                      </div>
                      <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
                        <span className={ROW_LABEL_CLASS}>DNS 服务器（多个用逗号分隔）</span>
                        <GlassInput
                          size="sm"
                          clearable={false}
                          className="w-full!"
                          value={policyServersText[entry.id] ?? entry.servers.join(", ")}
                          onValueChange={(v) =>
                            setPolicyServersText((prev) => ({ ...prev, [entry.id]: v }))
                          }
                          placeholder="192.168.1.53"
                        />
                      </div>
                      <GlassCheckbox
                        size="sm"
                        label="启用"
                        checked={entry.enabled}
                        onChange={(v) => patchPolicyEntry(entry.id, { enabled: v })}
                      />
                      <GlassButton
                        size="sm"
                        className="text-rose-600 dark:text-rose-400"
                        onClick={() => removePolicyEntry(entry.id)}
                      >
                        删除
                      </GlassButton>
                    </div>
                  ))
                )}
              </GlassCard>
            </div>
          ) : null}

          {tab === "rules" ? (
            <GlassCard className="flex flex-col gap-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">自定义分流规则与高级 YAML 覆写</h2>
                  <p className="mt-0.5 text-xs opacity-60">
                    自定义规则会插入到内置局域网/国内直连规则之前，优先匹配。
                  </p>
                </div>
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-sky-600 text-white"
                  disabled={savingConfig || !configDirty}
                  onClick={() => void handleSaveConfig()}
                >
                  {savingConfig ? "保存中…" : "保存配置"}
                </GlassButton>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs opacity-65">
                  自定义前置规则（每行一条，支持 DOMAIN-SUFFIX / IP-CIDR 等标准语法）
                </span>
                <textarea
                  rows={6}
                  value={draft.customRulesText}
                  onChange={(e) => updateDraft({ customRulesText: e.target.value })}
                  placeholder={
                    "DOMAIN-SUFFIX,openai.com,🚀 节点选择\nDOMAIN-SUFFIX,home.local,DIRECT"
                  }
                  className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-3 font-mono text-xs outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
                />
              </div>

              <div className="space-y-2.5 rounded-2xl border border-slate-900/10 bg-white/45 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <GlassCheckbox
                  size="sm"
                  checked={draft.rawYamlOverrideEnabled}
                  onChange={(v) => updateDraft({ rawYamlOverrideEnabled: v })}
                  label="启用完整 YAML 覆写模式（勾选后将直接下发下方完整配置，忽略表单生成项）"
                />
                {draft.rawYamlOverrideEnabled ? (
                  <textarea
                    rows={12}
                    value={draft.rawYamlOverride}
                    onChange={(e) => updateDraft({ rawYamlOverride: e.target.value })}
                    placeholder="粘贴完整的 Mihomo config.yaml 内容..."
                    className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-3 font-mono text-xs outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
                  />
                ) : null}
              </div>
            </GlassCard>
          ) : null}
        </>
      )}

      {/* 添加/编辑订阅源弹窗 */}
      <SubscriptionModal
        open={subDialogOpen}
        onOpenChange={setSubDialogOpen}
        editingSub={editingSub}
        onSaved={(payload, msg) => {
          applyPayload(payload, configDirty);
          setError(null);
          setNotice(msg);
        }}
        onError={(msg) => setError(msg)}
      />

      {/* 统一预览配置弹窗 */}
      <ConfigPreviewDialog
        open={previewYamlOpen}
        onOpenChange={setPreviewYamlOpen}
        title="预览配置 · Mihomo 透明代理"
        subtitle="下发前可检查生成的完整透明代理 YAML 配置"
        files={[
          {
            id: "mihomo-config.yaml",
            label: "Mihomo 主配置",
            path: "/etc/mihomo/config.yaml",
            language: "yaml",
            content: configYaml,
          },
        ]}
      />

      {/* 统一配置下发记录弹窗 */}
      <DeployHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="配置下发记录 · 透明代理"
        history={
          state?.deployHistory && state.deployHistory.length > 0
            ? state.deployHistory
            : state?.lastDeploy
              ? [
                  {
                    id: "legacy-proxy-last",
                    module: "proxy",
                    deployedAt: state.lastDeploy.deployedAt,
                    overallOk: state.lastDeploy.overallOk,
                    summary: state.lastDeploy.overallOk
                      ? "最近一次透明代理配置下发成功"
                      : "最近一次透明代理配置部分节点失败",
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
        diffEndpoint="/api/proxy/deploy/diff"
        hostIds={selectedHostIds}
        title="下发前配置差分比对 · 透明代理"
        subtitle="核对各节点即将写入的 Mihomo 配置、内核转发参数与服务单元变更"
        deploying={isDeployRunning}
        onConfirmDeploy={executeDeployAll}
      />
    </div>
  );
}
