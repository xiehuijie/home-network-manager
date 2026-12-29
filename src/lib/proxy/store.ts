import { randomBytes, randomUUID } from "node:crypto";

import {
  appendDeployHistory,
  createDeployHistoryEntry,
  type ConfigFileSnapshot,
} from "../deploy/history-types";
import { JsonFileStore } from "../storage/json-store";
import { DATA_FILES } from "../storage/registry";
import type {
  ProxyGlobalConfig,
  ProxyNodeCapability,
  ProxyNodeDeployResult,
  ProxySubscriptionProvider,
  TransparentProxyWorkspaceState,
} from "./types";

export function createDefaultProxyConfig(): ProxyGlobalConfig {
  return {
    mode: "rule",
    mixedPort: 7890,
    allowLan: true,
    ipv6: false,
    logLevel: "info",
    tunEnabled: true,
    tunStack: "mixed",
    tunDevice: "Mihomo",
    autoRoute: true,
    autoDetectInterface: true,
    strictRoute: false,
    dnsEnabled: true,
    dnsListenPort: 53,
    dnsEnhancedMode: "fake-ip",
    fakeIpRange: "198.18.0.1/16",
    defaultNameservers: ["223.5.5.5", "119.29.29.29"],
    directNameservers: ["223.5.5.5", "119.29.29.29"],
    proxyNameservers: ["https://dns.cloudflare.com/dns-query", "https://dns.google/dns-query"],
    externalControllerBind: "0.0.0.0",
    externalControllerPort: 9090,
    secret: randomBytes(12).toString("hex"),
    uiChoice: "zashboard",
    customRulesText: "",
    adblockEnabled: false,
    adblockPreset: "antiad",
    adblockAction: "REJECT",
    customAdblockProviders: [],
    dnsHostEntries: [],
    nameserverPolicyEntries: [],
    rawYamlOverrideEnabled: false,
    rawYamlOverride: "",
  };
}

function createDefaultWorkspace(): TransparentProxyWorkspaceState {
  return {
    version: 1,
    targetHostIds: [],
    capabilities: {},
    config: createDefaultProxyConfig(),
    subscriptions: [],
    updatedAt: new Date().toISOString(),
  };
}

/** 兼容历史数据的归一化：缺失的去广告 / 内网解析字段一律回落到空集合 */
export function normalizeProxyWorkspace(raw: unknown): TransparentProxyWorkspaceState {
  const parsed = (
    raw && typeof raw === "object" ? raw : {}
  ) as Partial<TransparentProxyWorkspaceState>;
  const defaults = createDefaultProxyConfig();
  const rawConfig = (
    parsed.config && typeof parsed.config === "object" ? parsed.config : {}
  ) as Partial<ProxyGlobalConfig>;
  return {
    version: typeof parsed.version === "number" ? parsed.version : 1,
    targetHostIds: Array.isArray(parsed.targetHostIds) ? parsed.targetHostIds : [],
    capabilities:
      parsed.capabilities && typeof parsed.capabilities === "object" ? parsed.capabilities : {},
    config: {
      ...defaults,
      ...rawConfig,
      customAdblockProviders: Array.isArray(rawConfig.customAdblockProviders)
        ? rawConfig.customAdblockProviders
        : [],
      dnsHostEntries: Array.isArray(rawConfig.dnsHostEntries) ? rawConfig.dnsHostEntries : [],
      nameserverPolicyEntries: Array.isArray(rawConfig.nameserverPolicyEntries)
        ? rawConfig.nameserverPolicyEntries
        : [],
    },
    subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
    lastDeploy: parsed.lastDeploy,
    deployHistory: Array.isArray(parsed.deployHistory) ? parsed.deployHistory : [],
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
  };
}

const proxyStore = new JsonFileStore<TransparentProxyWorkspaceState>({
  filename: DATA_FILES.transparentProxy,
  createDefault: createDefaultWorkspace,
  normalize: normalizeProxyWorkspace,
});

export function readTransparentProxyWorkspace(): TransparentProxyWorkspaceState {
  return proxyStore.read();
}

/**
 * 清理已删除 SSH 主机在透明代理工作区中的残留勾选与能力缓存。
 */
export function pruneOrphanedProxyHosts(validHostIds: Set<string>): TransparentProxyWorkspaceState {
  const state = readTransparentProxyWorkspace();
  const nextIds = state.targetHostIds.filter((id) => validHostIds.has(id));
  const nextCapabilities: Record<string, ProxyNodeCapability> = {};
  let capChanged = false;
  for (const [hostId, cap] of Object.entries(state.capabilities)) {
    if (validHostIds.has(hostId)) {
      nextCapabilities[hostId] = cap;
    } else {
      capChanged = true;
    }
  }
  if (nextIds.length === state.targetHostIds.length && !capChanged) {
    return state;
  }
  return writeTransparentProxyWorkspace({
    ...state,
    targetHostIds: nextIds,
    capabilities: nextCapabilities,
    updatedAt: new Date().toISOString(),
  });
}

function writeTransparentProxyWorkspace(
  state: TransparentProxyWorkspaceState,
): TransparentProxyWorkspaceState {
  proxyStore.write(state);
  return state;
}

export function setProxyTargetHosts(hostIds: string[]): TransparentProxyWorkspaceState {
  const state = readTransparentProxyWorkspace();
  const deduped = Array.from(new Set(hostIds.map((id) => id.trim()).filter(Boolean)));
  return writeTransparentProxyWorkspace({
    ...state,
    version: state.version + 1,
    targetHostIds: deduped,
    updatedAt: new Date().toISOString(),
  });
}

export function updateProxyGlobalConfig(
  patch: Partial<ProxyGlobalConfig>,
): TransparentProxyWorkspaceState {
  const state = readTransparentProxyWorkspace();
  return writeTransparentProxyWorkspace({
    ...state,
    version: state.version + 1,
    config: {
      ...state.config,
      ...patch,
    },
    updatedAt: new Date().toISOString(),
  });
}

export function upsertProxySubscription(input: {
  id?: string;
  name: string;
  url: string;
  enabled?: boolean;
  intervalSeconds?: number;
  healthCheckUrl?: string;
}): TransparentProxyWorkspaceState {
  const state = readTransparentProxyWorkspace();
  const now = new Date().toISOString();
  const name = input.name.trim();
  const url = input.url.trim();
  if (!name) throw new Error("请填写订阅名称。");
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("订阅链接必须以 http:// 或 https:// 开头。");
  }

  const existingIdx = input.id ? state.subscriptions.findIndex((s) => s.id === input.id) : -1;
  const record: ProxySubscriptionProvider = {
    id: existingIdx >= 0 ? state.subscriptions[existingIdx].id : randomUUID(),
    name,
    url,
    enabled: input.enabled ?? true,
    intervalSeconds: Math.max(300, Math.trunc(input.intervalSeconds ?? 3600)),
    healthCheckUrl: input.healthCheckUrl?.trim() || "https://www.gstatic.com/generate_204",
    createdAt: existingIdx >= 0 ? state.subscriptions[existingIdx].createdAt : now,
    updatedAt: now,
  };

  const nextSubs =
    existingIdx >= 0
      ? state.subscriptions.map((s, i) => (i === existingIdx ? record : s))
      : [...state.subscriptions, record];

  return writeTransparentProxyWorkspace({
    ...state,
    version: state.version + 1,
    subscriptions: nextSubs,
    updatedAt: now,
  });
}

export function deleteProxySubscription(id: string): TransparentProxyWorkspaceState {
  const state = readTransparentProxyWorkspace();
  return writeTransparentProxyWorkspace({
    ...state,
    version: state.version + 1,
    subscriptions: state.subscriptions.filter((s) => s.id !== id),
    updatedAt: new Date().toISOString(),
  });
}

export function saveProxyNodeCapabilities(
  updates: Record<string, ProxyNodeCapability>,
): TransparentProxyWorkspaceState {
  const state = readTransparentProxyWorkspace();
  return writeTransparentProxyWorkspace({
    ...state,
    capabilities: {
      ...state.capabilities,
      ...updates,
    },
    updatedAt: new Date().toISOString(),
  });
}

export function saveProxyDeployResults(
  results: ProxyNodeDeployResult[],
  files: ConfigFileSnapshot[] = [],
): TransparentProxyWorkspaceState {
  const state = readTransparentProxyWorkspace();
  const deployedAt = new Date().toISOString();
  const overallOk = results.length > 0 && results.every((r) => r.ok);
  const okCount = results.filter((r) => r.ok).length;
  const entry = createDeployHistoryEntry({
    module: "proxy",
    deployedAt,
    overallOk,
    summary: overallOk
      ? `成功下发 Mihomo 配置至 ${okCount}/${results.length} 台节点`
      : `部分失败：成功 ${okCount}/${results.length} 台透明代理节点`,
    nodeResults: results.map((r) => ({
      hostId: r.hostId,
      hostName: r.hostName,
      ok: r.ok,
      stdout: r.log,
      error: r.error,
    })),
    files,
  });

  return writeTransparentProxyWorkspace({
    ...state,
    lastDeploy: {
      deployedAt,
      overallOk,
      results,
    },
    deployHistory: appendDeployHistory(state.deployHistory, entry),
    updatedAt: deployedAt,
  });
}
