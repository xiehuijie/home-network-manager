import type { DeployHistoryEntry } from "../deploy/history-types";

export type ProxyServiceConfig = {
  id: string;
  name: string;
  enabled: boolean;
  /** 绑定的域名列表，如 ["nas.example.com"] */
  domains: string[];
  /** 网关监听端口（非 SSL 默认 80，启用 SSL 默认 443） */
  listenPort: number;
  /** 目标内网服务协议 */
  upstreamScheme: "http" | "https";
  /** 目标内网 IP 或主机名 */
  upstreamHost: string;
  /** 目标内网端口 */
  upstreamPort: number;
  /** 启用 WebSocket 代理支持 */
  websocketSupport: boolean;
  /** 是否启用 SSL/TLS */
  sslEnabled: boolean;
  /** 关联的全局托管 SSL 证书 ID */
  sslCertId?: string;
  /** 强制 HTTP(80) 跳转 HTTPS */
  forceHttps: boolean;
  /** 启用 HTTP/2 */
  http2: boolean;
  /** 启用 HSTS */
  hsts: boolean;
  /** 允许最大请求体大小，例如 100m / 0（不限制） */
  clientMaxBodySize?: string;
  /** 附加自定义 Nginx location 指令 */
  customNginxConfig?: string;
  createdAt: string;
  updatedAt: string;
};

export type StreamProtocol = "tcp" | "udp" | "both";

export type StreamForwardConfig = {
  id: string;
  name: string;
  enabled: boolean;
  /** 网关监听端口 */
  listenPort: number;
  protocol: StreamProtocol;
  upstreamHost: string;
  upstreamPort: number;
  proxyTimeout?: string;
  createdAt: string;
  updatedAt: string;
};

/**
 * 支持的 9 个 DNS 服务商（对齐 DDNS-Go 配置命名）：
 * - alidns: 阿里云
 * - aliesa: 阿里云 ESA
 * - tencentcloud: 腾讯云
 * - dnspod: DnsPod
 * - cloudflare: Cloudflare
 * - huaweicloud: 华为云
 * - baiducloud: 百度云
 * - volcengine: 火山引擎 (TrafficRoute)
 * - godaddy: GoDaddy
 */
export type DnsProviderId =
  | "alidns"
  | "aliesa"
  | "tencentcloud"
  | "dnspod"
  | "cloudflare"
  | "huaweicloud"
  | "baiducloud"
  | "volcengine"
  | "godaddy";

export type DnsProviderCredentials = {
  provider: DnsProviderId;
  /** AccessKey ID / SecretId / DNSPod ID / GoDaddy Key */
  accessKeyId?: string;
  /** AccessKey Secret / SecretKey / DNSPod Token / GoDaddy Secret */
  accessKeySecret?: string;
  /** Cloudflare API Token */
  apiToken?: string;
};

export type SslCertificateRecord = {
  id: string;
  name: string;
  domains: string[];
  source: "acme" | "manual";
  email?: string;
  dnsProvider?: DnsProviderId;
  dnsCredentials?: DnsProviderCredentials;
  /** 是否开启到期前 7 日自动续签（仅 ACME 证书有效，默认 true） */
  autoRenew?: boolean;
  status: "valid" | "pending" | "issuing" | "error";
  issuer?: string;
  notBefore?: string;
  notAfter?: string;
  lastIssuedAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
};

export type SslCertificatePublic = SslCertificateRecord & {
  hasCertFiles: boolean;
  hasDnsCredentials: boolean;
};

export type ServiceNodeDeployResult = {
  hostId: string;
  hostName: string;
  ok: boolean;
  deployedAt: string;
  log: string;
  error?: string;
};

export type ServiceLogCollectSummary = {
  collectedAt: string;
  insertedHttp: number;
  insertedStream: number;
  errors: string[];
};

export type NginxHostCapability = {
  hostId: string;
  hostName: string;
  checkedAt: string;
  ok: boolean;
  nginxInstalled: boolean;
  nginxVersion?: string;
  versionOk: boolean;
  hasSslModule: boolean;
  hasHttp2Module: boolean;
  hasStreamModule: boolean;
  nginxConfExists: boolean;
  confDIncluded: boolean;
  configTestOk: boolean;
  serviceActive: boolean;
  warnings: string[];
  message: string;
};

export type ServicesWorkspaceState = {
  version: number;
  /** 选定参与统一配置下发与流量采集的 Nginx 节点主机 ID */
  targetHostIds: string[];
  /** 各主机 Nginx 能力校验结果缓存 */
  capabilities: Record<string, NginxHostCapability>;
  proxies: ProxyServiceConfig[];
  streams: StreamForwardConfig[];
  certificates: SslCertificateRecord[];
  lastDeploy?: {
    deployedAt: string;
    overallOk: boolean;
    results: ServiceNodeDeployResult[];
  };
  /** 历次 Nginx 配置下发归档记录 */
  deployHistory?: DeployHistoryEntry[];
  lastCollect?: ServiceLogCollectSummary;
  updatedAt: string;
};

export type HttpAccessLogEntry = {
  id?: number;
  ts: number;
  hostId: string;
  hostName: string;
  serviceId: string;
  serviceName: string;
  domain: string;
  clientIp: string;
  method: string;
  uri: string;
  status: number;
  requestTimeMs: number;
  upstreamTimeMs: number;
  bytesSent: number;
  requestLength: number;
  userAgent: string;
  referer: string;
};

export type StreamAccessLogEntry = {
  id?: number;
  ts: number;
  hostId: string;
  hostName: string;
  serviceId: string;
  serviceName: string;
  clientIp: string;
  protocol: string;
  status: string;
  sessionTimeMs: number;
  bytesSent: number;
  bytesReceived: number;
  upstreamAddr: string;
};

export type TrafficStatusGroupFilter = "all" | "2xx" | "3xx" | "4xx" | "5xx";
export type TrafficSortBy = "ts" | "latency" | "bytes";
export type TrafficSortDir = "asc" | "desc";

export type TrafficStatsQuery = {
  serviceId?: string;
  hostId?: string;
  rangeHours?: number;
  kind?: "http" | "stream";
  search?: string;
  statusGroup?: TrafficStatusGroupFilter;
  sortBy?: TrafficSortBy;
  sortDir?: TrafficSortDir;
  page?: number;
  pageSize?: number;
  limit?: number;
};

export type TrafficStatsResponse = {
  rangeHours: number;
  pagination: {
    page: number;
    pageSize: number;
    totalHttp: number;
    totalStream: number;
  };
  summary: {
    totalRequests: number;
    errorRequests: number;
    uniqueIps: number;
    totalBytesSent: number;
    totalBytesReceived: number;
    avgLatencyMs: number;
  };
  timeline: Array<{
    bucket: string;
    requests: number;
    errors: number;
    bytes: number;
    avgLatencyMs: number;
  }>;
  statusBreakdown: Array<{ group: string; count: number }>;
  topServices: Array<{
    serviceId: string;
    serviceName: string;
    requests: number;
    bytes: number;
    avgLatencyMs: number;
  }>;
  topClients: Array<{ clientIp: string; requests: number; bytes: number }>;
  topUris: Array<{ uri: string; requests: number; avgLatencyMs: number }>;
  recentHttp: HttpAccessLogEntry[];
  recentStream: StreamAccessLogEntry[];
};

export type ImportedDdnsGoProfile = {
  provider: DnsProviderId;
  providerLabel: string;
  accessKeyId?: string;
  accessKeySecret?: string;
  apiToken?: string;
  domains: string[];
  sourcePath: string;
};
