import type { AiSettingsConfig } from "../ai/types";
import type { StoredAuthRecord } from "../auth";
import type { GitHubAccessSettings } from "../github/access";
import type { MeshWorkspaceState } from "../mesh/types";
import type { TransparentProxyWorkspaceState } from "../proxy/types";
import type { RouterRecord } from "../router/types";
import type { TrafficBackupData } from "../services/traffic-db";
import type { ServicesWorkspaceState } from "../services/types";
import type { HostSoftwareState } from "../software/types";
import type { SshActivityBackupRow } from "../ssh/activity-store";
import type { SshHostRecord } from "../ssh/types";
import type { ThemePreference } from "../theme";

/** 8 字节固定魔术头："HNCBKUP\0" */
export const BACKUP_MAGIC = Buffer.from([0x48, 0x4e, 0x43, 0x42, 0x4b, 0x55, 0x50, 0x00]);
/** 定长二进制文件头字节数 */
export const BACKUP_HEADER_BYTES = 64;
/** 二进制容器帧协议版本 */
export const BACKUP_WIRE_VERSION = 1;
/** 标志位 bit 0：Gzip (node:zlib) 压缩 */
export const BACKUP_FLAG_GZIP = 0x0001;
/** 当前业务数据 Schema 版本（v2：新增 iKuai 路由器配置分段 core.routers） */
export const CURRENT_BACKUP_SCHEMA_VERSION = 2;

/** 最大允许上传的备份文件大小（128 MB） */
export const MAX_BACKUP_UPLOAD_BYTES = 128 * 1024 * 1024;
/** 最大允许解压后的原始负载大小（256 MB，防解压炸弹） */
export const MAX_BACKUP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

export type PersistedHostSoftwareStateForBackup = Omit<HostSoftwareState, "refreshing">;

export type CertFileBundleEntry = {
  fullchainPem: string;
  privkeyPem: string;
};

export type BackupModuleVersionsV1 = {
  auth: number;
  sshHosts: number;
  sshActivities: number;
  hostSoftwareState: number;
  mesh: number;
  proxy: number;
  services: number;
  traffic: number;
  githubAccess: number;
  aiSettings: number;
  routers: number;
  lanProxy: number;
};

export type BackupDocumentV1 = {
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  moduleVersions: BackupModuleVersionsV1;
  core: {
    auth: StoredAuthRecord;
    sshHosts: SshHostRecord[];
    mesh: MeshWorkspaceState;
    proxy: TransparentProxyWorkspaceState;
    services: {
      workspace: ServicesWorkspaceState;
      certFiles: Record<string, CertFileBundleEntry>;
    };
    githubAccess: GitHubAccessSettings;
    aiSettings: AiSettingsConfig;
    routers: RouterRecord[];
    lanProxy: import("../lan-proxy/types").LanProxyState;
  };
  auxiliary: {
    sshActivities: SshActivityBackupRow[];
    traffic: TrafficBackupData;
    hostSoftwareState: Record<string, PersistedHostSoftwareStateForBackup>;
  };
  clientPreferences?: {
    theme?: ThemePreference;
  };
};

export type ParsedBackupBinaryHeader = {
  wireVersion: number;
  flags: number;
  compressed: boolean;
  schemaVersion: number;
  exportedAtMs: number;
  rawByteLength: number;
  bodyByteLength: number;
  sha256Hex: string;
};

export type BackupContentSummary = {
  authUpdatedAt: string | null;
  sshHostCount: number;
  sshHostNames: string[];
  sshActivityCount: number;
  softwareStateHostCount: number;
  meshNodeCount: number;
  meshClientCount: number;
  proxyTargetHostCount: number;
  proxySubscriptionCount: number;
  serviceProxyCount: number;
  serviceStreamCount: number;
  serviceCertCount: number;
  serviceCertFileCount: number;
  trafficHttpLogCount: number;
  trafficStreamLogCount: number;
  trafficOffsetCount: number;
  githubMode: GitHubAccessSettings["mode"];
  aiProfileCount: number;
  routerCount: number;
  theme?: ThemePreference;
};

export type BackupMigrationStep = {
  fromVersion: number;
  toVersion: number;
  note: string;
  migrate: (rawDoc: Record<string, unknown>) => Record<string, unknown>;
};

export type BackupInspectionReport = {
  compatible: boolean;
  appVersion: string;
  exportedAt: string;
  sourceSchemaVersion: number;
  targetSchemaVersion: number;
  migrated: boolean;
  migrationNotes: string[];
  compressedBytes: number;
  uncompressedBytes: number;
  sha256Hex: string;
  auxiliaryHealthy: boolean;
  auxiliaryWarnings: string[];
  summary: BackupContentSummary;
};

export type BackupRestoreResult = {
  restoredAt: string;
  sourceSchemaVersion: number;
  targetSchemaVersion: number;
  migrated: boolean;
  migrationNotes: string[];
  includedAuxiliary: boolean;
  summary: BackupContentSummary;
  theme?: ThemePreference;
};
