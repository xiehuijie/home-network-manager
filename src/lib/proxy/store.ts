import { randomBytes, randomUUID } from "node:crypto";

import { createJsonStore, type JsonStore } from "../storage/json-store";
import {
  fArray,
  fBoolean,
  fEnum,
  fNumber,
  fOptional,
  fRecord,
  fSane,
  fString,
  looseObject,
  object,
  withFallback,
  type Field,
} from "../storage/schema";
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
    strictRoute: true,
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
    rawYamlOverrideEnabled: false,
    rawYamlOverride: "",
  };
}

const configField: Field<ProxyGlobalConfig> = looseObject({
  mode: withFallback(
    fOptional(fEnum(["rule", "global", "direct"] as const)),
    () => "rule" as const,
  ),
  mixedPort: withFallback(fOptional(fNumber({ int: true, min: 1, max: 65535 })), () => 7890),
  allowLan: withFallback(fOptional(fBoolean()), () => true),
  ipv6: withFallback(fOptional(fBoolean()), () => false),
  logLevel: withFallback(
    fOptional(fEnum(["info", "warning", "error", "debug", "silent"] as const)),
    () => "info" as const,
  ),
  tunEnabled: withFallback(fOptional(fBoolean()), () => true),
  tunStack: withFallback(
    fOptional(fEnum(["system", "gvisor", "mixed"] as const)),
    () => "mixed" as const,
  ),
  tunDevice: withFallback(fOptional(fString({ nonEmpty: true })), () => "Mihomo"),
  autoRoute: withFallback(fOptional(fBoolean()), () => true),
  autoDetectInterface: withFallback(fOptional(fBoolean()), () => true),
  strictRoute: withFallback(fOptional(fBoolean()), () => true),
  dnsEnabled: withFallback(fOptional(fBoolean()), () => true),
  dnsListenPort: withFallback(fOptional(fNumber({ int: true, min: 1, max: 65535 })), () => 53),
  dnsEnhancedMode: withFallback(
    fOptional(fEnum(["fake-ip", "redir-host"] as const)),
    () => "fake-ip" as const,
  ),
  fakeIpRange: withFallback(fOptional(fString({ nonEmpty: true })), () => "198.18.0.1/16"),
  defaultNameservers: withFallback(
    fOptional(fArray(fString())),
    () => createDefaultProxyConfig().defaultNameservers,
  ),
  directNameservers: withFallback(
    fOptional(fArray(fString())),
    () => createDefaultProxyConfig().directNameservers,
  ),
  proxyNameservers: withFallback(
    fOptional(fArray(fString())),
    () => createDefaultProxyConfig().proxyNameservers,
  ),
  externalControllerBind: withFallback(fOptional(fString({ nonEmpty: true })), () => "0.0.0.0"),
  externalControllerPort: withFallback(
    fOptional(fNumber({ int: true, min: 1, max: 65535 })),
    () => 9090,
  ),
  secret: withFallback(fOptional(fString({ nonEmpty: true })), () =>
    randomBytes(12).toString("hex"),
  ),
  uiChoice: withFallback(
    fOptional(fEnum(["zashboard", "metacubexd"] as const)),
    () => "zashboard" as const,
  ),
  customRulesText: withFallback(fOptional(fString()), () => ""),
  rawYamlOverrideEnabled: withFallback(fOptional(fBoolean()), () => false),
  rawYamlOverride: withFallback(fOptional(fString()), () => ""),
});

const subscriptionField: Field<ProxySubscriptionProvider> = looseObject({
  id: fString({ nonEmpty: true }),
  name: fString(),
  url: fString(),
  enabled: withFallback(fOptional(fBoolean()), () => true),
  intervalSeconds: withFallback(fOptional(fNumber({ int: true, min: 300 })), () => 3600),
  healthCheckUrl: withFallback(
    fOptional(fString({ nonEmpty: true })),
    () => "https://www.gstatic.com/generate_204",
  ),
  createdAt: fString(),
  updatedAt: fString(),
});

const capabilityField: Field<ProxyNodeCapability> = looseObject({
  hostId: fString(),
  hostName: fString(),
  checkedAt: fString(),
  ok: fBoolean(),
  mihomoInstalled: fBoolean(),
  mihomoVersion: fOptional(fString()),
  tunAvailable: withFallback(fOptional(fBoolean()), () => false),
  ipForwardEnabled: withFallback(fOptional(fBoolean()), () => false),
  serviceActive: withFallback(fOptional(fBoolean()), () => false),
  uiInstalled: withFallback(fOptional(fBoolean()), () => false),
  controllerReachable: withFallback(fOptional(fBoolean()), () => false),
  dnsPort53Holder: fOptional(fString()),
  warnings: withFallback(fSane(fArray(fString())), () => []),
  message: withFallback(fOptional(fString()), () => ""),
});

const deployResultField: Field<ProxyNodeDeployResult> = looseObject({
  hostId: fString(),
  hostName: fString(),
  ok: fBoolean(),
  deployedAt: fString(),
  log: withFallback(fOptional(fString()), () => ""),
  error: fOptional(fString()),
});

const workspaceField: Field<TransparentProxyWorkspaceState> = object({
  version: withFallback(fOptional(fNumber({ int: true, min: 1 })), () => 1),
  targetHostIds: withFallback(fOptional(fArray(fString())), () => []),
  capabilities: withFallback(fOptional(fRecord(capabilityField)), () => ({})),
  config: withFallback(fOptional(configField), createDefaultProxyConfig),
  subscriptions: withFallback(fOptional(fArray(subscriptionField)), () => []),
  lastDeploy: fOptional(
    object({
      deployedAt: fString(),
      overallOk: fBoolean(),
      results: fArray(deployResultField),
    }),
  ),
  updatedAt: fString(),
});

const workspaceStore: JsonStore<TransparentProxyWorkspaceState> = createJsonStore(
  "transparent-proxy.json",
  workspaceField,
);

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

export function readTransparentProxyWorkspace(): TransparentProxyWorkspaceState {
  return workspaceStore.read() ?? createDefaultWorkspace();
}

function bumpAndWrite(
  mutator: (
    state: TransparentProxyWorkspaceState,
  ) => Omit<TransparentProxyWorkspaceState, "version" | "updatedAt">,
): Promise<TransparentProxyWorkspaceState> {
  const now = new Date().toISOString();
  return workspaceStore.mutate((current) => ({
    ...mutator(current ?? createDefaultWorkspace()),
    version: (current?.version ?? 0) + 1,
    updatedAt: now,
  }));
}

export function setProxyTargetHosts(hostIds: string[]): Promise<TransparentProxyWorkspaceState> {
  const deduped = Array.from(new Set(hostIds.map((id) => id.trim()).filter(Boolean)));
  return bumpAndWrite((state) => ({ ...state, targetHostIds: deduped }));
}

export function updateProxyGlobalConfig(
  patch: Partial<ProxyGlobalConfig>,
): Promise<TransparentProxyWorkspaceState> {
  return bumpAndWrite((state) => ({ ...state, config: { ...state.config, ...patch } }));
}

export function upsertProxySubscription(input: {
  id?: string;
  name: string;
  url: string;
  enabled?: boolean;
  intervalSeconds?: number;
  healthCheckUrl?: string;
}): Promise<TransparentProxyWorkspaceState> {
  const name = input.name.trim();
  const url = input.url.trim();
  if (!name) throw new Error("请填写订阅名称。");
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("订阅链接必须以 http:// 或 https:// 开头。");
  }

  const now = new Date().toISOString();
  return bumpAndWrite((state) => {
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
    return { ...state, subscriptions: nextSubs };
  });
}

export function deleteProxySubscription(id: string): Promise<TransparentProxyWorkspaceState> {
  return bumpAndWrite((state) => ({
    ...state,
    subscriptions: state.subscriptions.filter((s) => s.id !== id),
  }));
}

export function saveProxyNodeCapabilities(
  updates: Record<string, ProxyNodeCapability>,
): Promise<TransparentProxyWorkspaceState> {
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      capabilities: { ...state.capabilities, ...updates },
      updatedAt: new Date().toISOString(),
    };
  });
}

export function saveProxyDeployResults(
  results: ProxyNodeDeployResult[],
): Promise<TransparentProxyWorkspaceState> {
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      lastDeploy: {
        deployedAt: new Date().toISOString(),
        overallOk: results.length > 0 && results.every((r) => r.ok),
        results,
      },
      updatedAt: new Date().toISOString(),
    };
  });
}
