"use client";

import { GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DeployJobState } from "@/lib/deploy/deploy-job-manager";
import type { ConfigFileSnapshot, DeployHistoryEntry } from "@/lib/deploy/history-types";
import type { MeshRoamingHubPreview } from "@/lib/mesh/config-builder";
import { usesDedicatedRoamingInterface } from "@/lib/mesh/client-link";
import { endpointTypeLabel, tryParseMeshEndpoint } from "@/lib/mesh/endpoint";
import type {
  MeshClientConfig,
  MeshClientLinkMode,
  MeshClientRouteMode,
  MeshGlobalConfig,
  MeshNodeConfig,
  MeshRoamingConfig,
  MeshRouterRouteHint,
  MeshWorkspaceState,
} from "@/lib/mesh/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { ConfigDiffDialog } from "../components/config-diff-dialog";
import { confirmAction } from "../components/console-feedback";
import { ConfigPreviewDialog } from "../components/config-preview-dialog";
import { DeployHistoryDialog } from "../components/deploy-history-dialog";
import { useTerminalDesktop } from "../terminal-desktop-context";
import { ClientQrDialog } from "./client-qr-dialog";
import { MeshConnectivityDialog } from "./connectivity-dialog";

function shortKey(pubKey: string): string {
  if (!pubKey || pubKey.length <= 16) return pubKey;
  return `${pubKey.slice(0, 10)}…${pubKey.slice(-6)}`;
}

export function MeshView() {
  const [hosts, setHosts] = useState<SshHostPublic[]>([]);
  const [workspace, setWorkspace] = useState<MeshWorkspaceState | null>(null);
  const [nodeConfigs, setNodeConfigs] = useState<Record<string, string>>({});
  const [roamingHubConfig, setRoamingHubConfig] = useState<MeshRoamingHubPreview | null>(null);
  const [routeHints, setRouteHints] = useState<MeshRouterRouteHint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 顶部设备选择与环境检测
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([]);
  const [syncingNodes, setSyncingNodes] = useState(false);
  const [verifying, setVerifying] = useState(false);

  // 核心配置视图切换：Mesh 组网配置 / 漫游接入配置
  const [configTab, setConfigTab] = useState<"mesh" | "roaming">("mesh");

  // 核心参数草稿（全局参数 + 漫游服务参数 + 各节点配置）
  const [draftGlobal, setDraftGlobal] = useState<MeshGlobalConfig | null>(null);
  const [draftRoaming, setDraftRoaming] = useState<MeshRoamingConfig | null>(null);
  const [draftNodes, setDraftNodes] = useState<MeshNodeConfig[]>([]);
  const [dirty, setDirty] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [rotatingHostId, setRotatingHostId] = useState<string | null>(null);

  // 漫游客户端表单 & 二维码弹窗
  const [newClientName, setNewClientName] = useState("");
  const [newClientIp, setNewClientIp] = useState("");
  const [newClientDns, setNewClientDns] = useState("223.5.5.5");
  const [newClientRouteMode, setNewClientRouteMode] = useState<MeshClientRouteMode>("lan");
  const [newClientLinkMode, setNewClientLinkMode] = useState<MeshClientLinkMode>("relay");
  const [newClientPsk, setNewClientPsk] = useState(false);
  const [savingClient, setSavingClient] = useState(false);
  const [qrClient, setQrClient] = useState<MeshClientConfig | null>(null);

  // 配置预览弹窗、下发差分确认与互联测试弹窗
  const [previewOpen, setPreviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deployDiffOpen, setDeployDiffOpen] = useState(false);
  const [connectivityOpen, setConnectivityOpen] = useState(false);
  const [deployJob, setDeployJob] = useState<DeployJobState | null>(null);
  const [verifyJob, setVerifyJob] = useState<DeployJobState | null>(null);
  const [testJob, setTestJob] = useState<DeployJobState | null>(null);
  const lastFinishedJobIdsRef = useRef<Record<string, string | null>>({});
  const { launchPackageTask, taskWindows } = useTerminalDesktop();
  const [testing, setTesting] = useState(false);

  const applyServerWorkspace = useCallback(
    (
      nextState: MeshWorkspaceState,
      nextNodeConfigs?: Record<string, string>,
      nextRouteHints?: MeshRouterRouteHint[],
      preserveDirtyDraft = false,
      nextRoamingHubConfig?: MeshRoamingHubPreview | null,
    ) => {
      setWorkspace(nextState);
      if (nextNodeConfigs) setNodeConfigs(nextNodeConfigs);
      if (nextRoamingHubConfig !== undefined) setRoamingHubConfig(nextRoamingHubConfig);
      if (nextRouteHints) setRouteHints(nextRouteHints);
      setSelectedHostIds(nextState.nodes.map((n) => n.hostId));
      if (!preserveDirtyDraft) {
        setDraftGlobal(nextState.global ?? null);
        setDraftRoaming(
          nextState.roaming ?? {
            enabled: true,
            interfaceName: "wg-roam",
            roamingCidr: "10.20.0.0/24",
            hubAddress: "10.20.0.1",
            listenPort: 51821,
            endpoint: "",
            mtu: 1380,
            persistentKeepalive: 25,
            defaultDns: "223.5.5.5",
          },
        );
        setDraftNodes(Array.isArray(nextState.nodes) ? nextState.nodes : []);
        setDirty(false);
      }
    },
    [],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [hostsRes, meshRes] = await Promise.all([fetch("/api/ssh/hosts"), fetch("/api/mesh")]);
      const hostsJson = (await hostsRes.json().catch(() => null)) as {
        ok?: boolean;
        hosts?: SshHostPublic[];
      } | null;
      const meshJson = (await meshRes.json().catch(() => null)) as {
        ok?: boolean;
        state?: MeshWorkspaceState;
        nodeConfigs?: Record<string, string>;
        roamingHubConfig?: MeshRoamingHubPreview | null;
        routeHints?: MeshRouterRouteHint[];
        deployJob?: DeployJobState;
        verifyJob?: DeployJobState;
        testJob?: DeployJobState;
        error?: string;
      } | null;

      if (hostsJson?.ok && Array.isArray(hostsJson.hosts)) {
        setHosts(hostsJson.hosts);
      }
      if (meshJson?.ok && meshJson.state) {
        if (meshJson.deployJob) {
          setDeployJob(meshJson.deployJob);
          if (meshJson.deployJob.status !== "running" && meshJson.deployJob.jobId) {
            lastFinishedJobIdsRef.current.deploy = meshJson.deployJob.jobId;
          }
        }
        if (meshJson.verifyJob) {
          setVerifyJob(meshJson.verifyJob);
          if (meshJson.verifyJob.status !== "running" && meshJson.verifyJob.jobId) {
            lastFinishedJobIdsRef.current.verify = meshJson.verifyJob.jobId;
          }
        }
        if (meshJson.testJob) {
          setTestJob(meshJson.testJob);
          if (meshJson.testJob.status !== "running" && meshJson.testJob.jobId) {
            lastFinishedJobIdsRef.current.test = meshJson.testJob.jobId;
          }
        }
        applyServerWorkspace(
          meshJson.state,
          meshJson.nodeConfigs,
          meshJson.routeHints,
          false,
          meshJson.roamingHubConfig,
        );
      } else if (meshJson?.error) {
        setError(meshJson.error);
      }
    } catch {
      setError("加载组网配置失败，请检查网络连接。");
    } finally {
      setLoading(false);
    }
  }, [applyServerWorkspace]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const hasRunningMeshDeployTask = useMemo(
    () => taskWindows.some((t) => t.kind === "mesh-deploy" && t.status === "running"),
    [taskWindows],
  );
  const isDeployRunning = deployJob?.status === "running" || hasRunningMeshDeployTask;
  const isVerifyRunning = verifying || verifyJob?.status === "running";
  const isTestRunning = testing || testJob?.status === "running";
  const hasAnyBackendJobRunning =
    deployJob?.status === "running" ||
    verifyJob?.status === "running" ||
    testJob?.status === "running";

  // 后端组网任务（下发 / 能力检测 / 互联测试）进行中时自动轮询同步真实状态，页面刷新后同样保持状态不重复触发
  useEffect(() => {
    if (!hasAnyBackendJobRunning) return;
    let active = true;
    const timer = setInterval(() => {
      void fetch("/api/mesh")
        .then((res) => res.json())
        .then(
          (
            meshJson: {
              ok?: boolean;
              state?: MeshWorkspaceState;
              nodeConfigs?: Record<string, string>;
              roamingHubConfig?: MeshRoamingHubPreview | null;
              routeHints?: MeshRouterRouteHint[];
              deployJob?: DeployJobState;
              verifyJob?: DeployJobState;
              testJob?: DeployJobState;
            } | null,
          ) => {
            if (!active || !meshJson?.ok) return;
            if (meshJson.state) {
              applyServerWorkspace(
                meshJson.state,
                meshJson.nodeConfigs,
                meshJson.routeHints,
                true,
                meshJson.roamingHubConfig,
              );
            }
            const handleJobFinish = (key: string, job?: DeployJobState) => {
              if (!job) return;
              if (
                job.status !== "running" &&
                job.jobId &&
                lastFinishedJobIdsRef.current[key] !== job.jobId
              ) {
                lastFinishedJobIdsRef.current[key] = job.jobId;
                if (job.error) setError(job.error);
                else if (job.summary) setNotice(job.summary);
              }
            };
            if (meshJson.deployJob) {
              setDeployJob(meshJson.deployJob);
              handleJobFinish("deploy", meshJson.deployJob);
            }
            if (meshJson.verifyJob) {
              setVerifyJob(meshJson.verifyJob);
              handleJobFinish("verify", meshJson.verifyJob);
            }
            if (meshJson.testJob) {
              setTestJob(meshJson.testJob);
              handleJobFinish("test", meshJson.testJob);
            }
          },
        )
        .catch(() => {});
    }, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [hasAnyBackendJobRunning, applyServerWorkspace]);

  const hostsById = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);

  const savedNodeIdsKey = useMemo(
    () =>
      (workspace?.nodes ?? [])
        .map((n) => n.hostId)
        .toSorted()
        .join(","),
    [workspace?.nodes],
  );
  const selectedIdsKey = useMemo(
    () => [...selectedHostIds].toSorted().join(","),
    [selectedHostIds],
  );
  const selectionChanged = selectedIdsKey !== savedNodeIdsKey;

  /** 勾选/取消勾选主机 */
  const toggleHostSelection = (hostId: string) => {
    setSelectedHostIds((prev) =>
      prev.includes(hostId) ? prev.filter((id) => id !== hostId) : [...prev, hostId],
    );
  };

  /** 同步选定设备，并可选立刻执行环境检测 */
  const handleApplySelectionAndVerify = async (runVerify: boolean) => {
    setSyncingNodes(true);
    setError(null);
    setNotice(null);
    try {
      if (selectionChanged) {
        const res = await fetch("/api/mesh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync-nodes", hostIds: selectedHostIds }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          state?: MeshWorkspaceState;
          nodeConfigs?: Record<string, string>;
          routeHints?: MeshRouterRouteHint[];
          error?: string;
        } | null;
        if (!res.ok || !data?.ok || !data.state) {
          setError(data?.error ?? "更新组网设备列表失败。");
          return;
        }
        applyServerWorkspace(data.state, data.nodeConfigs, data.routeHints);
      }

      if (runVerify) {
        if (selectedHostIds.length === 0) {
          setError("请至少勾选一台 SSH 主机加入组网。");
          return;
        }
        setVerifying(true);
        const verifyRes = await fetch("/api/mesh/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hostIds: selectedHostIds }),
        });
        const verifyData = (await verifyRes.json().catch(() => null)) as {
          ok?: boolean;
          alreadyRunning?: boolean;
          state?: MeshWorkspaceState;
          nodeConfigs?: Record<string, string>;
          roamingHubConfig?: MeshRoamingHubPreview | null;
          routeHints?: MeshRouterRouteHint[];
          verifyJob?: DeployJobState;
          error?: string;
        } | null;
        if (!verifyRes.ok || !verifyData?.ok || !verifyData.state) {
          setError(verifyData?.error ?? "设备能力检测失败。");
          return;
        }
        if (verifyData.verifyJob) setVerifyJob(verifyData.verifyJob);
        applyServerWorkspace(
          verifyData.state,
          verifyData.nodeConfigs,
          verifyData.routeHints,
          false,
          verifyData.roamingHubConfig,
        );
        setNotice(
          verifyData.alreadyRunning
            ? "后端正在检测节点能力，已同步当前进度…"
            : "已启动后台环境检测，正在探测各节点 WireGuard 与网卡状态（刷新页面不中断）…",
        );
      } else {
        setNotice(`已更新组网设备（共 ${selectedHostIds.length} 台）。`);
      }
    } catch {
      setError("操作失败，请检查网络连接。");
    } finally {
      setSyncingNodes(false);
      setVerifying(false);
    }
  };

  const updateGlobalField = <K extends keyof MeshGlobalConfig>(
    key: K,
    value: MeshGlobalConfig[K],
  ) => {
    setDraftGlobal((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  };

  const updateRoamingField = <K extends keyof MeshRoamingConfig>(
    key: K,
    value: MeshRoamingConfig[K],
  ) => {
    setDraftRoaming((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  };

  const updateNodeField = <K extends keyof MeshNodeConfig>(
    hostId: string,
    key: K,
    value: MeshNodeConfig[K],
  ) => {
    setDraftNodes((prev) =>
      prev.map((node) => {
        if (key === "isHub" && value === true) {
          return { ...node, isHub: node.hostId === hostId };
        }
        return node.hostId === hostId ? { ...node, [key]: value } : node;
      }),
    );
    setDirty(true);
  };

  const handleSaveConfig = async (): Promise<boolean> => {
    if (!draftGlobal) return false;
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/mesh", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          global: draftGlobal,
          roaming: draftRoaming ? { ...draftRoaming, enabled: true } : undefined,
          nodes: draftNodes,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: MeshWorkspaceState;
        nodeConfigs?: Record<string, string>;
        roamingHubConfig?: MeshRoamingHubPreview | null;
        routeHints?: MeshRouterRouteHint[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "保存组网配置失败。");
        return false;
      }
      applyServerWorkspace(
        data.state,
        data.nodeConfigs,
        data.routeHints,
        false,
        data.roamingHubConfig,
      );
      setNotice(`已保存组网配置（版本 v${data.state.version}）。`);
      return true;
    } catch {
      setError("保存组网配置时发生网络错误。");
      return false;
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRotateNodeKey = async (hostId: string) => {
    setRotatingHostId(hostId);
    setError(null);
    try {
      const res = await fetch("/api/mesh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rotate-node-key", hostId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: MeshWorkspaceState;
        nodeConfigs?: Record<string, string>;
        routeHints?: MeshRouterRouteHint[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "轮换节点密钥失败。");
        return;
      }
      applyServerWorkspace(data.state, data.nodeConfigs, data.routeHints);
      setNotice("已轮换节点 WireGuard 密钥对，点击「下发配置」使其生效。");
    } finally {
      setRotatingHostId(null);
    }
  };

  const handleAddClient = async () => {
    if (!newClientName.trim()) {
      setError("请先填写漫游客户端名称（例如 iPhone / iPad）。");
      return;
    }
    setSavingClient(true);
    setError(null);
    try {
      const res = await fetch("/api/mesh/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newClientName.trim(),
          wgAddress: newClientIp.trim() || undefined,
          dns: newClientDns.trim() || undefined,
          routeMode: newClientRouteMode,
          linkMode: newClientLinkMode,
          usePresharedKey: newClientPsk,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        client?: MeshClientConfig;
        state?: MeshWorkspaceState;
        nodeConfigs?: Record<string, string>;
        routeHints?: MeshRouterRouteHint[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "创建漫游客户端失败。");
        return;
      }
      applyServerWorkspace(data.state, data.nodeConfigs, data.routeHints, dirty);
      setNewClientName("");
      setNewClientIp("");
      setNotice(
        newClientLinkMode === "direct"
          ? `已添加直连客户端「${data.client?.name ?? ""}」，请重新下发全部节点配置后再扫码接入。`
          : `已添加漫游客户端「${data.client?.name ?? ""}」，可点击二维码扫码接入。`,
      );
    } finally {
      setSavingClient(false);
    }
  };

  const handleToggleClientLinkMode = async (client: MeshClientConfig) => {
    const next: MeshClientLinkMode = client.linkMode === "direct" ? "relay" : "direct";
    const nextLabel = next === "direct" ? "与各节点直连" : "仅通过 Hub 转发";
    if (next === "direct" && directLinkBlockers.length > 0) {
      setError(
        `「与各节点直连」要求所有节点都配置公网可达的 Endpoint，以下节点缺少 Endpoint：${directLinkBlockers.join("、")}。`,
      );
      return;
    }
    if (
      !(await confirmAction(
        `将「${client.name}」切换为「${nextLabel}」？切换后需重新下发全部节点配置并重新导入客户端配置。`,
        { title: "切换组网方式", confirmLabel: "切换" },
      ))
    )
      return;
    setError(null);
    try {
      const res = await fetch("/api/mesh/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: client.id, name: client.name, linkMode: next }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        state?: MeshWorkspaceState;
        nodeConfigs?: Record<string, string>;
        routeHints?: MeshRouterRouteHint[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "切换组网方式失败。");
        return;
      }
      applyServerWorkspace(data.state, data.nodeConfigs, data.routeHints, dirty);
      setNotice(
        `已将「${client.name}」切换为「${nextLabel}」，请重新下发全部节点配置并重新导入客户端配置。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换组网方式失败。");
    }
  };

  const handleToggleClient = async (client: MeshClientConfig) => {
    const res = await fetch("/api/mesh/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: client.id,
        name: client.name,
        enabled: !client.enabled,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: MeshWorkspaceState;
      nodeConfigs?: Record<string, string>;
      routeHints?: MeshRouterRouteHint[];
    } | null;
    if (res.ok && data?.ok && data.state) {
      applyServerWorkspace(data.state, data.nodeConfigs, data.routeHints, dirty);
    }
  };

  const handleDeleteClient = async (client: MeshClientConfig) => {
    if (
      !(await confirmAction(`确定删除漫游客户端「${client.name}」吗？`, {
        title: "删除漫游客户端",
        confirmLabel: "删除",
      }))
    )
      return;
    const res = await fetch(`/api/mesh/clients/${client.id}`, { method: "DELETE" });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      state?: MeshWorkspaceState;
      nodeConfigs?: Record<string, string>;
      routeHints?: MeshRouterRouteHint[];
    } | null;
    if (res.ok && data?.ok && data.state) {
      applyServerWorkspace(data.state, data.nodeConfigs, data.routeHints, dirty);
    }
  };

  const handleDeploy = async () => {
    if (isDeployRunning) return;
    if (selectionChanged) {
      await handleApplySelectionAndVerify(false);
    }
    if (dirty) {
      const ok = await handleSaveConfig();
      if (!ok) return;
    }
    setError(null);
    setNotice(null);
    setDeployDiffOpen(true);
  };

  const executeDeploy = () => {
    if (isDeployRunning) return;
    setError(null);
    setNotice(null);
    launchPackageTask({
      kind: "mesh-deploy",
      hostName: "WireGuard 组网",
      title: `下发组网配置 (${selectedHostIds.length} 节点)`,
      hostIds: selectedHostIds.length > 0 ? selectedHostIds : undefined,
      onFinished: (ok) => {
        void loadAll();
        setNotice(
          ok
            ? "已将 WireGuard 配置下发至全部节点并启动隧道。"
            : "部分节点下发失败，请在任务终端窗口中查看详细日志。",
        );
      },
    });
  };

  const handleTestConnectivity = async () => {
    if (isTestRunning) return;
    setTesting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/mesh/test", { method: "POST" });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        alreadyRunning?: boolean;
        state?: MeshWorkspaceState;
        testJob?: DeployJobState;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.state) {
        setError(data?.error ?? "全网互联测试失败。");
        return;
      }
      if (data.testJob) setTestJob(data.testJob);
      applyServerWorkspace(data.state, undefined, undefined, dirty);
      setNotice(
        data.alreadyRunning
          ? "后端正在执行全网互联测试，已同步当前进度…"
          : "已启动后台全网互联互通测试（刷新页面不中断）…",
      );
    } catch {
      setError("执行互联测试时发生网络错误。");
    } finally {
      setTesting(false);
    }
  };

  const configuredNodes = workspace?.nodes ?? [];
  const capabilities = workspace?.capabilities ?? {};
  const clients = workspace?.clients ?? [];
  const busy = syncingNodes || isVerifyRunning || savingConfig || isDeployRunning || isTestRunning;
  // 直连模式要求所有节点都有可用公网 Endpoint（Hub 可用漫游入口地址回退），与服务端校验保持一致
  const directLinkBlockers = useMemo(() => {
    const nodes = workspace?.nodes ?? [];
    if (nodes.length === 0) return ["尚未配置任何组网节点"];
    const hasRoamingEndpoint = Boolean((workspace?.roaming.endpoint ?? "").trim());
    return nodes
      .filter((n) => !(n.endpoint.trim() || (n.isHub && hasRoamingEndpoint)))
      .map((n) => n.name || n.hostId);
  }, [workspace?.nodes, workspace?.roaming.endpoint]);

  return (
    <div className="flex flex-col gap-6">
      {/* 顶部标题与全局动作栏（保存 / 预览 / 下发 / 测试一触即达） */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight">WireGuard 组网管理</h1>
            {workspace ? (
              <span className="rounded-full bg-slate-900/6 px-2 py-0.5 font-mono text-[11px] opacity-65 dark:bg-white/10">
                v{workspace.version}
              </span>
            ) : null}
            {dirty ? (
              <span className="text-xs font-medium text-amber-600 dark:text-amber-300">
                有未保存更改
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs opacity-65">
            多站点透明互联（保留访问者真实源 IP）与漫游 Hub 客户端接入控制台。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <GlassButton
            size="sm"
            disabled={configuredNodes.length === 0}
            onClick={() => setPreviewOpen(true)}
          >
            预览配置
          </GlassButton>
          <GlassButton size="sm" onClick={() => setHistoryOpen(true)}>
            {workspace?.lastDeploy ? (
              <span
                className={`inline-block size-1.5 rounded-full ${
                  workspace.lastDeploy.overallOk ? "bg-emerald-500" : "bg-rose-500"
                }`}
              />
            ) : null}
            下发记录
          </GlassButton>
          <GlassButton
            size="sm"
            material={dirty ? "tinted" : "clear"}
            className={dirty ? "bg-sky-600 text-white" : undefined}
            disabled={savingConfig || !dirty}
            onClick={() => void handleSaveConfig()}
          >
            {savingConfig ? "保存中…" : dirty ? "保存配置" : "已保存"}
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={busy || configuredNodes.length === 0}
            onClick={() => void handleDeploy()}
          >
            {isDeployRunning ? "下发中…" : "下发配置"}
          </GlassButton>
          <GlassButton
            size="sm"
            disabled={busy || configuredNodes.length === 0}
            onClick={() => {
              setConnectivityOpen(true);
              void handleTestConnectivity();
            }}
          >
            {isTestRunning ? "测试中…" : "互联测试"}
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
          {/* 顶部区块：设备选择与 WireGuard 环境检测一体化（不提前混入组网配置项） */}
          <GlassCard className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">
                  组网设备与环境检测 ({selectedHostIds.length}/{hosts.length})
                </h2>
                <p className="mt-0.5 text-xs opacity-60">
                  勾选参与组网的 SSH 主机并检测 WireGuard
                  及网络环境；检测结果会自动辅助填充下方节点网卡与网段。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selectionChanged ? (
                  <GlassButton
                    size="sm"
                    disabled={syncingNodes}
                    onClick={() => void handleApplySelectionAndVerify(false)}
                  >
                    {syncingNodes ? "应用中…" : "仅应用设备选择"}
                  </GlassButton>
                ) : null}
                <GlassButton
                  size="sm"
                  material={selectionChanged ? "tinted" : "clear"}
                  className={selectionChanged ? "bg-sky-600 text-white" : undefined}
                  disabled={syncingNodes || isVerifyRunning || selectedHostIds.length === 0}
                  onClick={() => void handleApplySelectionAndVerify(true)}
                >
                  {isVerifyRunning
                    ? "正在检测…"
                    : selectionChanged
                      ? "应用选择并检测环境"
                      : "检测所选设备"}
                </GlassButton>
              </div>
            </div>

            {hosts.length === 0 ? (
              <div className="rounded-2xl border border-slate-900/10 bg-white/40 p-6 text-center text-xs opacity-65 dark:border-white/10 dark:bg-white/[0.03]">
                尚未添加任何主机，请先前往「主机管理」添加主机。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {hosts.map((host) => {
                  const checked = selectedHostIds.includes(host.id);
                  const cap = capabilities[host.id];

                  return (
                    <div
                      key={host.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleHostSelection(host.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleHostSelection(host.id);
                        }
                      }}
                      className={`flex cursor-pointer items-start justify-between gap-3 rounded-2xl border p-3.5 text-left transition ${
                        checked
                          ? "border-sky-500/60 bg-sky-500/10 shadow-sm dark:border-sky-400/50 dark:bg-sky-500/15"
                          : "border-slate-900/10 bg-white/50 hover:bg-white/75 dark:border-white/10 dark:bg-white/[0.04] dark:hover:bg-white/[0.08]"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{host.name}</span>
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
                        <p className="mt-0.5 truncate font-mono text-xs opacity-65">
                          {host.username}@{host.host}:{host.port}
                        </p>
                        {checked && cap ? (
                          <p className="mt-1 truncate text-[11px] opacity-70" title={cap.message}>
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
                          onChange={() => toggleHostSelection(host.id)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>

          {/* 核心配置区：通过双视图 Tab 分为「Mesh 组网配置」与「漫游接入配置」 */}
          {configuredNodes.length === 0 ? (
            <GlassCard className="p-8 text-center text-xs opacity-65">
              请在上方勾选至少一台主机并点击「应用选择并检测环境」，即可开始配置 Mesh
              组网与漫游接入参数。
            </GlassCard>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <GlassTabs
                  aria-label="组网配置视图切换"
                  size="sm"
                  value={configTab}
                  onValueChange={(v) => setConfigTab(v as "mesh" | "roaming")}
                  options={[
                    { value: "mesh", label: `Mesh 组网配置 (${draftNodes.length})` },
                    { value: "roaming", label: `漫游接入配置 (${clients.length})` },
                  ]}
                />
              </div>

              {configTab === "mesh" ? (
                <>
                  {/* Mesh 全局参数 */}
                  {draftGlobal ? (
                    <GlassCard className="flex flex-col gap-4 p-5">
                      <div>
                        <h2 className="text-sm font-semibold">Mesh 全局参数</h2>
                        <p className="mt-0.5 text-xs opacity-60">
                          所有节点共享同一虚拟 Mesh 接口与网段配置。
                        </p>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <span className="text-xs opacity-65">接口名</span>
                          <GlassInput
                            clearable={false}
                            value={draftGlobal.interfaceName}
                            onValueChange={(v) => updateGlobalField("interfaceName", v)}
                            placeholder="wg0"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <span className="text-xs opacity-65">Mesh 网段</span>
                          <GlassInput
                            clearable={false}
                            value={draftGlobal.meshCidr}
                            onValueChange={(v) => updateGlobalField("meshCidr", v)}
                            placeholder="10.10.0.0/24"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <span className="text-xs opacity-65">监听端口</span>
                          <GlassInput
                            clearable={false}
                            value={String(draftGlobal.listenPort)}
                            onValueChange={(v) =>
                              updateGlobalField("listenPort", Number(v) || 51820)
                            }
                            placeholder="51820"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <span className="text-xs opacity-65">MTU</span>
                          <GlassInput
                            clearable={false}
                            value={String(draftGlobal.mtu)}
                            onValueChange={(v) => updateGlobalField("mtu", Number(v) || 1380)}
                            placeholder="1380"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <span className="text-xs opacity-65">Keepalive (秒)</span>
                          <GlassInput
                            clearable={false}
                            value={String(draftGlobal.persistentKeepalive)}
                            onValueChange={(v) =>
                              updateGlobalField("persistentKeepalive", Number(v) || 0)
                            }
                            placeholder="25"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-6 pt-1">
                        <GlassCheckbox
                          size="sm"
                          checked={draftGlobal.preserveSourceIp}
                          onChange={(checked) => updateGlobalField("preserveSourceIp", checked)}
                          label="保持访问者真实源 IP（透明路由转发，不启用 MASQUERADE NAT）"
                        />
                        <GlassCheckbox
                          size="sm"
                          checked={draftGlobal.mssClamping}
                          onChange={(checked) => updateGlobalField("mssClamping", checked)}
                          label="自动启用 TCP MSS Clamping（防止跨隧道大包分片）"
                        />
                      </div>
                    </GlassCard>
                  ) : null}

                  {/* 组网节点配置 */}
                  <GlassCard className="flex flex-col gap-4 p-5">
                    <div>
                      <h2 className="text-sm font-semibold">组网节点配置 ({draftNodes.length})</h2>
                      <p className="mt-0.5 text-xs opacity-60">
                        配置各站点的公网接入地址、局域网网段、网卡与网关，并指定一台节点作为外部终端回连的「漫游
                        Hub」。
                      </p>
                    </div>

                    <div className="flex flex-col gap-4">
                      {draftNodes.map((node, index) => {
                        const host = hostsById.get(node.hostId);
                        return (
                          <div
                            key={node.hostId}
                            className="flex flex-col gap-4 rounded-2xl border border-slate-900/10 bg-white/55 p-4 dark:border-white/10 dark:bg-white/[0.04]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex items-center gap-3">
                                <span className="inline-flex size-7 items-center justify-center rounded-lg bg-slate-900/6 font-mono text-xs font-semibold dark:bg-white/10">
                                  {String(index + 1).padStart(2, "0")}
                                </span>
                                <div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm font-semibold">{node.name}</span>
                                    {node.isHub ? (
                                      <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                                        漫游 Hub
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className="font-mono text-[11px] opacity-55">
                                    {host
                                      ? `${host.username}@${host.host}:${host.port}`
                                      : node.hostId}{" "}
                                    · 公钥: {shortKey(node.publicKey)}
                                  </p>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                {!node.isHub ? (
                                  <GlassButton
                                    size="sm"
                                    onClick={() => updateNodeField(node.hostId, "isHub", true)}
                                  >
                                    设为漫游 Hub
                                  </GlassButton>
                                ) : null}
                                <GlassButton
                                  size="sm"
                                  disabled={rotatingHostId === node.hostId}
                                  onClick={() => void handleRotateNodeKey(node.hostId)}
                                >
                                  {rotatingHostId === node.hostId ? "轮换中…" : "轮换 WG 密钥"}
                                </GlassButton>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-xs opacity-65">节点名称</span>
                                <GlassInput
                                  clearable={false}
                                  value={node.name}
                                  onValueChange={(v) => updateNodeField(node.hostId, "name", v)}
                                />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs opacity-65">
                                    公网接入地址 (Endpoint)
                                  </span>
                                  {(() => {
                                    const parsed = tryParseMeshEndpoint(node.endpoint);
                                    if (!parsed.ok) {
                                      return (
                                        <span
                                          title={parsed.error}
                                          className="rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-300"
                                        >
                                          格式无效
                                        </span>
                                      );
                                    }
                                    if (!parsed.value) return null;
                                    return (
                                      <span className="rounded-full bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-700 dark:text-sky-300">
                                        {endpointTypeLabel(parsed.value.type)}
                                        {parsed.value.port ? `:${parsed.value.port}` : ""}
                                      </span>
                                    );
                                  })()}
                                </div>
                                <GlassInput
                                  clearable={false}
                                  value={node.endpoint}
                                  onValueChange={(v) => updateNodeField(node.hostId, "endpoint", v)}
                                  placeholder="IPv4 / IPv6 / 域名"
                                />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-xs opacity-65">远端网卡</span>
                                <GlassInput
                                  clearable={false}
                                  value={node.remoteInterface}
                                  onValueChange={(v) =>
                                    updateNodeField(node.hostId, "remoteInterface", v)
                                  }
                                  placeholder="ens3 / eth0"
                                />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-xs opacity-65">WireGuard 地址</span>
                                <GlassInput
                                  clearable={false}
                                  value={node.wgAddress}
                                  onValueChange={(v) =>
                                    updateNodeField(node.hostId, "wgAddress", v)
                                  }
                                  placeholder="10.10.0.1"
                                />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-xs opacity-65">局域网网段</span>
                                <GlassInput
                                  clearable={false}
                                  value={node.lanCidr}
                                  onValueChange={(v) => updateNodeField(node.hostId, "lanCidr", v)}
                                  placeholder="192.168.10.0/24"
                                />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-xs opacity-65">路由器网关</span>
                                <GlassInput
                                  clearable={false}
                                  value={node.routerGateway}
                                  onValueChange={(v) =>
                                    updateNodeField(node.hostId, "routerGateway", v)
                                  }
                                  placeholder="192.168.10.1"
                                />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-xs opacity-65">静态地址</span>
                                <GlassInput
                                  clearable={false}
                                  value={node.staticAddress}
                                  onValueChange={(v) =>
                                    updateNodeField(node.hostId, "staticAddress", v)
                                  }
                                  placeholder="192.168.10.10/24"
                                />
                              </div>
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-xs opacity-65">系统 DNS (主 / 备)</span>
                                <div className="grid grid-cols-2 gap-2">
                                  <GlassInput
                                    clearable={false}
                                    value={node.dnsPrimary}
                                    onValueChange={(v) =>
                                      updateNodeField(node.hostId, "dnsPrimary", v)
                                    }
                                    placeholder="223.5.5.5"
                                  />
                                  <GlassInput
                                    clearable={false}
                                    value={node.dnsSecondary}
                                    onValueChange={(v) =>
                                      updateNodeField(node.hostId, "dnsSecondary", v)
                                    }
                                    placeholder="119.29.29.29"
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </GlassCard>

                  {/* 主路由静态路由与网关配置指引 */}
                  {routeHints.length > 0 ? (
                    <GlassCard className="flex flex-col gap-3.5 p-5">
                      <div>
                        <h2 className="text-sm font-semibold">主路由静态路由与网关配置指引</h2>
                        <p className="mt-0.5 text-xs opacity-60">
                          当 WireGuard
                          节点作为旁挂主机接入局域网时，按下方对应关系在各站点主路由器上添加静态路由，即可实现全网设备双向透明直通。
                        </p>
                      </div>

                      <div className="divide-y divide-slate-900/8 rounded-2xl border border-slate-900/10 bg-slate-100/75 px-4 py-1 text-xs dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.04]">
                        {routeHints.map((hint) => (
                          <div
                            key={hint.nodeName}
                            className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                          >
                            <span className="font-medium">
                              {hint.nodeName}
                              <span className="ml-1.5 font-mono text-[11px] opacity-65">
                                主路由 {hint.routerGateway}
                              </span>
                            </span>
                            <span className="font-mono text-[11.5px] opacity-85">
                              目标网段{" "}
                              <span className="text-sky-700 dark:text-sky-300">
                                {hint.destinationCidrs.join(" , ")}
                              </span>{" "}
                              → 下一跳{" "}
                              <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                {hint.nextHopIp}
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 text-[11.5px] leading-relaxed md:grid-cols-3">
                        <div className="rounded-xl border border-slate-900/8 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                          <div className="font-semibold">1. 旁挂透明模式（推荐）</div>
                          <p className="mt-1 opacity-70">
                            开启「保持访问者真实源 IP」时，请在各站点主路由为 WG 节点做 DHCP 静态 IP
                            绑定，并按上表配置静态路由。
                          </p>
                        </div>
                        <div className="rounded-xl border border-slate-900/8 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                          <div className="font-semibold">2. 旁路由默认网关模式</div>
                          <p className="mt-1 opacity-70">
                            若局域网终端默认网关已直接指向该节点（例如同时作为 Mihomo
                            透明代理旁路由），流量天然对称进出，主路由无需额外配置静态路由。
                          </p>
                        </div>
                        <div className="rounded-xl border border-slate-900/8 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                          <div className="font-semibold">3. 主路由不支持静态路由 / 遇断流</div>
                          <p className="mt-1 opacity-70">
                            若主路由无法添加静态路由，或严格状态防火墙因非对称路由导致 TCP
                            断流，可取消勾选「保持访问者真实源 IP」改用 NAT（MASQUERADE）转发。
                          </p>
                        </div>
                      </div>
                    </GlassCard>
                  ) : null}
                </>
              ) : (
                <>
                  {/* 漫游 Hub 服务参数 */}
                  {draftRoaming ? (
                    <GlassCard className="flex flex-col gap-4 p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2 className="text-sm font-semibold">漫游 Hub 参数配置</h2>
                          <p className="mt-0.5 text-xs opacity-60">
                            配置外网手机、平板回连的漫游接口、独立虚拟网段与监听端口；若接口名与
                            Mesh 接口相同则自动复用同一接口。
                          </p>
                        </div>
                        <span className="text-xs opacity-65">
                          当前漫游 Hub：
                          <strong className="font-semibold opacity-100">
                            {draftNodes.find((n) => n.isHub)?.name ?? "未指定"}
                          </strong>
                          （可在「Mesh 组网配置」节点卡片中切换）
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">漫游接口名</span>
                          <GlassInput
                            clearable={false}
                            value={draftRoaming.interfaceName}
                            onValueChange={(v) => updateRoamingField("interfaceName", v)}
                            placeholder="wg-roam"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">漫游网段 (CIDR)</span>
                          <GlassInput
                            clearable={false}
                            value={draftRoaming.roamingCidr}
                            onValueChange={(v) => updateRoamingField("roamingCidr", v)}
                            placeholder="10.20.0.0/24"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">Hub 漫游虚拟地址</span>
                          <GlassInput
                            clearable={false}
                            value={draftRoaming.hubAddress}
                            onValueChange={(v) => updateRoamingField("hubAddress", v)}
                            placeholder="10.20.0.1"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">漫游监听端口</span>
                          <GlassInput
                            clearable={false}
                            value={String(draftRoaming.listenPort)}
                            onValueChange={(v) =>
                              updateRoamingField("listenPort", Number(v) || 51821)
                            }
                            placeholder="51821"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
                          <span className="text-xs opacity-65">
                            漫游公网接入地址 (Endpoint，留空默认使用 Hub 节点地址)
                          </span>
                          <GlassInput
                            clearable={false}
                            value={draftRoaming.endpoint}
                            onValueChange={(v) => updateRoamingField("endpoint", v)}
                            placeholder={
                              draftNodes.find((n) => n.isHub)?.endpoint || "如 ddns-hz.example.com"
                            }
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">默认 DNS</span>
                          <GlassInput
                            clearable={false}
                            value={draftRoaming.defaultDns}
                            onValueChange={(v) => updateRoamingField("defaultDns", v)}
                            placeholder="223.5.5.5"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">MTU / Keepalive (秒)</span>
                          <div className="grid grid-cols-2 gap-2">
                            <GlassInput
                              clearable={false}
                              value={String(draftRoaming.mtu)}
                              onValueChange={(v) => updateRoamingField("mtu", Number(v) || 1380)}
                              placeholder="1380"
                            />
                            <GlassInput
                              clearable={false}
                              value={String(draftRoaming.persistentKeepalive)}
                              onValueChange={(v) =>
                                updateRoamingField("persistentKeepalive", Number(v) || 0)
                              }
                              placeholder="25"
                            />
                          </div>
                        </div>
                      </div>
                    </GlassCard>
                  ) : null}

                  {/* 漫游客户端管理 */}
                  <GlassCard className="flex flex-col gap-4 p-5">
                    <div>
                      <h2 className="text-sm font-semibold">漫游客户端管理 ({clients.length})</h2>
                      <p className="mt-0.5 text-xs opacity-60">
                        为手机、平板、笔记本分配独立虚拟 IP 并生成 WireGuard 扫码二维码。
                      </p>
                    </div>

                    <div className="flex flex-col gap-3 rounded-2xl border border-slate-900/10 bg-white/45 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">客户端名称 *</span>
                          <GlassInput
                            clearable={false}
                            value={newClientName}
                            onValueChange={setNewClientName}
                            placeholder="例如 iPhone / MacBook"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">隧道 IP (留空自动分配)</span>
                          <GlassInput
                            clearable={false}
                            value={newClientIp}
                            onValueChange={setNewClientIp}
                            placeholder="10.10.0.101"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="text-xs opacity-65">DNS</span>
                          <GlassInput
                            clearable={false}
                            value={newClientDns}
                            onValueChange={setNewClientDns}
                            placeholder="223.5.5.5"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <div className="flex flex-wrap items-center gap-4">
                          <div className="flex items-center gap-2">
                            <span className="text-xs opacity-65">路由模式</span>
                            <GlassTabs
                              aria-label="客户端路由模式"
                              size="sm"
                              value={newClientRouteMode}
                              onValueChange={(v) => {
                                if (v === "lan" || v === "all") setNewClientRouteMode(v);
                              }}
                              options={[
                                { value: "lan", label: "仅回连大内网" },
                                { value: "all", label: "全局代理" },
                              ]}
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs opacity-65">组网方式</span>
                            <GlassTabs
                              aria-label="客户端组网方式"
                              size="sm"
                              value={newClientLinkMode}
                              onValueChange={(v) => {
                                if (v === "relay" || v === "direct") setNewClientLinkMode(v);
                              }}
                              options={[
                                { value: "relay", label: "仅 Hub 转发" },
                                { value: "direct", label: "直连各节点" },
                              ]}
                            />
                          </div>
                          <GlassCheckbox
                            size="sm"
                            checked={newClientPsk}
                            onChange={setNewClientPsk}
                            label="启用 PSK 预共享密钥"
                          />
                        </div>

                        <GlassButton
                          size="sm"
                          material="tinted"
                          className="bg-sky-600 text-white"
                          disabled={savingClient}
                          onClick={() => void handleAddClient()}
                        >
                          {savingClient ? "添加中…" : "+ 添加客户端"}
                        </GlassButton>
                      </div>

                      {newClientLinkMode === "direct" ? (
                        directLinkBlockers.length > 0 ? (
                          <p className="text-[11px] text-amber-600 dark:text-amber-400">
                            直连要求所有节点都配置公网可达的 Endpoint，当前缺少：
                            {directLinkBlockers.join("、")}。
                          </p>
                        ) : (
                          <p className="text-[11px] opacity-55">
                            直连将为每个节点生成一条隧道，要求各节点 wg0 UDP
                            端口公网可达；保存后需重新下发全部节点配置并重新导入客户端配置。
                          </p>
                        )
                      ) : null}
                    </div>

                    {clients.length === 0 ? (
                      <p className="py-3 text-center text-xs opacity-55">
                        尚未添加漫游客户端，上方可直接创建并生成扫码二维码。
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                        {clients.map((client) => (
                          <div
                            key={client.id}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold">{client.name}</span>
                                <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 font-mono text-[11px] dark:bg-white/10">
                                  {client.wgAddress}/32
                                </span>
                                <span className="text-xs opacity-60">
                                  {client.routeMode === "all" ? "全局流量" : "仅大内网网段"}
                                </span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                    client.linkMode === "direct"
                                      ? "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                                      : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                                  }`}
                                >
                                  {client.linkMode === "direct" ? "直连各节点" : "经 Hub 转发"}
                                </span>
                                {!client.enabled ? (
                                  <span className="rounded-full bg-slate-900/10 px-2 py-0.5 text-[10px] opacity-70 dark:bg-white/10">
                                    已停用
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] opacity-55">
                                公钥: {shortKey(client.publicKey)}
                                {client.presharedKey ? " · 已启用 PSK" : ""}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <GlassButton
                                size="sm"
                                material="tinted"
                                className="bg-sky-600 text-white"
                                onClick={() => setQrClient(client)}
                              >
                                二维码 / 配置
                              </GlassButton>
                              <GlassButton
                                size="sm"
                                onClick={() => void handleToggleClientLinkMode(client)}
                              >
                                {client.linkMode === "direct" ? "切换为 Hub 转发" : "切换为直连"}
                              </GlassButton>
                              <GlassButton
                                size="sm"
                                onClick={() => void handleToggleClient(client)}
                              >
                                {client.enabled ? "停用" : "启用"}
                              </GlassButton>
                              <GlassButton
                                size="sm"
                                className="text-rose-600 dark:text-rose-400"
                                onClick={() => void handleDeleteClient(client)}
                              >
                                删除
                              </GlassButton>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </GlassCard>
                </>
              )}
            </>
          )}
        </>
      )}

      {/* 统一预览配置弹窗 */}
      <ConfigPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title="预览配置 · WireGuard 组网"
        subtitle={`下发时将写入各节点的 /etc/wireguard/${workspace?.global.interfaceName ?? "wg0"}.conf${roamingHubConfig ? ` 及漫游 Hub 的 /etc/wireguard/${roamingHubConfig.interfaceName}.conf` : ""}`}
        files={[
          ...configuredNodes.map((n): ConfigFileSnapshot => ({
            id: n.hostId,
            label: `${workspace?.global.interfaceName ?? "wg0"}.conf`,
            path: `/etc/wireguard/${workspace?.global.interfaceName ?? "wg0"}.conf`,
            language: "ini",
            hostName: n.name,
            content: nodeConfigs[n.hostId] ?? "",
          })),
          ...(roamingHubConfig
            ? [
                {
                  id: "__roaming__",
                  label: `${roamingHubConfig.interfaceName}.conf (漫游 Hub)`,
                  path: `/etc/wireguard/${roamingHubConfig.interfaceName}.conf`,
                  language: "ini" as const,
                  hostName: roamingHubConfig.hubNodeName,
                  content: roamingHubConfig.config,
                },
              ]
            : []),
        ]}
        headerSlot={
          routeHints.length > 0 ? (
            <div className="space-y-2 rounded-2xl border border-slate-900/10 bg-white/50 p-4 dark:border-white/10 dark:bg-white/[0.04]">
              <h4 className="text-xs font-semibold opacity-75">
                主路由器静态路由对照（透明直通保留真实源 IP 必备）
              </h4>
              <div className="divide-y divide-slate-900/8 text-xs dark:divide-white/10">
                {routeHints.map((hint) => (
                  <div
                    key={hint.nodeName}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <span className="font-medium">
                      {hint.nodeName}（主路由{" "}
                      <span className="font-mono">{hint.routerGateway}</span>）
                    </span>
                    <span className="font-mono text-[11.5px] opacity-80">
                      目标 {hint.destinationCidrs.join(" , ")} → 下一跳 {hint.nextHopIp}
                    </span>
                  </div>
                ))}
              </div>
              <p className="pt-1 text-[11px] leading-relaxed opacity-65">
                提示：请先在主路由为各 WG 节点做 DHCP 静态 IP
                绑定；若终端默认网关已指向该节点（旁路由模式）则无需配静态路由；若主路由不支持静态路由或遇非对称路由断流，可关闭「保持访问者真实源
                IP」改用 NAT 模式。
              </p>
            </div>
          ) : undefined
        }
      />

      {/* 统一配置下发记录弹窗 */}
      <DeployHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="配置下发记录 · 组网管理"
        history={
          workspace?.deployHistory && workspace.deployHistory.length > 0
            ? workspace.deployHistory
            : workspace?.lastDeploy
              ? [
                  {
                    id: "legacy-mesh-last",
                    module: "mesh",
                    deployedAt: workspace.lastDeploy.deployedAt,
                    overallOk: workspace.lastDeploy.overallOk,
                    summary: workspace.lastDeploy.overallOk
                      ? "最近一次组网配置下发成功"
                      : "最近一次组网配置部分节点失败",
                    nodeResults: workspace.lastDeploy.results.map((r) => ({
                      hostId: r.hostId,
                      hostName: r.nodeName,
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

      {/* 全网互联互通 GUI 拓扑测试弹窗 */}
      <MeshConnectivityDialog
        open={connectivityOpen}
        onOpenChange={setConnectivityOpen}
        nodes={configuredNodes}
        clients={clients}
        interfaceName={workspace?.global.interfaceName ?? "wg0"}
        report={workspace?.lastTest ?? null}
        dedicatedRoaming={
          workspace ? usesDedicatedRoamingInterface(workspace.global, workspace.roaming) : false
        }
        testing={isTestRunning}
        onRetest={() => void handleTestConnectivity()}
      />

      {/* 漫游客户端连接配置 & 高清二维码弹窗 */}
      <ClientQrDialog client={qrClient} onClose={() => setQrClient(null)} />

      {/* 下发前配置差分比对弹窗 */}
      <ConfigDiffDialog
        open={deployDiffOpen}
        onOpenChange={setDeployDiffOpen}
        diffEndpoint="/api/mesh/deploy/diff"
        hostIds={selectedHostIds.length > 0 ? selectedHostIds : undefined}
        title="下发前配置差分比对 · 组网管理"
        subtitle="核对各节点即将写入的 WireGuard 隧道配置与内核转发参数变更"
        deploying={isDeployRunning}
        onConfirmDeploy={executeDeploy}
      />
    </div>
  );
}
