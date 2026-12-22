/**
 * 主机配置中心通用类型定义
 */

// ==================== 主机名 ====================

export type HostnameInfo = {
  hostname: string;
  staticHostname?: string;
  prettyHostname?: string;
  operatingSystem?: string;
  kernel?: string;
  architecture?: string;
  virtualization?: string;
  hasHostnamectl: boolean;
};

export type UpdateHostnameInput = {
  hostname: string;
  syncEtcHosts?: boolean;
};

// ==================== SSH 配置与密钥 ====================

export type SshRootLoginPolicy = "yes" | "prohibit-password" | "forced-commands-only" | "no";

export type SshDaemonConfig = {
  port: number;
  permitRootLogin: SshRootLoginPolicy;
  pubkeyAuthentication: boolean;
  passwordAuthentication: boolean;
  permitEmptyPasswords: boolean;
  maxAuthTries: number;
  loginGraceTime: string;
  clientAliveInterval: number;
  clientAliveCountMax: number;
  allowUsers: string[];
  /** 当前主机上的可登录系统用户列表（含 root 与当前连接用户） */
  availableUsers: string[];
  /** 实际生效配置来源说明 */
  configPath: string;
  /** sshd_config 原始摘要 */
  rawEffective?: string;
};

export type UpdateSshDaemonConfigInput = {
  port?: number;
  permitRootLogin?: SshRootLoginPolicy;
  pubkeyAuthentication?: boolean;
  passwordAuthentication?: boolean;
  permitEmptyPasswords?: boolean;
  maxAuthTries?: number;
  clientAliveInterval?: number;
  clientAliveCountMax?: number;
  allowUsers?: string[];
};

export type SshAuthorizedKeyEntry = {
  id: string;
  user: string;
  keyType: string;
  keyBody: string;
  comment: string;
  fingerprint: string;
  rawLine: string;
  /** OpenSSH authorized_keys 行首附加限制选项（如 from="...", command="..."） */
  options?: string;
};

export type SshKeyAlgorithm = "ed25519" | "rsa-4096";

export type GenerateSshKeyPairInput = {
  user: string;
  algorithm: SshKeyAlgorithm;
  comment?: string;
  passphrase?: string;
  /** 是否自动写入目标用户的 authorized_keys（默认 true） */
  autoAuthorize?: boolean;
  /** 当目标用户为当前主机连接用户时，是否同步更新本控制台的 SSH 私钥凭证 */
  syncToHostCredential?: boolean;
};

export type GeneratedSshKeyPairResult = {
  user: string;
  algorithm: SshKeyAlgorithm;
  keyType: string;
  comment: string;
  fingerprint: string;
  publicKey: string;
  privateKey: string;
  authorized: boolean;
  syncedCredential: boolean;
};

export type SshConfigSnapshot = {
  daemon: SshDaemonConfig;
  currentUser: string;
  keysByUser: Record<string, SshAuthorizedKeyEntry[]>;
};

// ==================== 任务管理器（进程与端口） ====================

export type HostLoadSummary = {
  load1m: number;
  load5m: number;
  load15m: number;
  cpuCores: number;
  memTotalMb: number;
  memUsedMb: number;
  memAvailableMb: number;
  swapTotalMb: number;
  swapUsedMb: number;
  uptimeSeconds: number;
  totalProcesses: number;
  runningProcesses: number;
};

export type HostProcessEntry = {
  pid: number;
  ppid: number;
  user: string;
  state: string;
  cpuPercent: number;
  memPercent: number;
  rssKb: number;
  elapsed: string;
  command: string;
  comm: string;
  listeningPorts: string[];
};

export type HostListeningPort = {
  protocol: string;
  state: string;
  localAddress: string;
  port: number;
  pid?: number;
  processName?: string;
};

export type HostTaskManagerSnapshot = {
  collectedAt: string;
  summary: HostLoadSummary;
  processes: HostProcessEntry[];
  listeningPorts: HostListeningPort[];
};

// ==================== 网络配置（含安全回退机制） ====================

export type NetworkManagerBackend =
  | "netplan"
  | "networkmanager"
  | "systemd-networkd"
  | "ifupdown"
  | "unknown";

export type NetworkInterfaceAddress = {
  family: "ipv4" | "ipv6";
  address: string;
  prefixLen: number;
  scope?: string;
};

export type NetworkInterfaceInfo = {
  name: string;
  operstate: string;
  mac?: string;
  mtu?: number;
  isLoopback: boolean;
  isVirtual: boolean;
  addresses: NetworkInterfaceAddress[];
  ipv4Method: "dhcp" | "static" | "manual" | "unknown";
  ipv4Gateway?: string;
  dnsServers: string[];
  configFile?: string;
};

export type HostNetworkSnapshot = {
  backend: NetworkManagerBackend;
  backendDetail: string;
  interfaces: NetworkInterfaceInfo[];
  globalDns: string[];
  resolvConfRaw: string;
  defaultGateway?: string;
  defaultInterface?: string;
};

export type NetworkInterfaceChangeInput = {
  interfaceName: string;
  method: "dhcp" | "static";
  /** 静态模式下的 IPv4 CIDR，例如 192.168.10.10/24 */
  ipv4Cidr?: string;
  ipv4Gateway?: string;
  dnsServers?: string[];
};

export type NetworkSafeApplyInput = {
  /** 网卡变更（可选；若仅修改全局 DNS 可省略） */
  interfaceChange?: NetworkInterfaceChangeInput;
  /** 全局 DNS 列表（可选） */
  globalDns?: string[];
  /**
   * 变更后的连通性探测地址（支持新 IP / 域名）。
   * 若在超时前无法通过此地址建立 SSH 连接，远端看门狗将自动回退原网络配置。
   */
  probeHost: string;
  probePort?: number;
  /** 自动回退倒计时（秒），默认 60，范围 30–180 */
  rollbackTimeoutSec?: number;
  /** 探测成功后是否自动更新本控制台保存的主机连接地址 */
  syncHostAddressOnSuccess?: boolean;
};

export type NetworkSafeApplyResult = {
  ok: boolean;
  status: "committed" | "rolled_back" | "failed";
  txId: string;
  probeTarget: string;
  probeAttempts: number;
  elapsedMs: number;
  hostAddressSynced?: boolean;
  message: string;
  steps: string[];
};

// ==================== 时间与时区 ====================

export type HostTimeInfo = {
  localTime: string;
  utcTime: string;
  timezone: string;
  ntpEnabled: boolean;
  ntpSynchronized: boolean;
  ntpService: "systemd-timesyncd" | "chrony" | "ntpd" | "unknown";
  ntpServers: string[];
  hasTimedatectl: boolean;
};

export type UpdateHostTimeInput = {
  timezone?: string;
  ntpEnabled?: boolean;
  ntpServers?: string[];
  /** 手动设置系统时间（仅当 ntpEnabled=false 时允许，格式 YYYY-MM-DD HH:MM:SS） */
  manualDateTime?: string;
};

// ==================== 路由表 ====================

export type HostRouteEntry = {
  family: "ipv4" | "ipv6";
  destination: string;
  gateway?: string;
  dev?: string;
  protocol?: string;
  scope?: string;
  prefsrc?: string;
  metric?: number;
  table?: string;
  isDefault: boolean;
};

export type AddHostRouteInput = {
  family: "ipv4" | "ipv6";
  destination: string;
  gateway?: string;
  dev?: string;
  metric?: number;
};

export type DeleteHostRouteInput = {
  family: "ipv4" | "ipv6";
  destination: string;
  gateway?: string;
  dev?: string;
  metric?: number;
};

// ==================== Hosts 文件 ====================

export type HostsFileEntry = {
  id: string;
  ip: string;
  hostnames: string[];
  comment?: string;
  enabled: boolean;
};

export type HostsFileSnapshot = {
  entries: HostsFileEntry[];
  raw: string;
  path: string;
};

export type UpdateHostsFileInput =
  | { mode: "structured"; entries: Omit<HostsFileEntry, "id">[] }
  | { mode: "raw"; raw: string };

// ==================== 防火墙管理 ====================

export type FirewallBackend = "ufw" | "firewalld" | "nftables" | "iptables" | "none";

export type FirewallRuleEntry = {
  id: string;
  /** 规则编号（UFW 编号，用于精确删除） */
  number?: number;
  to: string;
  action: "ALLOW" | "DENY" | "REJECT" | "LIMIT" | "OTHER";
  direction: "IN" | "OUT" | "FWD";
  from: string;
  comment?: string;
  rawLine: string;
};

export type HostFirewallSnapshot = {
  backend: FirewallBackend;
  backendLabel: string;
  active: boolean;
  canManageRules: boolean;
  defaultIncoming?: string;
  defaultOutgoing?: string;
  defaultZone?: string;
  rules: FirewallRuleEntry[];
  rawOutput: string;
};

export type AddFirewallRuleInput = {
  action: "allow" | "deny" | "reject";
  port: string;
  protocol: "tcp" | "udp" | "any";
  from?: string;
  comment?: string;
};

export type DeleteFirewallRuleInput = {
  number?: number;
  port?: string;
  protocol?: string;
  rawSpec?: string;
};
