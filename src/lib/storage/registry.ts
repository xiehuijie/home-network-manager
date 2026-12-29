/**
 * 中央数据存储清单（Store Registry）。
 * 所有 JSON 配置文件、SQLite 数据库与证书目录的文件名统一在此声明，
 * 供各业务模块与备份/恢复系统共同引用，避免硬编码漂移。
 */

export const DATA_FILES = {
  // 核心配置（参与备份 core 段）
  auth: "auth.json",
  sshHosts: "ssh-hosts.json",
  wireguardMesh: "wireguard-mesh.json",
  transparentProxy: "transparent-proxy.json",
  servicesGateway: "services-gateway.json",
  lanProxy: "lan-proxy.json",
  githubAccess: "github-access.json",
  aiSettings: "ai-settings.json",
  routers: "routers.json",
  // 辅助缓存（参与备份 auxiliary 段）
  hostSoftwareState: "host-software-state.json",
  // SQLite 数据库
  sshActivityDb: "ssh-activity.db",
  trafficDb: "traffic.db",
  // 证书目录
  certsDir: "certs",
} as const;

export const CORE_JSON_FILES = [
  DATA_FILES.auth,
  DATA_FILES.sshHosts,
  DATA_FILES.wireguardMesh,
  DATA_FILES.transparentProxy,
  DATA_FILES.servicesGateway,
  DATA_FILES.lanProxy,
  DATA_FILES.githubAccess,
  DATA_FILES.aiSettings,
] as const;
