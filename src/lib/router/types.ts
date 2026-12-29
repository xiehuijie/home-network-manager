/**
 * 路由管理（iKuai 主路由 / 局域网）数据模型。
 *
 * 首版仅支持 vendor="ikuai"（REST `/api/v4.0` + Bearer Token 认证），
 * 但保留 vendor 字段以便日后接入其它路由器连接方式。
 */

export type RouterVendor = "ikuai";

export type RouterConnectionStatus = "online" | "offline" | "connecting";

/**
 * iKuai `/monitoring/system` 返回体字段名在真机上尚未完全验证，
 * 因此所有字段可选并保留原始对象，便于展示与后续映射微调。
 */
export type RouterSystemInfo = {
  version?: string;
  model?: string;
  cpuPercent?: number;
  memoryUsedMb?: number;
  memoryTotalMb?: number;
  uptimeSeconds?: number;
  wanIp?: string;
  lanIp?: string;
  /** 原始返回，字段名真机未验证时用于排查与映射微调 */
  raw?: unknown;
};

export type RouterTraffic = {
  upBps?: number;
  downBps?: number;
};

export type RouterStatus = {
  routerId: string;
  status: RouterConnectionStatus;
  lastCheckedAt?: string;
  /** 离线或异常时展示的错误信息 */
  error?: string;
  /** 结构化错误码，如 iKuai 的 3007（Token 无效）/ 1008（会话过期） */
  errorCode?: string;
  system?: RouterSystemInfo;
  wanIp?: string;
  uptimeSeconds?: number;
  onlineClientCount?: number;
  traffic?: RouterTraffic;
  collectedAt?: string;
};

export type RouterRecord = {
  id: string;
  name: string;
  vendor: RouterVendor;
  /** 管理地址，形如 https://192.168.9.1（读取时去除末尾斜杠） */
  baseUrl: string;
  /** API Token，明文存于 0o600 文件（沿用 SSH 主机凭据约定） */
  token: string;
  tags: string[];
  description?: string;
  createdAt: string;
  updatedAt: string;
  lastConnectedAt?: string;
  /** 持久化最近一次成功采集的状态（离线或重启后仍可展示历史信息） */
  lastStatus?: RouterStatus;
};

/**
 * 暴露给前端的路由器视图。
 * 沿用 SSH 主机约定：自托管面板明文回显 token 便于编辑/复制，实际密钥仅存 0o600 文件。
 */
export type RouterPublic = RouterRecord;

export type RouterCreateInput = {
  name: string;
  vendor?: RouterVendor;
  baseUrl: string;
  token: string;
  tags?: string[];
  description?: string;
};

export type RouterUpdateInput = Partial<RouterCreateInput>;

export type RouterConnectionTestResult = {
  ok: boolean;
  latencyMs: number;
  system?: RouterSystemInfo;
  version?: string;
  /** 本次实际连通的管理地址 */
  baseUrl?: string;
  error?: string;
  errorCode?: string;
};

/** iKuai 列表统一分页结构 */
export type IkuaiListResult<T> = {
  items: T[];
  total?: number;
};

export type StaticRoute = {
  id: string | number;
  tagname?: string;
  dst_addr?: string;
  gateway?: string;
  netmask?: string;
  interface?: string;
  prio?: number;
  comment?: string;
  ip_type?: string;
  enabled?: string | boolean;
  raw?: unknown;
};

export type StaticRouteInput = {
  name: string;
  dstAddr: string;
  gateway: string;
  netmask?: string;
  interface: string;
  priority?: number;
  comment?: string;
  ipType?: string;
  enabled: boolean;
};

export type DhcpStaticBinding = {
  id: string | number;
  tagname?: string;
  ip_addr?: string;
  mac?: string;
  interface?: string;
  gateway?: string;
  hostname?: string;
  comment?: string;
  enabled?: string | boolean;
  raw?: unknown;
};

export type DhcpStaticBindingInput = {
  name: string;
  ipAddr: string;
  mac: string;
  interface: string;
  gateway?: string;
  hostname?: string;
  comment?: string;
  enabled: boolean;
};

/** 在线终端（来自 `/auth/users`，含可用于踢下线的会话 ID） */
export type OnlineClient = {
  sessionId?: string;
  name?: string;
  username?: string;
  ip?: string;
  mac?: string;
  hostname?: string;
  interface?: string;
  downloadSpeed?: number;
  uploadSpeed?: number;
  onlineTimeSeconds?: number;
  raw?: unknown;
};

export type InterfaceStatus = {
  name?: string;
  kind?: "wan" | "lan" | "unknown";
  ip?: string;
  status?: string;
  upBps?: number;
  downBps?: number;
  raw?: unknown;
};

export type AclRule = {
  id?: string | number;
  tagname?: string;
  action?: string;
  protocol?: string;
  src_addr?: string;
  dst_addr?: string;
  src_port?: string;
  dst_port?: string;
  enabled?: string | boolean;
  raw?: unknown;
};
