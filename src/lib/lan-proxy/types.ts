/**
 * 内网反向代理注册表：控制台自带的泛域名隧道（:3001）所代理的内网 Web 服务登记表。
 *
 * 一条记录就是「名称 + 内网地址 + 端口 + 协议 + 路径」，其余都是推导结果。
 * 与 `/services` 的「Nginx 服务管理」完全独立：后者生成 nginx 配置经 SSH 下发到远端网关，
 * 本模块只描述「控制台要替我打开哪个内网服务、它的内网地址是什么」。
 *
 * 访问形态不是记录的字段，而是由控制台的访问上下文自动决定：
 * - 以 IP 访问控制台 → 浏览器直连注册的内网地址；
 * - 以域名访问控制台 → 经 `*.domain` 泛域名子域由面板进程转发到该内网地址。
 */

/** auto = 由各功能模块自动注册；manual = 用户手动添加 */
export type LanServiceSource = "auto" | "manual";

export type LanServiceRecord = {
  id: string;
  name: string;
  description?: string;
  source: LanServiceSource;
  /** 自动注册幂等键，如 `software:<hostId>:<softwareId>`；手动记录为空 */
  originKey?: string;
  /** 用户在界面上改过 → 自动注册不再覆盖字段，也不会被扫描清理 */
  customized?: boolean;
  /** 关联的 SSH 主机，可选。仅用于地址留空时推导内网地址与列表展示 */
  hostId?: string;
  /** 内网地址（IP 或域名）。留空 = 跟随 hostId 的首个有效连接端点 */
  host?: string;
  port: number;
  scheme: "http" | "https";
  /** 初始路径，始终以 `/` 开头；允许自带查询串，如 `/ui/?token=abc` */
  initialPath: string;
  /** 仅由自动注册的代码写入，UI 不展示也不编辑 */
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

/** 注册表记录 + 解析期派生信息（派生字段不落盘） */
export type LanServiceView = LanServiceRecord & {
  /** 已合并查询参数的入口路径 */
  entryPath: string;
  /** 解析出的实际上游地址；解析失败为 null */
  resolvedHost: string | null;
  /** 地址展示文案：实际地址，或「跟随主机端点」 */
  hostDisplay: string;
  /** 浏览器内网直连地址（以 IP 形态访问控制台时使用） */
  directUrl: string | null;
  endpointLabel?: string;
  hostName?: string;
  /** 解析失败原因，UI 直接展示 */
  resolveError?: string;
};

/** 当前控制台访问形态，决定内网服务走直连还是泛域名反代 */
export type LanProxyAccessContext =
  | { deliveryMode: "subdomain"; proto: "https"; domain: string }
  | { deliveryMode: "direct-lan"; proto: "http" | "https"; host: string };

/** 手动新增/编辑入参 */
export type LanServiceUpsertInput = {
  id?: string;
  name: string;
  description?: string;
  host?: string;
  hostId?: string;
  port: number;
  scheme?: "http" | "https";
  initialPath?: string;
  proxyEnabled?: boolean;
};

/** 模块自动注册入参 */
export type LanServiceAutoUpsertInput = {
  originKey: string;
  name: string;
  description?: string;
  host?: string;
  hostId?: string;
  port: number;
  scheme?: "http" | "https";
  initialPath?: string;
  /** 由服务定义决定是否需要预填参数，UI 不提供入口 */
  query?: string;
};

export const MAX_LAN_SERVICES = 200;
