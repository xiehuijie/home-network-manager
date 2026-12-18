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
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DeployJobState } from "@/lib/deploy/deploy-job-manager";

import {
  DNS_PROVIDERS,
  getDnsProviderLabel,
  getDnsProviderMeta,
} from "@/lib/services/dns-provider-meta";
import type {
  DnsProviderId,
  ImportedDdnsGoProfile,
  NginxHostCapability,
  ProxyServiceConfig,
  ServiceNodeDeployResult,
  SslCertificatePublic,
  StreamForwardConfig,
  StreamProtocol,
} from "@/lib/services/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { ConfigDiffDialog } from "../components/config-diff-dialog";
import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { useTerminalDesktop } from "../terminal-desktop-context";
import { TrafficPanel } from "./traffic-panel";

type ServicesPublicState = {
  version: number;
  targetHostIds: string[];
  capabilities: Record<string, NginxHostCapability>;
  proxies: ProxyServiceConfig[];
  streams: StreamForwardConfig[];
  certificates: SslCertificatePublic[];
  lastDeploy?: {
    deployedAt: string;
    overallOk: boolean;
    results: ServiceNodeDeployResult[];
  };
  updatedAt: string;
};

type ActiveTab = "proxies" | "streams" | "certs" | "traffic";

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
  const [previewKind, setPreviewKind] = useState<"http" | "stream">("http");

  // 反向代理弹窗状态
  const [proxyDialogOpen, setProxyDialogOpen] = useState(false);
  const [deployDiffOpen, setDeployDiffOpen] = useState(false);
  const [editingProxyId, setEditingProxyId] = useState<string | undefined>(undefined);
  const [pName, setPName] = useState("");
  const [pDomains, setPDomains] = useState("");
  const [pListenPort, setPListenPort] = useState("80");
  const [pScheme, setPScheme] = useState<"http" | "https">("http");
  const [pUpstreamHost, setPUpstreamHost] = useState("");
  const [pUpstreamPort, setPUpstreamPort] = useState("8080");
  const [pWebsocket, setPWebsocket] = useState(true);
  const [pSslEnabled, setPSslEnabled] = useState(false);
  const [pSslCertId, setPSslCertId] = useState("");
  const [pForceHttps, setPForceHttps] = useState(true);
  const [pHttp2, setPHttp2] = useState(true);
  const [pHsts, setPHsts] = useState(false);
  const [pMaxBody, setPMaxBody] = useState("100m");
  const [pCustomNginx, setPCustomNginx] = useState("");
  const [savingProxy, setSavingProxy] = useState(false);

  // 端口转发弹窗状态
  const [streamDialogOpen, setStreamDialogOpen] = useState(false);
  const [editingStreamId, setEditingStreamId] = useState<string | undefined>(undefined);
  const [sName, setSName] = useState("");
  const [sListenPort, setSListenPort] = useState("");
  const [sProtocol, setSProtocol] = useState<StreamProtocol>("tcp");
  const [sUpstreamHost, setSUpstreamHost] = useState("");
  const [sUpstreamPort, setSUpstreamPort] = useState("");
  const [sTimeout, setSTimeout] = useState("300s");
  const [savingStream, setSavingStream] = useState(false);

  // SSL 证书弹窗状态
  const [certDialogOpen, setCertDialogOpen] = useState(false);
  const [editingCertId, setEditingCertId] = useState<string | undefined>(undefined);
  const [cName, setCName] = useState("");
  const [cDomains, setCDomains] = useState("");
  const [cSource, setCSource] = useState<"acme" | "manual">("acme");
  const [cEmail, setCEmail] = useState("");
  const [cProvider, setCProvider] = useState<DnsProviderId>("alidns");
  const [cKeyId, setCKeyId] = useState("");
  const [cKeySecret, setCKeySecret] = useState("");
  const [cApiToken, setCApiToken] = useState("");
  const [cCertPem, setCCertPem] = useState("");
  const [cKeyPem, setCKeyPem] = useState("");
  const [cAutoRenew, setCAutoRenew] = useState(true);
  const [ddnsHostId, setDdnsHostId] = useState("");
  const [importingDdns, setImportingDdns] = useState(false);
  const [savingCert, setSavingCert] = useState(false);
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
        if (hostsJson.hosts.length > 0) {
          setDdnsHostId((prev) => prev || hostsJson.hosts![0].id);
        }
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
    setEditingProxyId(proxy?.id);
    setPName(proxy?.name ?? "");
    setPDomains(proxy?.domains.join(", ") ?? "");
    setPListenPort(String(proxy?.listenPort ?? 80));
    setPScheme(proxy?.upstreamScheme ?? "http");
    setPUpstreamHost(proxy?.upstreamHost ?? "");
    setPUpstreamPort(String(proxy?.upstreamPort ?? 8080));
    setPWebsocket(proxy?.websocketSupport ?? true);
    setPSslEnabled(proxy?.sslEnabled ?? false);
    setPSslCertId(proxy?.sslCertId ?? state?.certificates[0]?.id ?? "");
    setPForceHttps(proxy?.forceHttps ?? true);
    setPHttp2(proxy?.http2 ?? true);
    setPHsts(proxy?.hsts ?? false);
    setPMaxBody(proxy?.clientMaxBodySize ?? "100m");
    setPCustomNginx(proxy?.customNginxConfig ?? "");
    setProxyDialogOpen(true);
  };

  const handleSaveProxy = async () => {
    setSavingProxy(true);
    setError(null);
    try {
      const res = await fetch("/api/services/proxies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingProxyId,
          name: pName,
          domains: pDomains,
          listenPort: Number(pListenPort) || (pSslEnabled ? 443 : 80),
          upstreamScheme: pScheme,
          upstreamHost: pUpstreamHost,
          upstreamPort: Number(pUpstreamPort),
          websocketSupport: pWebsocket,
          sslEnabled: pSslEnabled,
          sslCertId: pSslEnabled ? pSslCertId : undefined,
          forceHttps: pForceHttps,
          http2: pHttp2,
          hsts: pHsts,
          clientMaxBodySize: pMaxBody,
          customNginxConfig: pCustomNginx,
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
        setError(data?.error ?? "保存反向代理服务失败。");
        return;
      }
      applyPayload(data);
      setProxyDialogOpen(false);
      setNotice("反向代理配置已保存，点击「一键下发」同步到各 Nginx 节点。");
    } finally {
      setSavingProxy(false);
    }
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
    if (!window.confirm(`确定删除反向代理服务「${proxy.name}」吗？`)) return;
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
    setEditingStreamId(stream?.id);
    setSName(stream?.name ?? "");
    setSListenPort(stream ? String(stream.listenPort) : "");
    setSProtocol(stream?.protocol ?? "tcp");
    setSUpstreamHost(stream?.upstreamHost ?? "");
    setSUpstreamPort(stream ? String(stream.upstreamPort) : "");
    setSTimeout(stream?.proxyTimeout ?? "300s");
    setStreamDialogOpen(true);
  };

  const handleSaveStream = async () => {
    setSavingStream(true);
    setError(null);
    try {
      const res = await fetch("/api/services/streams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingStreamId,
          name: sName,
          listenPort: Number(sListenPort),
          protocol: sProtocol,
          upstreamHost: sUpstreamHost,
          upstreamPort: Number(sUpstreamPort),
          proxyTimeout: sTimeout,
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
        setError(data?.error ?? "保存端口转发规则失败。");
        return;
      }
      applyPayload(data);
      setStreamDialogOpen(false);
      setNotice("端口转发规则已保存，点击「一键下发」同步到各 Nginx 节点。");
    } finally {
      setSavingStream(false);
    }
  };

  const handleDeleteStream = async (stream: StreamForwardConfig) => {
    if (!window.confirm(`确定删除端口转发「${stream.name}」吗？`)) return;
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
    setEditingCertId(cert?.id);
    setCName(cert?.name ?? "");
    setCDomains(cert?.domains.join(", ") ?? "");
    setCSource(cert?.source ?? "acme");
    setCEmail(cert?.email ?? "");
    setCProvider(cert?.dnsProvider ?? "alidns");
    setCKeyId(cert?.dnsCredentials?.accessKeyId ?? "");
    setCKeySecret(cert?.dnsCredentials?.accessKeySecret ?? "");
    setCApiToken(cert?.dnsCredentials?.apiToken ?? "");
    setCCertPem("");
    setCKeyPem("");
    setCAutoRenew(cert?.autoRenew !== false);
    setCertDialogOpen(true);
  };

  const handleImportDdnsGo = async () => {
    if (!ddnsHostId) return;
    setImportingDdns(true);
    setError(null);
    try {
      const res = await fetch("/api/services/certificates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import-ddns-go", hostId: ddnsHostId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        profiles?: ImportedDdnsGoProfile[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.profiles?.length) {
        setError(data?.error ?? "未从该主机的 ddns-go 配置中找到可用的 DNS 凭证。");
        return;
      }
      const first = data.profiles[0];
      setCProvider(first.provider);
      setCKeyId(first.accessKeyId ?? "");
      setCKeySecret(first.accessKeySecret ?? "");
      setCApiToken(first.apiToken ?? "");
      if (!cDomains.trim() && first.domains.length > 0) {
        const root = first.domains[0].split(".").slice(-2).join(".");
        setCDomains(`*.${root}, ${root}`);
      }
      if (!cName.trim()) {
        setCName(`${first.providerLabel} 泛域名证书`);
      }
      setNotice(`已从 ${first.sourcePath} 导入 ${first.providerLabel} DNS 凭证。`);
    } finally {
      setImportingDdns(false);
    }
  };

  const handleSaveCert = async () => {
    setSavingCert(true);
    setError(null);
    try {
      const res = await fetch("/api/services/certificates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingCertId,
          name: cName,
          domains: cDomains,
          source: cSource,
          email: cEmail,
          dnsProvider: cSource === "acme" ? cProvider : undefined,
          accessKeyId: cSource === "acme" ? cKeyId : undefined,
          accessKeySecret: cSource === "acme" ? cKeySecret : undefined,
          apiToken: cSource === "acme" ? cApiToken : undefined,
          autoRenew: cSource === "acme" ? cAutoRenew : undefined,
          certPem: cSource === "manual" ? cCertPem : undefined,
          keyPem: cSource === "manual" ? cKeyPem : undefined,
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
        setError(data?.error ?? "保存 SSL 证书失败。");
        return;
      }
      applyPayload(data);
      setCertDialogOpen(false);
      setNotice("证书配置已保存；如为 ACME 证书，请点击列表中的「立即签发」。");
    } finally {
      setSavingCert(false);
    }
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
    if (!window.confirm(`确定删除证书「${cert.name}」吗？关联的反代服务将自动关闭 SSL。`)) return;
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
          <GlassButton size="sm" onClick={() => setPreviewOpen(true)}>
            预览 Nginx 配置
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={isDeployRunning || selectedHostIds.length === 0}
            onClick={() => void handleDeployAll()}
          >
            {isDeployRunning ? "正在下发…" : `一键下发 (${selectedHostIds.length} 节点)`}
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
              <p className="text-xs opacity-60">尚未添加 SSH 主机，请先前往「SSH 主机管理」。</p>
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

          {/* 最近下发结果 */}
          {state?.lastDeploy ? (
            <GlassCard className="flex flex-col gap-3 p-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">最近下发结果</h3>
                <span className="text-xs opacity-60">
                  {new Date(state.lastDeploy.deployedAt).toLocaleString("zh-CN")}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {state.lastDeploy.results.map((r) => (
                  <div
                    key={r.hostId}
                    className="flex flex-col gap-2 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 dark:border-white/10 dark:bg-white/[0.04]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">{r.hostName}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          r.ok
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                        }`}
                      >
                        {r.ok ? "生效成功" : (r.error ?? "下发失败")}
                      </span>
                    </div>
                    {r.log ? (
                      <pre className="max-h-36 overflow-auto rounded-xl bg-slate-950/90 p-2.5 font-mono text-[11px] text-slate-200">
                        {r.log}
                      </pre>
                    ) : null}
                  </div>
                ))}
              </div>
            </GlassCard>
          ) : null}
        </>
      )}

      {/* 反向代理新增/编辑弹窗 */}
      <DraggableGlassDialog
        open={proxyDialogOpen}
        onOpenChange={setProxyDialogOpen}
        title={editingProxyId ? "编辑反向代理服务" : "添加反向代理服务"}
        widthClassName="w-[min(92vw,44rem)]"
        bodyClassName="space-y-3.5 px-5 py-4"
        footer={
          <div className="flex justify-end gap-2">
            <GlassButton size="sm" onClick={() => setProxyDialogOpen(false)}>
              取消
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={savingProxy}
              onClick={() => void handleSaveProxy()}
            >
              {savingProxy ? "保存中…" : "保存"}
            </GlassButton>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">服务名称 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={pName}
              onValueChange={setPName}
              placeholder="例如 NAS 管理面板"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">网关监听端口</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={pListenPort}
              onValueChange={setPListenPort}
              placeholder="80 或 443"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <span className="text-xs opacity-65">访问域名（多个用逗号分隔）*</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={pDomains}
              onValueChange={setPDomains}
              placeholder="nas.example.com"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">内网目标地址 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={pUpstreamHost}
              onValueChange={setPUpstreamHost}
              placeholder="192.168.10.20"
            />
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-2.5">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs opacity-65">目标端口 *</span>
              <GlassInput
                size="sm"
                clearable={false}
                className="w-full!"
                value={pUpstreamPort}
                onValueChange={setPUpstreamPort}
                placeholder="5000"
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs opacity-65">最大请求体</span>
              <GlassInput
                size="sm"
                clearable={false}
                className="w-full!"
                value={pMaxBody}
                onValueChange={setPMaxBody}
                placeholder="100m / 0"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-0.5">
          <div className="flex items-center gap-2">
            <span className="text-xs opacity-65">内网协议</span>
            <GlassTabs
              aria-label="内网协议"
              size="sm"
              value={pScheme}
              onValueChange={(v) => setPScheme(v as "http" | "https")}
              options={[
                { value: "http", label: "HTTP" },
                { value: "https", label: "HTTPS" },
              ]}
            />
          </div>
          <GlassCheckbox
            size="sm"
            checked={pWebsocket}
            onChange={setPWebsocket}
            label="支持 WebSocket"
          />
          <GlassCheckbox
            size="sm"
            checked={pSslEnabled}
            onChange={(checked) => {
              setPSslEnabled(checked);
              if (checked && pListenPort === "80") setPListenPort("443");
              if (!checked && pListenPort === "443") setPListenPort("80");
            }}
            label="启用 SSL / HTTPS"
          />
        </div>

        {pSslEnabled ? (
          <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 dark:border-white/10 dark:bg-white/[0.04]">
            <GlassSelect
              label="绑定全局 SSL 证书"
              value={pSslCertId || "__none__"}
              onValueChange={(v) => setPSslCertId(!v || v === "__none__" ? "" : v)}
              options={certSelectOptions}
              className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:text-xs!"
            />
            <div className="flex flex-wrap items-center gap-4">
              <GlassCheckbox
                size="sm"
                checked={pForceHttps}
                onChange={setPForceHttps}
                label="强制 HTTP 跳转 HTTPS"
              />
              <GlassCheckbox size="sm" checked={pHttp2} onChange={setPHttp2} label="启用 HTTP/2" />
              <GlassCheckbox size="sm" checked={pHsts} onChange={setPHsts} label="启用 HSTS" />
            </div>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">自定义 Nginx location 指令（可选）</span>
          <textarea
            rows={2}
            value={pCustomNginx}
            onChange={(e) => setPCustomNginx(e.target.value)}
            placeholder="例如 proxy_read_timeout 300s;"
            className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-2.5 font-mono text-xs outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
          />
        </div>
      </DraggableGlassDialog>

      {/* 端口转发新增/编辑弹窗 */}
      <DraggableGlassDialog
        open={streamDialogOpen}
        onOpenChange={setStreamDialogOpen}
        title={editingStreamId ? "编辑端口转发" : "添加 TCP/UDP 端口转发"}
        widthClassName="w-[min(92vw,36rem)]"
        bodyClassName="space-y-3.5 px-5 py-4"
        footer={
          <div className="flex justify-end gap-2">
            <GlassButton size="sm" onClick={() => setStreamDialogOpen(false)}>
              取消
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={savingStream}
              onClick={() => void handleSaveStream()}
            >
              {savingStream ? "保存中…" : "保存"}
            </GlassButton>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <span className="text-xs opacity-65">规则名称 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={sName}
              onValueChange={setSName}
              placeholder="例如 远程桌面 / Minecraft"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">网关监听端口 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={sListenPort}
              onValueChange={setSListenPort}
              placeholder="13389"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">超时时间</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={sTimeout}
              onValueChange={setSTimeout}
              placeholder="300s"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">目标内网 IP *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={sUpstreamHost}
              onValueChange={setSUpstreamHost}
              placeholder="192.168.10.50"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">目标内网端口 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={sUpstreamPort}
              onValueChange={setSUpstreamPort}
              placeholder="3389"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs opacity-65">转发协议</span>
          <GlassTabs
            aria-label="转发协议"
            size="sm"
            value={sProtocol}
            onValueChange={(v) => setSProtocol(v as StreamProtocol)}
            options={[
              { value: "tcp", label: "TCP" },
              { value: "udp", label: "UDP" },
              { value: "both", label: "TCP + UDP" },
            ]}
          />
        </div>
      </DraggableGlassDialog>

      {/* SSL 证书新增 / ACME 签发 / DDNS-Go 导入弹窗 */}
      <DraggableGlassDialog
        open={certDialogOpen}
        onOpenChange={setCertDialogOpen}
        title={editingCertId ? "编辑 SSL 证书" : "添加 / 签发全局 SSL 证书"}
        subtitle="由当前 Node 后端统一签发与保管，下发时自动推送到所有勾选的 Nginx 节点"
        widthClassName="w-[min(92vw,44rem)]"
        bodyClassName="space-y-3.5 px-5 py-4"
        footer={
          <div className="flex justify-end gap-2">
            <GlassButton size="sm" onClick={() => setCertDialogOpen(false)}>
              取消
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={savingCert}
              onClick={() => void handleSaveCert()}
            >
              {savingCert ? "保存中…" : "保存证书"}
            </GlassButton>
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs opacity-65">证书来源</span>
          <GlassTabs
            aria-label="证书来源"
            size="sm"
            value={cSource}
            onValueChange={(v) => setCSource(v as "acme" | "manual")}
            options={[
              { value: "acme", label: "ACME DNS-01 自动签发" },
              { value: "manual", label: "手动上传 PEM" },
            ]}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">证书名称 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={cName}
              onValueChange={setCName}
              placeholder="例如 家庭泛域名证书"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">联系邮箱（可选）</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={cEmail}
              onValueChange={setCEmail}
              placeholder="admin@example.com"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <span className="text-xs opacity-65">证书域名（支持泛域名，逗号分隔）*</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={cDomains}
              onValueChange={setCDomains}
              placeholder="*.example.com, example.com"
            />
          </div>
        </div>

        {cSource === "acme" ? (
          <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 dark:border-white/10 dark:bg-white/[0.04]">
            {hosts.length > 0 ? (
              <div className="flex flex-wrap items-end justify-between gap-2.5 border-b border-slate-900/8 pb-3 dark:border-white/10">
                <div className="min-w-0 flex-1">
                  <GlassSelect
                    label="复用节点 DDNS-Go 配置"
                    value={ddnsHostId}
                    onValueChange={(v) => {
                      if (v) setDdnsHostId(v);
                    }}
                    options={hostSelectOptions}
                    className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:text-xs!"
                  />
                </div>
                <GlassButton
                  size="sm"
                  className="h-9! shrink-0 px-3.5!"
                  disabled={importingDdns || !ddnsHostId}
                  onClick={() => void handleImportDdnsGo()}
                >
                  {importingDdns ? "读取中…" : "从 DDNS-Go 导入凭证"}
                </GlassButton>
              </div>
            ) : null}

            {(() => {
              const providerMeta = getDnsProviderMeta(cProvider);
              return (
                <>
                  <div className="min-w-0">
                    <GlassSelect
                      label="DNS 服务商"
                      className="w-full!"
                      value={cProvider}
                      onValueChange={(v) => {
                        if (v) setCProvider(v as DnsProviderId);
                      }}
                      options={DNS_PROVIDERS.map((p) => ({
                        value: p.id,
                        label: p.label,
                      }))}
                    />
                  </div>

                  {providerMeta?.authMode === "token" ? (
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="text-xs opacity-65">
                        {providerMeta.tokenLabel ?? "API Token"}
                      </span>
                      <GlassInput
                        size="sm"
                        clearable={false}
                        className="w-full! font-mono"
                        value={cApiToken}
                        onValueChange={setCApiToken}
                        placeholder={providerMeta.tokenPlaceholder ?? "输入 API Token"}
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-xs opacity-65">
                          {providerMeta?.idLabel ?? "AccessKey ID"}
                        </span>
                        <GlassInput
                          size="sm"
                          clearable={false}
                          className="w-full! font-mono"
                          value={cKeyId}
                          onValueChange={setCKeyId}
                          placeholder={providerMeta?.idPlaceholder ?? "输入 ID / Key"}
                        />
                      </div>
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-xs opacity-65">
                          {providerMeta?.secretLabel ?? "AccessKey Secret"}
                        </span>
                        <GlassInput
                          size="sm"
                          clearable={false}
                          className="w-full! font-mono"
                          value={cKeySecret}
                          onValueChange={setCKeySecret}
                          placeholder={providerMeta?.secretPlaceholder ?? "输入 Secret / Token"}
                        />
                      </div>
                    </div>
                  )}
                  <div className="flex items-center justify-between border-t border-slate-900/8 pt-3 dark:border-white/10">
                    <div>
                      <div className="text-xs font-medium">过期前 7 日自动续签</div>
                      <div className="text-[11px] opacity-60">
                        后台每 6 小时自动检测证书到期时间，不足 7 天时触发 ACME DNS-01 续签
                      </div>
                    </div>
                    <GlassSwitch size="sm" label="" checked={cAutoRenew} onChange={setCAutoRenew} />
                  </div>
                </>
              );
            })()}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs opacity-65">证书链 Fullchain PEM *</span>
              <textarea
                rows={3}
                value={cCertPem}
                onChange={(e) => setCCertPem(e.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----"
                className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-2.5 font-mono text-[11px] outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs opacity-65">私钥 Private Key PEM *</span>
              <textarea
                rows={3}
                value={cKeyPem}
                onChange={(e) => setCKeyPem(e.target.value)}
                placeholder="-----BEGIN PRIVATE KEY-----"
                className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-2.5 font-mono text-[11px] outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
              />
            </div>
          </div>
        )}
      </DraggableGlassDialog>

      {/* Nginx 配置预览弹窗 */}
      <DraggableGlassDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title="全局 Nginx 配置预览"
        subtitle="以下配置将在下发时统一写入所有勾选节点并校验重载"
        widthClassName="w-[min(92vw,46rem)]"
        bodyClassName="space-y-3 px-5 py-4"
      >
        <GlassTabs
          aria-label="Nginx 配置预览类型"
          size="sm"
          value={previewKind}
          onValueChange={(v) => setPreviewKind(v as "http" | "stream")}
          options={[
            { value: "http", label: "HTTP 反向代理 (hnc-services.conf)" },
            { value: "stream", label: "Stream 端口转发 (hnc-stream.conf)" },
          ]}
        />
        <pre className="max-h-96 overflow-auto rounded-2xl border border-slate-900/10 bg-slate-950/90 p-4 font-mono text-[11.5px] leading-relaxed text-slate-200 dark:border-white/10">
          {previewKind === "http" ? httpConfig : streamConfig}
        </pre>
      </DraggableGlassDialog>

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
