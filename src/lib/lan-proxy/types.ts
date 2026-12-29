/**
 * 内网反向代理注册表：控制台自带的进程内泛域名隧道（:3001）所代理的内网 Web 服务登记表。
 *
 * 与 `/services` 的「Nginx 服务管理」完全独立：后者生成 nginx 配置经 SSH 下发到远端网关，
 * 本模块只描述「控制台要替我打开哪个内网服务、上游地址如何解析」。
 */

/** auto = 由各功能模块自动注册；manual = 用户手动添加 */
export type LanServiceSource = "auto" | "manual";

/** ssh = 经目标主机的 SSH 隧道转发；direct = 控制台进程直连内网地址 */
export type LanServiceAccessMode = "ssh" | "direct";

/**
 * 上游主机地址解析策略：
 * - endpoint：取该 SSH 主机连接配置中的首个有效连接端点（优先局域网入口）
 * - loopback：固定 127.0.0.1，适用于只监听回环的服务
 * - custom：用户填写的内网地址，适用于路由器后台等非 SSH 主机上的服务
 */
export type LanServiceUpstreamHostPolicy = "endpoint" | "loopback" | "custom";

export type LanServiceCategory = "ddns" | "clash" | "docker" | "router" | "panel" | "other";

export const LAN_SERVICE_CATEGORIES: LanServiceCategory[] = [
  "ddns",
  "clash",
  "docker",
  "router",
  "panel",
  "other",
];

export const LAN_SERVICE_CATEGORY_LABELS: Record<LanServiceCategory, string> = {
  ddns: "DDNS",
  clash: "Clash/Mihomo",
  docker: "Docker",
  router: "路由器",
  panel: "管理面板",
  other: "其他",
};

export type LanServiceRecord = {
  id: string;
  name: string;
  description?: string;
  category?: LanServiceCategory;
  source: LanServiceSource;
  /** 自动注册幂等键，如 `software:<hostId>:<softwareId>`；手动记录为空 */
  originKey?: string;
  /** 用户在界面上改过 → 自动注册不再覆盖字段，也不会被扫描清理 */
  customized?: boolean;
  accessMode: LanServiceAccessMode;
  /** accessMode=ssh 或 upstreamHostPolicy=endpoint 时必填 */
  hostId?: string;
  upstreamHostPolicy: LanServiceUpstreamHostPolicy;
  /** upstreamHostPolicy=custom 时的内网 IP 或域名 */
  customHost?: string;
  port: number;
  scheme: "http" | "https";
  /** 初始路径，始终以 `/` 开头 */
  initialPath: string;
  /** 查询参数（不含前导 `?`），如 `pwd=abc123&lang=zh`，用于面板免登录预填 */
  query?: string;
  proxyEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** 自动注册来源最近一次上报时间 */
  lastSeenAt?: string;
};

export type LanProxyState = {
  version: number;
  services: LanServiceRecord[];
  updatedAt: string;
};

/**
 * 注册表记录 + 解析期派生信息（派生字段不落盘）。
 * 放在本文件是为了让前端只依赖纯类型，不会把 node:fs 等服务端模块带进客户端产物。
 */
export type LanServiceView = LanServiceRecord & {
  /** 已合并查询参数的入口路径 */
  entryPath: string;
  /** 解析出的实际上游地址；解析失败为 null */
  resolvedHost: string | null;
  /** 浏览器内网直连地址（以 IP 形态访问控制台时使用） */
  directUrl: string | null;
  endpointLabel?: string;
  hostName?: string;
  /** 解析失败原因，UI 直接展示 */
  resolveError?: string;
};

/** 当前控制台访问形态，决定内网服务走泛域名隧道还是内网直连 */
export type LanProxyAccessContext =
  | { deliveryMode: "subdomain"; proto: "https"; domain: string }
  | { deliveryMode: "direct-lan"; proto: "http" | "https"; host: string };

/** 手动新增/编辑入参 */
export type LanServiceUpsertInput = {
  id?: string;
  name: string;
  description?: string;
  category?: LanServiceCategory;
  accessMode: LanServiceAccessMode;
  hostId?: string;
  upstreamHostPolicy: LanServiceUpstreamHostPolicy;
  customHost?: string;
  port: number;
  scheme?: "http" | "https";
  initialPath?: string;
  query?: string;
  proxyEnabled?: boolean;
};

/** 模块自动注册入参 */
export type LanServiceAutoUpsertInput = {
  originKey: string;
  name: string;
  description?: string;
  category?: LanServiceCategory;
  accessMode: LanServiceAccessMode;
  hostId?: string;
  upstreamHostPolicy: LanServiceUpstreamHostPolicy;
  customHost?: string;
  port: number;
  scheme?: "http" | "https";
  initialPath?: string;
  query?: string;
};

export const MAX_LAN_SERVICES = 200;
