import type { DeployHistoryEntry } from "../deploy/history-types";

export type ProxyRunMode = "rule" | "global" | "direct";
export type ProxyTunStack = "system" | "gvisor" | "mixed";
export type ProxyDnsEnhancedMode = "fake-ip" | "redir-host";
export type ProxyLogLevel = "info" | "warning" | "error" | "debug" | "silent";
export type ProxyUiChoice = "zashboard";

export type ProxySubscriptionProvider = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** 订阅自动更新周期（秒），默认 3600 */
  intervalSeconds: number;
  /** 节点延迟测速地址 */
  healthCheckUrl: string;
  createdAt: string;
  updatedAt: string;
};

export type ProxyGlobalConfig = {
  mode: ProxyRunMode;
  /** 本地混合代理端口（HTTP + SOCKS5），默认 7890 */
  mixedPort: number;
  allowLan: boolean;
  ipv6: boolean;
  logLevel: ProxyLogLevel;

  /** TUN 透明代理接管参数 */
  tunEnabled: boolean;
  tunStack: ProxyTunStack;
  tunDevice: string;
  autoRoute: boolean;
  autoDetectInterface: boolean;
  strictRoute: boolean;

  /** 内置 DNS 透明接管参数 */
  dnsEnabled: boolean;
  dnsListenPort: number;
  dnsEnhancedMode: ProxyDnsEnhancedMode;
  fakeIpRange: string;
  defaultNameservers: string[];
  directNameservers: string[];
  proxyNameservers: string[];

  /** External Controller & 可视化面板 */
  externalControllerBind: string;
  externalControllerPort: number;
  secret: string;
  uiChoice: ProxyUiChoice;

  /** 自定义前置分流规则（每行一条标准 Clash/Mihomo 规则） */
  customRulesText: string;

  /** 高级：启用完整 YAML 覆写模式 */
  rawYamlOverrideEnabled: boolean;
  rawYamlOverride: string;
};

export type ProxyNodeCapability = {
  hostId: string;
  hostName: string;
  checkedAt: string;
  ok: boolean;
  mihomoInstalled: boolean;
  mihomoVersion?: string;
  tunAvailable: boolean;
  ipForwardEnabled: boolean;
  serviceActive: boolean;
  uiInstalled: boolean;
  controllerReachable: boolean;
  dnsPort53Holder?: string;
  warnings: string[];
  message: string;
};

export type ProxyNodeDeployResult = {
  hostId: string;
  hostName: string;
  ok: boolean;
  deployedAt: string;
  log: string;
  error?: string;
};

export type TransparentProxyWorkspaceState = {
  version: number;
  /** 勾选作为透明代理网关的 SSH 主机 ID */
  targetHostIds: string[];
  /** 各主机透明代理环境能力校验缓存 */
  capabilities: Record<string, ProxyNodeCapability>;
  config: ProxyGlobalConfig;
  subscriptions: ProxySubscriptionProvider[];
  lastDeploy?: {
    deployedAt: string;
    overallOk: boolean;
    results: ProxyNodeDeployResult[];
  };
  /** 历次透明代理配置下发归档记录 */
  deployHistory?: DeployHistoryEntry[];
  updatedAt: string;
};
