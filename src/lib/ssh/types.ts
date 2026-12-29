export type SshAuthType = "password" | "privateKey";

export type SshFingerprintPolicy = "strict" | "tofu";

/** 地址的网络范围是用户声明的用途，不用于判断主机密钥身份，也不替代实际可达性探测。 */
export type SshHostEndpointScope = "lan" | "public";

export type SshHostEndpoint = {
  id: string;
  label: string;
  host: string;
  /** 此入口的 SSH 服务端口，与主机上其他服务的端口无关。 */
  port: number;
  scope: SshHostEndpointScope;
  enabled: boolean;
  lastConnectedAt?: string;
};

export type SshHostEndpointInput = {
  id?: string;
  label?: string;
  host: string;
  port?: number;
  scope?: SshHostEndpointScope;
  enabled?: boolean;
};

export type SshHostProxyConfig = {
  enabled: boolean;
  /** 支持 http:// | https:// | socks5:// | socks5h:// */
  url: string;
  /** 逗号分隔的免代理列表，留空时自动使用局域网默认白名单 */
  noProxy?: string;
};

/**
 * 按控制台业务模块划分的 SSH 会话/任务分类：
 * - host: 主机管理（保活长连接、连接测试、SSH 登录日志审计）
 * - terminal: 交互终端（手动终端、AI 终端）
 * - files: 文件管理（SFTP/Exec 上传、下载、在线编辑、目录操作）
 * - software: 软件包管理（适配校验、软件探测、安装/升级/卸载、软件特殊操作、系统维护）
 * - mesh: 组网管理（WireGuard 配置下发、差分比对、连通性测试）
 * - proxy: 透明代理（Mihomo 配置下发、差分比对、服务控制）
 * - services: 服务管理（Nginx 网关下发、差分比对、SSL 证书、流量采集）
 * - tunnel: 内网转发（Web 面板 / TCP 端口转发隧道）
 * - other: 其他
 */
export type SshActivityCategory =
  | "host"
  | "terminal"
  | "files"
  | "software"
  | "mesh"
  | "proxy"
  | "services"
  | "tunnel"
  | "other";

export type SshActivityKind = "task" | "session";

export type SshActivityStatus = "active" | "completed" | "failed" | "cancelled" | "closed";

export type SshActivityMetadata = {
  /** 具体动作或子类型（如：安装、卸载、特殊操作、配置下发、差分比对、上传、AI 终端、保活长连接） */
  action?: string;
  /** 软件包管理：系统适配器（如 Debian、OpenWrt） */
  adapter?: string;
  /** 软件包管理：软件包名称（如 Mihomo、Nginx、WireGuard） */
  packageName?: string;
  /** 软件包管理：特殊操作名称 */
  extraAction?: string;
  /** 交互终端：模式 */
  terminalMode?: "manual" | "ai";
  /** 文件管理：传输通道与路径 */
  transport?: "sftp" | "exec";
  filePath?: string;
  /** 内网转发 / 远程目标 */
  target?: string;
  /** 其他补充标签 */
  tags?: string[];
};

export type SshActivitySummary = {
  id: string;
  hostId: string;
  hostName: string;
  category: SshActivityCategory;
  kind: SshActivityKind;
  reason: string;
  commandPreview?: string;
  asRoot: boolean;
  proxyUrl?: string;
  metadata?: SshActivityMetadata;
  status: SshActivityStatus;
  /** 当前活跃会话/任务是否支持从后台日志页提前强制终止 */
  cancellable?: boolean;
  exitCode?: number | null;
  error?: string;
  transcriptBytes: number;
  startedAt: string;
  lastActivityAt: string;
  endedAt?: string;
  durationMs?: number;
};

export type SshActivityDetail = SshActivitySummary & {
  transcript: string;
};

export type SshExecutionMeta = {
  category: SshActivityCategory;
  reason: string;
  kind?: SshActivityKind;
  metadata?: SshActivityMetadata;
  /** 若提供，则将本次命令往来追加到已存在的活跃会话（例如长连接保活探活会话） */
  appendToActivityId?: string;
  refId?: string;
};

export type SshHostTelemetry = {
  /** 系统发行版名称与版本，例如 Debian GNU/Linux 13 (trixie) / OpenWrt 23.05 */
  osVersion?: string;
  /** 内核版本，例如 Linux 6.12.0 x86_64 */
  kernel?: string;
  /** 启动至今运行秒数 */
  uptimeSeconds?: number;
  /** 采集到的本机 IP 地址列表（非回环） */
  ipAddresses: string[];
  /** 非回环物理/虚拟网卡数量 */
  nicCount?: number;
  /** 总内存（MB） */
  memoryTotalMb?: number;
  /** 已用内存（MB） */
  memoryUsedMb?: number;
  /** 根分区总容量（GB） */
  diskTotalGb?: number;
  /** 根分区已用容量（GB） */
  diskUsedGb?: number;
  /** 1 分钟系统负载 */
  loadAvg1m?: string;
  /** 本次成功采集时间戳（ISO 字符串） */
  collectedAt: string;
};

export type SshHostConnectionStatus = "online" | "offline" | "connecting";

export type SshHostRuntimeStatus = {
  hostId: string;
  status: SshHostConnectionStatus;
  /** 最近一次尝试检测的时间 */
  lastCheckedAt?: string;
  /** 最近一次错误信息（离线时展示） */
  error?: string;
  /** 指纹不匹配、认证失败等需要区别于普通网络离线的状态。 */
  errorCode?: string;
  /** 最近一次实际尝试的结果，成功连接时也会保留被拒绝的异常入口。 */
  attempts?: SshEndpointAttempt[];
  /** 最新或历史成功采集的系统信息快照 */
  telemetry?: SshHostTelemetry;
};

export type SshHostRecord = {
  id: string;
  name: string;
  /** 有序的 SSH 入口。凭据和可信指纹由整台主机共享。 */
  endpoints: SshHostEndpoint[];
  username: string;
  authType: SshAuthType;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  /** 可信主机公钥指纹（SHA256:...） */
  trustedFingerprint?: string;
  /** 指纹校验策略：strict（必须匹配已信任指纹）| tofu（首次连接时记录并在后续强制匹配） */
  fingerprintPolicy: SshFingerprintPolicy;
  /** 标签，用于分类展示（如 router / nas / pve / docker） */
  tags: string[];
  description?: string;
  /** 主机级会话代理配置（启用后该主机的所有 SSH 会话与命令均自动注入代理环境变量） */
  proxy?: SshHostProxyConfig;
  createdAt: string;
  updatedAt: string;
  lastConnectedAt?: string;
  /** 持久化最近一次成功采集的系统信息（主机离线或服务重启后依然可展示历史信息） */
  lastTelemetry?: SshHostTelemetry;
};

/** 暴露给前端展示的主机配置视图（私有自托管面板，编辑时明文回显密码、私钥与口令便于复制修改） */
export type SshHostPublic = SshHostRecord & {
  /** 兼容旧界面和调用方的首选入口展示值；配置以 endpoints 为准。 */
  host: string;
  port: number;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
};

export type SshHostCreateInput = {
  name: string;
  /** 新客户端提交端点列表；旧客户端仍可只提交 host/port。 */
  endpoints?: SshHostEndpointInput[];
  host?: string;
  port?: number;
  username: string;
  authType: SshAuthType;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  trustedFingerprint?: string;
  fingerprintPolicy?: SshFingerprintPolicy;
  tags?: string[];
  description?: string;
  proxy?: SshHostProxyConfig | null;
};

export type SshHostUpdateInput = Partial<SshHostCreateInput>;

export type SshEndpointAttempt = {
  endpointId: string;
  label: string;
  address: string;
  kind: "network" | "timeout" | "auth" | "fingerprint" | "config" | "unknown";
  ok: boolean;
  error?: string;
};

export type SshConnectionTestResult = {
  ok: boolean;
  latencyMs: number;
  /** 本次实际连通的入口（失败时为空）。 */
  endpointId?: string;
  endpointLabel?: string;
  /** 本次测试中每个候选入口的结果，指纹不匹配合其他网络失败不会互相覆盖。 */
  attempts?: SshEndpointAttempt[];
  /** 远端服务器返回的真实 SHA256 指纹 */
  fingerprint?: string;
  /** 当前存储中配置的可信指纹 */
  expectedFingerprint?: string;
  /** 指纹状态 */
  fingerprintStatus: "matched" | "untrusted" | "mismatch" | "unknown";
  /** 远端系统简要信息（uname -srm） */
  remoteInfo?: string;
  error?: string;
};

export type SshTerminalSessionInfo = {
  id: string;
  hostId: string;
  hostName: string;
  hostAddress: string;
  endpointId?: string;
  endpointLabel?: string;
  username: string;
  mode?: "terminal" | "ai-terminal";
  activityId?: string;
  proxyApplied?: string;
  status: "connecting" | "ready" | "closed" | "error";
  createdAt: string;
  lastActivityAt: string;
  cols: number;
  rows: number;
  error?: string;
};
