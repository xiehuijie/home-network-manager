import { readMeshWorkspace } from "../mesh/store";
import { readTransparentProxyWorkspace } from "../proxy/store";
import { readServicesWorkspace } from "../services/store";
import { queryTrafficStats } from "../services/traffic-db";
import { hostSoftwareService } from "../software/service";
import { sshHostMonitor } from "../ssh/monitor";
import { listSshHostRecords, toPublicHost } from "../ssh/store";
import type { SshHostPublic } from "../ssh/types";
import { routerMonitor } from "../router/monitor";
import { listRouterRecords } from "../router/store";
import type { RouterStatus } from "../router/types";

export type DashboardNodeSummary = {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  hostPublic: SshHostPublic;
  status: "online" | "connecting" | "offline" | "unknown";
  osVersion?: string;
  kernel?: string;
  uptimeSeconds?: number;
  loadAvg1m?: string;
  ipAddresses: string[];
  nicCount?: number;
  memoryUsedMb?: number;
  memoryTotalMb?: number;
  memoryPercent?: number;
  diskUsedGb?: number;
  diskTotalGb?: number;
  diskPercent?: number;
  collectedAt?: string;
  installedSoftwareCount: number;
  runningSoftwareCount: number;
  upgradableSoftwareCount: number;
  systemUpgradableCount: number;
  error?: string;
};

export type DashboardMeshLinkSummary = {
  fromHostId: string;
  toHostId: string;
  ok: boolean;
  latencyMs?: number;
};

export type DashboardOverview = {
  generatedAt: string;
  healthScore: number;
  healthLevel: "nominal" | "degraded" | "attention";
  alerts: Array<{ level: "warn" | "error"; module: string; message: string }>;
  nodes: {
    total: number;
    online: number;
    offline: number;
    avgMemoryPercent: number;
    avgDiskPercent: number;
    totalUpgradablePackages: number;
    items: DashboardNodeSummary[];
  };
  mesh: {
    nodeCount: number;
    clientCount: number;
    meshCidr: string;
    interfaceName: string;
    listenPort: number;
    roamingCidr: string;
    hubNodeName?: string;
    lastTestOverallOk?: boolean;
    lastTestedAt?: string;
    nodes: Array<{
      hostId: string;
      name: string;
      wireguardIp: string;
      lanCidr: string;
      isHub: boolean;
      ready: boolean;
    }>;
    links: DashboardMeshLinkSummary[];
  };
  services: {
    targetNodeCount: number;
    readyNodeCount: number;
    enabledProxies: number;
    totalProxies: number;
    enabledStreams: number;
    totalStreams: number;
    validCerts: number;
    totalCerts: number;
    expiringCerts: Array<{
      id: string;
      name: string;
      primaryDomain: string;
      daysLeft: number;
      notAfter: string;
    }>;
    lastDeployOk?: boolean;
    lastDeployedAt?: string;
    proxiesPreview: Array<{
      id: string;
      name: string;
      domain: string;
      listenPort: number;
      upstream: string;
      sslEnabled: boolean;
      enabled: boolean;
    }>;
    streamsPreview: Array<{
      id: string;
      name: string;
      protocol: string;
      listenPort: number;
      upstream: string;
      enabled: boolean;
    }>;
    traffic24h: {
      totalRequests: number;
      errorRequests: number;
      uniqueIps: number;
      totalBytesSent: number;
      totalBytesReceived: number;
      avgLatencyMs: number;
      timeline: Array<{ bucket: string; requests: number; errors: number; bytes: number }>;
      statusBreakdown: Array<{ group: string; count: number }>;
      topServices: Array<{
        serviceId: string;
        serviceName: string;
        requests: number;
        bytes: number;
        avgLatencyMs: number;
      }>;
    };
  };
  proxy: {
    targetNodeCount: number;
    readyNodeCount: number;
    runningNodeCount: number;
    mode: string;
    tunEnabled: boolean;
    dnsEnabled: boolean;
    dnsEnhancedMode: string;
    uiChoice: string;
    controllerPort: number;
    secret: string;
    enabledSubscriptions: number;
    totalSubscriptions: number;
    nodes: Array<{
      hostId: string;
      hostName: string;
      mihomoVersion?: string;
      serviceActive: boolean;
      uiInstalled: boolean;
      ok: boolean;
      message: string;
    }>;
  };
  routers: {
    total: number;
    online: number;
    offline: number;
    items: Array<{
      id: string;
      name: string;
      baseUrl: string;
      status: "online" | "offline" | "connecting" | "unknown";
      version?: string;
      model?: string;
      wanIp?: string;
      uptimeSeconds?: number;
      onlineClientCount?: number;
      upBps?: number;
      downBps?: number;
      error?: string;
      lastCheckedAt?: string;
    }>;
  };
};

/**
 * 聚合全站各模块（SSH 节点、软件管理、WireGuard 组网、Nginx 服务与 24h 流量、Mihomo 透明代理）的实时与缓存状态，
 * 用于仪表盘数据大屏毫秒级加载展示。
 */
export function buildDashboardOverview(): DashboardOverview {
  const now = Date.now();
  const hostRecords = listSshHostRecords();
  const runtimeStatuses = sshHostMonitor.getStatusesSnapshot();
  const hostNameMap = new Map(hostRecords.map((h) => [h.id, h.name]));

  // 1. 节点遥测与软件摘要
  let onlineCount = 0;
  let memSum = 0;
  let memSamples = 0;
  let diskSum = 0;
  let diskSamples = 0;
  let totalUpgradablePackages = 0;

  const nodeItems: DashboardNodeSummary[] = hostRecords.map((rec) => {
    const rt = runtimeStatuses[rec.id];
    const status = rt?.status ?? "unknown";
    if (status === "online") onlineCount += 1;
    const t = rt?.telemetry ?? rec.lastTelemetry;

    const memoryPercent =
      t?.memoryTotalMb && t.memoryUsedMb !== undefined && t.memoryTotalMb > 0
        ? Math.min(100, Math.round((t.memoryUsedMb / t.memoryTotalMb) * 100))
        : undefined;
    const diskPercent =
      t?.diskTotalGb && t.diskUsedGb !== undefined && t.diskTotalGb > 0
        ? Math.min(100, Math.round((t.diskUsedGb / t.diskTotalGb) * 100))
        : undefined;

    if (memoryPercent !== undefined) {
      memSum += memoryPercent;
      memSamples += 1;
    }
    if (diskPercent !== undefined) {
      diskSum += diskPercent;
      diskSamples += 1;
    }

    const swState = hostSoftwareService.getHostState(rec.id);
    const installedSoftwareCount = swState.software.filter((s) => s.installed).length;
    const runningSoftwareCount = swState.software.filter(
      (s) => s.installed && s.service.active === "active",
    ).length;
    const upgradableSoftwareCount = swState.software.filter((s) => s.upgradable).length;
    const systemUpgradableCount = swState.systemUpgradable.length;
    totalUpgradablePackages += systemUpgradableCount;

    const hostPublic = toPublicHost(rec);
    return {
      id: rec.id,
      name: rec.name,
      host: hostPublic.host,
      port: hostPublic.port,
      username: rec.username,
      hostPublic,
      status,
      osVersion: t?.osVersion,
      kernel: t?.kernel,
      uptimeSeconds: t?.uptimeSeconds,
      loadAvg1m: t?.loadAvg1m,
      ipAddresses: t?.ipAddresses ?? [],
      nicCount: t?.nicCount,
      memoryUsedMb: t?.memoryUsedMb,
      memoryTotalMb: t?.memoryTotalMb,
      memoryPercent,
      diskUsedGb: t?.diskUsedGb,
      diskTotalGb: t?.diskTotalGb,
      diskPercent,
      collectedAt: t?.collectedAt,
      installedSoftwareCount,
      runningSoftwareCount,
      upgradableSoftwareCount,
      systemUpgradableCount,
      error: rt?.error,
    };
  });

  // 2. WireGuard 组网摘要与链路拓扑
  const mesh = readMeshWorkspace();
  const hubNode = mesh.nodes.find((n) => n.isHub);
  const linkPairMap = new Map<string, DashboardMeshLinkSummary>();
  for (const check of mesh.lastTest?.pings ?? []) {
    if (check.targetType !== "tunnel") continue;
    const key = [check.fromHostId, check.toHostId]
      .toSorted((a, b) => a.localeCompare(b))
      .join("::");
    const existing = linkPairMap.get(key);
    if (!existing) {
      linkPairMap.set(key, {
        fromHostId: check.fromHostId,
        toHostId: check.toHostId,
        ok: check.ok,
        latencyMs: check.latencyMs,
      });
    } else {
      existing.ok = existing.ok && check.ok;
      if (check.latencyMs !== undefined && existing.latencyMs !== undefined) {
        existing.latencyMs = Math.round(((existing.latencyMs + check.latencyMs) / 2) * 10) / 10;
      } else if (check.latencyMs !== undefined) {
        existing.latencyMs = check.latencyMs;
      }
    }
  }

  // 3. Nginx 服务、SSL 证书与 24h 流量统计
  const svc = readServicesWorkspace();
  const svcReadyNodes = svc.targetHostIds.filter((id) => svc.capabilities[id]?.ok).length;
  const expiringCerts: DashboardOverview["services"]["expiringCerts"] = [];
  for (const cert of svc.certificates) {
    if (!cert.notAfter) continue;
    const expMs = Date.parse(cert.notAfter);
    if (!Number.isFinite(expMs)) continue;
    const daysLeft = Math.ceil((expMs - now) / (24 * 60 * 60 * 1000));
    if (daysLeft <= 30) {
      expiringCerts.push({
        id: cert.id,
        name: cert.name,
        primaryDomain: cert.domains[0] ?? cert.name,
        daysLeft,
        notAfter: cert.notAfter,
      });
    }
  }
  expiringCerts.sort((a, b) => a.daysLeft - b.daysLeft);

  let traffic24h: DashboardOverview["services"]["traffic24h"] = {
    totalRequests: 0,
    errorRequests: 0,
    uniqueIps: 0,
    totalBytesSent: 0,
    totalBytesReceived: 0,
    avgLatencyMs: 0,
    timeline: [],
    statusBreakdown: [],
    topServices: [],
  };
  try {
    const stats = queryTrafficStats({ rangeHours: 24, limit: 10 });
    traffic24h = {
      ...stats.summary,
      timeline: stats.timeline,
      statusBreakdown: stats.statusBreakdown,
      topServices: stats.topServices.slice(0, 5),
    };
  } catch {
    // SQLite 尚未初始化或只读时优雅降级
  }

  // 4. Mihomo 透明代理摘要
  const proxy = readTransparentProxyWorkspace();
  const proxyNodes = proxy.targetHostIds.map((hostId) => {
    const cap = proxy.capabilities[hostId];
    return {
      hostId,
      hostName: hostNameMap.get(hostId) ?? cap?.hostName ?? hostId,
      mihomoVersion: cap?.mihomoVersion,
      serviceActive: Boolean(cap?.serviceActive),
      uiInstalled: Boolean(cap?.uiInstalled),
      ok: Boolean(cap?.ok),
      message: cap?.message ?? "尚未执行环境检测",
    };
  });
  const proxyReadyCount = proxyNodes.filter((n) => n.ok).length;
  const proxyRunningCount = proxyNodes.filter((n) => n.serviceActive).length;

  // 4b. iKuai 路由器状态摘要
  const routerRecords = listRouterRecords();
  const routerStatuses = routerMonitor.getStatusesSnapshot();
  let routerOnline = 0;
  let routerOffline = 0;
  const routerItems = routerRecords.map((rec) => {
    const st: RouterStatus | undefined = routerStatuses[rec.id] ?? rec.lastStatus;
    const status = st?.status ?? "unknown";
    if (status === "online") routerOnline += 1;
    else if (status === "offline") routerOffline += 1;
    const sys = st?.system;
    return {
      id: rec.id,
      name: rec.name,
      baseUrl: rec.baseUrl,
      status,
      version: sys?.version,
      model: sys?.model,
      wanIp: st?.wanIp ?? sys?.wanIp,
      uptimeSeconds: st?.uptimeSeconds,
      onlineClientCount: st?.onlineClientCount,
      upBps: st?.traffic?.upBps,
      downBps: st?.traffic?.downBps,
      error: st?.error,
      lastCheckedAt: st?.lastCheckedAt,
    };
  });

  // 5. 综合健康评分与告警汇总
  const alerts: DashboardOverview["alerts"] = [];
  let score = 100;

  const offlineCount = hostRecords.length - onlineCount;
  if (hostRecords.length > 0 && offlineCount > 0) {
    score -= Math.min(35, Math.round((offlineCount / hostRecords.length) * 35));
    alerts.push({
      level: "error",
      module: "SSH 节点",
      message: `${offlineCount} 台主机当前离线或无法连接`,
    });
  }
  if (mesh.lastTest && !mesh.lastTest.overallOk) {
    score -= 15;
    alerts.push({
      level: "warn",
      module: "组网管理",
      message: "最近一次 WireGuard 互联测试存在异常链路",
    });
  }
  if (expiringCerts.some((c) => c.daysLeft <= 14)) {
    score -= 10;
    alerts.push({
      level: "warn",
      module: "SSL 证书",
      message: `${expiringCerts.filter((c) => c.daysLeft <= 14).length} 张证书将在 14 天内到期`,
    });
  }
  if (proxy.targetHostIds.length > 0 && proxyRunningCount < proxy.targetHostIds.length) {
    score -= 10;
    alerts.push({
      level: "warn",
      module: "透明代理",
      message: `${proxy.targetHostIds.length - proxyRunningCount} 台透明代理节点 Mihomo 未处于运行态`,
    });
  }
  if (
    traffic24h.totalRequests >= 20 &&
    traffic24h.errorRequests / traffic24h.totalRequests > 0.15
  ) {
    score -= 10;
    alerts.push({
      level: "warn",
      module: "网关流量",
      message: "过去 24h 网关 4xx/5xx 异常率偏高",
    });
  }

  if (routerRecords.length > 0 && routerOffline > 0) {
    score -= Math.min(20, routerOffline * 10);
    alerts.push({
      level: "error",
      module: "路由管理",
      message: `${routerOffline} 台路由器当前离线或无法连接`,
    });
  }

  score = Math.max(0, Math.min(100, score));
  const healthLevel: DashboardOverview["healthLevel"] =
    score >= 85 ? "nominal" : score >= 60 ? "degraded" : "attention";

  return {
    generatedAt: new Date(now).toISOString(),
    healthScore: score,
    healthLevel,
    alerts,
    nodes: {
      total: hostRecords.length,
      online: onlineCount,
      offline: offlineCount,
      avgMemoryPercent: memSamples > 0 ? Math.round(memSum / memSamples) : 0,
      avgDiskPercent: diskSamples > 0 ? Math.round(diskSum / diskSamples) : 0,
      totalUpgradablePackages,
      items: nodeItems,
    },
    mesh: {
      nodeCount: mesh.nodes.length,
      clientCount: mesh.clients.length,
      meshCidr: mesh.global.meshCidr,
      interfaceName: mesh.global.interfaceName,
      listenPort: mesh.global.listenPort,
      roamingCidr: mesh.roaming.roamingCidr,
      hubNodeName: hubNode?.name,
      lastTestOverallOk: mesh.lastTest?.overallOk,
      lastTestedAt: mesh.lastTest?.testedAt,
      nodes: mesh.nodes.map((n) => ({
        hostId: n.hostId,
        name: n.name,
        wireguardIp: n.wgAddress,
        lanCidr: n.lanCidr,
        isHub: n.isHub,
        ready: Boolean(mesh.capabilities[n.hostId]?.ok),
      })),
      links: Array.from(linkPairMap.values()),
    },
    services: {
      targetNodeCount: svc.targetHostIds.length,
      readyNodeCount: svcReadyNodes,
      enabledProxies: svc.proxies.filter((p) => p.enabled).length,
      totalProxies: svc.proxies.length,
      enabledStreams: svc.streams.filter((s) => s.enabled).length,
      totalStreams: svc.streams.length,
      validCerts: svc.certificates.filter((c) => c.status === "valid").length,
      totalCerts: svc.certificates.length,
      expiringCerts,
      lastDeployOk: svc.lastDeploy?.overallOk,
      lastDeployedAt: svc.lastDeploy?.deployedAt,
      proxiesPreview: svc.proxies.slice(0, 6).map((p) => ({
        id: p.id,
        name: p.name,
        domain: p.domains[0] ?? "-",
        listenPort: p.listenPort,
        upstream: `${p.upstreamScheme}://${p.upstreamHost}:${p.upstreamPort}`,
        sslEnabled: p.sslEnabled,
        enabled: p.enabled,
      })),
      streamsPreview: svc.streams.slice(0, 4).map((s) => ({
        id: s.id,
        name: s.name,
        protocol: s.protocol.toUpperCase(),
        listenPort: s.listenPort,
        upstream: `${s.upstreamHost}:${s.upstreamPort}`,
        enabled: s.enabled,
      })),
      traffic24h,
    },
    proxy: {
      targetNodeCount: proxy.targetHostIds.length,
      readyNodeCount: proxyReadyCount,
      runningNodeCount: proxyRunningCount,
      mode: proxy.config.mode,
      tunEnabled: proxy.config.tunEnabled,
      dnsEnabled: proxy.config.dnsEnabled,
      dnsEnhancedMode: proxy.config.dnsEnhancedMode,
      uiChoice: proxy.config.uiChoice,
      controllerPort: proxy.config.externalControllerPort,
      secret: proxy.config.secret,
      enabledSubscriptions: proxy.subscriptions.filter((s) => s.enabled).length,
      totalSubscriptions: proxy.subscriptions.length,
      nodes: proxyNodes,
    },
    routers: {
      total: routerRecords.length,
      online: routerOnline,
      offline: routerOffline,
      items: routerItems,
    },
  };
}
