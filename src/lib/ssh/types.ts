export type SshAuthType = "password" | "privateKey";

export type SshFingerprintPolicy = "strict" | "tofu";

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
  /** 最新或历史成功采集的系统信息快照 */
  telemetry?: SshHostTelemetry;
};

export type SshHostRecord = {
  id: string;
  name: string;
  host: string;
  port: number;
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
  createdAt: string;
  updatedAt: string;
  lastConnectedAt?: string;
};

/** 暴露给前端展示的主机配置视图（私有自托管面板，编辑时可查看与修改私钥） */
export type SshHostPublic = Omit<SshHostRecord, "password" | "passphrase"> & {
  /** 最近一次成功采集的系统信息（来自独立遥测存储 ssh-telemetry.json） */
  lastTelemetry?: SshHostTelemetry;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
};

export type SshHostCreateInput = {
  name: string;
  host: string;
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
};

export type SshHostUpdateInput = Partial<SshHostCreateInput>;

export type SshConnectionTestResult = {
  ok: boolean;
  latencyMs: number;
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
  username: string;
  status: "connecting" | "ready" | "closed" | "error";
  createdAt: string;
  lastActivityAt: string;
  cols: number;
  rows: number;
  error?: string;
};
