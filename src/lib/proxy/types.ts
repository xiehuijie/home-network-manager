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

export type ProxyAdblockPreset = "antiad" | "blackmatrix7";
export type ProxyAdblockAction = "REJECT" | "REJECT-DROP";
export type ProxyRuleProviderBehavior = "domain" | "ipcidr" | "classical";

/** 去广告规则集（Mihomo rule-providers） */
export type ProxyAdblockProvider = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  behavior: ProxyRuleProviderBehavior;
  /** 规则集自动更新周期（秒），默认 86400 */
  intervalSeconds: number;
};

/** 静态内网域名解析条目（Mihomo hosts 段） */
export type ProxyDnsHostEntry = {
  id: string;
  domain: string;
  ips: string[];
  enabled: boolean;
};

/** 按域名指定上游 DNS 服务器条目（Mihomo dns.nameserver-policy） */
export type ProxyNameserverPolicyEntry = {
  id: string;
  /** 域名通配（`+.home.lan`）、精确域名或 `geosite:cn` / `rule-set:xxx` 形式 */
  matcher: string;
  servers: string[];
  enabled: boolean;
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

  /** 去广告：内置规则集 + 自定义 rule-providers，命中规则插在自定义规则之后 */
  adblockEnabled: boolean;
  adblockPreset: ProxyAdblockPreset;
  adblockAction: ProxyAdblockAction;
  customAdblockProviders: ProxyAdblockProvider[];

  /** 自定义内网域名解析：静态 hosts 映射与按域名指定上游 DNS */
  dnsHostEntries: ProxyDnsHostEntry[];
  nameserverPolicyEntries: ProxyNameserverPolicyEntry[];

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
