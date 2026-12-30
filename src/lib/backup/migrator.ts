import { isValidScryptHash, type StoredAuthRecord } from "../auth";
import type { AiSettingsConfig } from "../ai/types";
import type { GitHubAccessSettings } from "../github/access";
import type { MeshWorkspaceState } from "../mesh/types";
import type { TransparentProxyWorkspaceState } from "../proxy/types";
import type { RouterRecord } from "../router/types";
import type { TrafficBackupData } from "../services/traffic-db";
import type { ServicesWorkspaceState } from "../services/types";
import type { SshActivityBackupRow } from "../ssh/activity-store";
import type { SshHostRecord } from "../ssh/types";
import type { ThemePreference } from "../theme";

import {
  CURRENT_BACKUP_SCHEMA_VERSION,
  type BackupContentSummary,
  type BackupDocumentV1,
  type BackupMigrationStep,
  type CertFileBundleEntry,
  type PersistedHostSoftwareStateForBackup,
} from "./types";

/**
 * 确定性链式备份数据迁移注册表：
 * 当前系统以 v1 为首个基线版本；未来业务结构发生不兼容升级时，
 * 递增 `CURRENT_BACKUP_SCHEMA_VERSION` 并在下方登记 `fromVersion -> fromVersion + 1` 的纯迁移步骤即可。
 */
export const BACKUP_MIGRATIONS: Record<number, BackupMigrationStep> = {
  1: {
    fromVersion: 1,
    toVersion: 2,
    note: "新增 iKuai 路由器配置分段（core.routers）",
    migrate: (rawDoc) => {
      const core = isRecord(rawDoc.core) ? { ...rawDoc.core } : {};
      if (!Array.isArray(core.routers)) core.routers = [];
      return { ...rawDoc, core };
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/** 校验 SSL 证书目录 ID，严防路径穿越 */
export function isSafeCertId(certId: string): boolean {
  return (
    certId.length > 0 &&
    certId.length <= 128 &&
    /^[a-zA-Z0-9._-]+$/.test(certId) &&
    certId !== "." &&
    certId !== ".."
  );
}

function validateCoreAuth(raw: unknown): StoredAuthRecord {
  if (!isRecord(raw)) {
    throw new Error("备份包缺少有效的管理员认证配置（core.auth）。");
  }
  if (raw.version !== 1 || !isValidScryptHash(raw.passwordHash)) {
    throw new Error("备份包中的管理员密码哈希格式无效或已损坏，无法验证密码。");
  }
  const sessionVersion =
    typeof raw.sessionVersion === "string" && raw.sessionVersion.length > 0
      ? raw.sessionVersion
      : "imported";
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.length > 0
      ? raw.updatedAt
      : new Date().toISOString();

  return {
    version: 1,
    passwordHash: raw.passwordHash,
    sessionVersion,
    updatedAt,
  };
}

function validateCoreSshHosts(raw: unknown): SshHostRecord[] {
  if (!Array.isArray(raw)) {
    throw new Error("备份包中的 SSH 主机列表（core.sshHosts）格式无效。");
  }
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.name !== "string" ||
      typeof item.username !== "string"
    ) {
      throw new Error(`备份包中第 ${i + 1} 条 SSH 主机记录缺少必要字段（id / name / username）。`);
    }
    const hasLegacyAddress = typeof item.host === "string" && item.host.trim().length > 0;
    const hasEndpoints =
      Array.isArray(item.endpoints) &&
      item.endpoints.length > 0 &&
      item.endpoints.every(
        (endpoint) =>
          isRecord(endpoint) &&
          typeof endpoint.host === "string" &&
          endpoint.host.trim().length > 0 &&
          typeof endpoint.port === "number" &&
          endpoint.port >= 1 &&
          endpoint.port <= 65535,
      );
    if (!hasLegacyAddress && !hasEndpoints) {
      throw new Error(
        `备份包中第 ${i + 1} 条 SSH 主机记录缺少有效的连接入口（endpoints 或旧版 host）。`,
      );
    }
  }
  return raw as SshHostRecord[];
}

/**
 * iKuai 路由器分段：旧版 v1 备份包无此段，一律容错回退空数组（仅剔除缺关键字段的脏记录），
 * 绝不因缺失而阻断导入或回滚。
 */
function validateCoreRouters(raw: unknown): RouterRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item) =>
      isRecord(item) &&
      typeof item.id === "string" &&
      item.id.trim() &&
      typeof item.baseUrl === "string" &&
      item.baseUrl.trim() &&
      typeof item.username === "string" &&
      item.username.trim() &&
      typeof item.password === "string" &&
      item.password,
  ) as RouterRecord[];
}

function validateCoreServices(raw: unknown): {
  workspace: ServicesWorkspaceState;
  certFiles: Record<string, CertFileBundleEntry>;
} {
  if (!isRecord(raw) || !isRecord(raw.workspace) || !isRecord(raw.certFiles)) {
    throw new Error("备份包中的服务网关与证书配置（core.services）格式无效。");
  }
  const certFiles: Record<string, CertFileBundleEntry> = {};
  for (const [certId, entry] of Object.entries(raw.certFiles)) {
    if (!isSafeCertId(certId)) {
      throw new Error(`备份包包含非法证书目录标识「${certId}」，已拦截以防路径穿越。`);
    }
    if (
      !isRecord(entry) ||
      typeof entry.fullchainPem !== "string" ||
      typeof entry.privkeyPem !== "string"
    ) {
      throw new Error(`备份包中证书「${certId}」的 PEM 证书链或私钥内容格式无效。`);
    }
    certFiles[certId] = {
      fullchainPem: entry.fullchainPem,
      privkeyPem: entry.privkeyPem,
    };
  }
  return {
    workspace: raw.workspace as unknown as ServicesWorkspaceState,
    certFiles,
  };
}

function normalizeAuxiliaryData(raw: unknown): {
  auxiliary: BackupDocumentV1["auxiliary"];
  healthy: boolean;
  warnings: string[];
} {
  const warnings: string[] = [];
  const emptyTraffic: TrafficBackupData = {
    httpAccessLogs: [],
    streamAccessLogs: [],
    logOffsets: [],
  };

  if (!isRecord(raw)) {
    return {
      auxiliary: {
        sshActivities: [],
        traffic: emptyTraffic,
        hostSoftwareState: {},
      },
      healthy: false,
      warnings: ["备份包中缺少附属历史与缓存分段（auxiliary），将自动重置为空库。"],
    };
  }

  let sshActivities: SshActivityBackupRow[] = [];
  if (Array.isArray(raw.sshActivities)) {
    sshActivities = raw.sshActivities as SshActivityBackupRow[];
  } else {
    warnings.push("SSH 会话历史记录格式异常，已回退为空历史表。");
  }

  let traffic: TrafficBackupData = emptyTraffic;
  if (
    isRecord(raw.traffic) &&
    Array.isArray(raw.traffic.httpAccessLogs) &&
    Array.isArray(raw.traffic.streamAccessLogs) &&
    Array.isArray(raw.traffic.logOffsets)
  ) {
    traffic = {
      httpAccessLogs: raw.traffic.httpAccessLogs as TrafficBackupData["httpAccessLogs"],
      streamAccessLogs: raw.traffic.streamAccessLogs as TrafficBackupData["streamAccessLogs"],
      logOffsets: raw.traffic.logOffsets as TrafficBackupData["logOffsets"],
    };
  } else {
    warnings.push("网关流量统计日志格式异常，已回退为空统计库。");
  }

  let hostSoftwareState: Record<string, PersistedHostSoftwareStateForBackup> = {};
  if (isRecord(raw.hostSoftwareState)) {
    hostSoftwareState = raw.hostSoftwareState as Record<
      string,
      PersistedHostSoftwareStateForBackup
    >;
  } else {
    warnings.push("主机软件探测缓存格式异常，已回退为空缓存。");
  }

  return {
    auxiliary: {
      sshActivities,
      traffic,
      hostSoftwareState,
    },
    healthy: warnings.length === 0,
    warnings,
  };
}

export function buildBackupContentSummary(doc: BackupDocumentV1): BackupContentSummary {
  const sshHostNames = doc.core.sshHosts.map((h) => h.name).filter(Boolean);
  return {
    authUpdatedAt: doc.core.auth.updatedAt ?? null,
    sshHostCount: doc.core.sshHosts.length,
    sshHostNames,
    sshActivityCount: doc.auxiliary.sshActivities.length,
    softwareStateHostCount: Object.keys(doc.auxiliary.hostSoftwareState).length,
    meshNodeCount: Array.isArray(doc.core.mesh.nodes) ? doc.core.mesh.nodes.length : 0,
    meshClientCount: Array.isArray(doc.core.mesh.clients) ? doc.core.mesh.clients.length : 0,
    proxyTargetHostCount: Array.isArray(doc.core.proxy.targetHostIds)
      ? doc.core.proxy.targetHostIds.length
      : 0,
    proxySubscriptionCount: Array.isArray(doc.core.proxy.subscriptions)
      ? doc.core.proxy.subscriptions.length
      : 0,
    serviceProxyCount: Array.isArray(doc.core.services.workspace.proxies)
      ? doc.core.services.workspace.proxies.length
      : 0,
    serviceStreamCount: Array.isArray(doc.core.services.workspace.streams)
      ? doc.core.services.workspace.streams.length
      : 0,
    serviceCertCount: Array.isArray(doc.core.services.workspace.certificates)
      ? doc.core.services.workspace.certificates.length
      : 0,
    serviceCertFileCount: Object.keys(doc.core.services.certFiles).length,
    trafficHttpLogCount: doc.auxiliary.traffic.httpAccessLogs.length,
    trafficStreamLogCount: doc.auxiliary.traffic.streamAccessLogs.length,
    trafficOffsetCount: doc.auxiliary.traffic.logOffsets.length,
    githubMode: doc.core.githubAccess.mode === "mirror" ? "mirror" : "direct",
    aiProfileCount: Array.isArray(doc.core.aiSettings.profiles)
      ? doc.core.aiSettings.profiles.length
      : 0,
    routerCount: Array.isArray(doc.core.routers) ? doc.core.routers.length : 0,
    theme: doc.clientPreferences?.theme,
  };
}

export type MigratedBackupResult = {
  document: BackupDocumentV1;
  sourceSchemaVersion: number;
  targetSchemaVersion: number;
  migrated: boolean;
  migrationNotes: string[];
  auxiliaryHealthy: boolean;
  auxiliaryWarnings: string[];
  summary: BackupContentSummary;
};

/**
 * 执行备份包版本校验、链式旧版本迁移（v1 -> v2 -> ... -> targetVersion）与核心/附属结构校验。
 * 支持在单元测试中传入自定义 `targetVersion` 与 `migrations` 注册表验证多步迁移链路。
 */
export function migrateAndValidateBackup(
  rawJson: unknown,
  headerSchemaVersion: number,
  options?: {
    targetVersion?: number;
    migrations?: Record<number, BackupMigrationStep>;
  },
): MigratedBackupResult {
  const targetVersion = options?.targetVersion ?? CURRENT_BACKUP_SCHEMA_VERSION;
  const migrations = options?.migrations ?? BACKUP_MIGRATIONS;

  if (!isRecord(rawJson)) {
    throw new Error("备份包根数据结构无效：期望 JSON 对象。");
  }

  const bodyVersion =
    typeof rawJson.schemaVersion === "number" && Number.isInteger(rawJson.schemaVersion)
      ? rawJson.schemaVersion
      : headerSchemaVersion;

  if (bodyVersion !== headerSchemaVersion) {
    throw new Error(
      `备份包文件头版本号（v${headerSchemaVersion}）与数据体版本号（v${bodyVersion}）不一致。`,
    );
  }

  if (bodyVersion > targetVersion) {
    throw new Error(
      `该备份包的数据版本为 v${bodyVersion}，高于当前控制台支持的版本 v${targetVersion}。为避免配置字段丢失，请先升级控制台镜像后再执行导入。`,
    );
  }

  let currentDoc: Record<string, unknown> = rawJson;
  let currentVersion = bodyVersion;
  const migrationNotes: string[] = [];

  while (currentVersion < targetVersion) {
    const step = migrations[currentVersion];
    if (!step || step.toVersion !== currentVersion + 1) {
      throw new Error(
        `缺少从数据版本 v${currentVersion} 迁移至 v${currentVersion + 1} 的迁移脚本，无法完成自动升级。`,
      );
    }
    currentDoc = step.migrate(currentDoc);
    currentDoc = { ...currentDoc, schemaVersion: step.toVersion };
    migrationNotes.push(`v${step.fromVersion} → v${step.toVersion}：${step.note}`);
    currentVersion = step.toVersion;
  }

  if (!isRecord(currentDoc.core)) {
    throw new Error("备份包缺少核心配置分段（core）。");
  }

  const core = currentDoc.core;
  const auth = validateCoreAuth(core.auth);
  const sshHosts = validateCoreSshHosts(core.sshHosts);
  const routers = validateCoreRouters(core.routers);
  if (!isRecord(core.mesh)) {
    throw new Error("备份包缺少有效的 WireGuard 组网配置（core.mesh）。");
  }
  if (!isRecord(core.proxy)) {
    throw new Error("备份包缺少有效的 Mihomo 透明代理配置（core.proxy）。");
  }
  const services = validateCoreServices(core.services);
  if (!isRecord(core.githubAccess)) {
    throw new Error("备份包缺少有效的 GitHub 访问配置（core.githubAccess）。");
  }
  if (!isRecord(core.aiSettings)) {
    throw new Error("备份包缺少有效的 AI 助手配置（core.aiSettings）。");
  }

  const auxResult = normalizeAuxiliaryData(currentDoc.auxiliary);

  let theme: ThemePreference | undefined;
  if (isRecord(currentDoc.clientPreferences)) {
    const rawTheme = currentDoc.clientPreferences.theme;
    if (rawTheme === "system" || rawTheme === "light" || rawTheme === "dark") {
      theme = rawTheme;
    }
  }

  const document: BackupDocumentV1 = {
    schemaVersion: currentVersion,
    appVersion: typeof currentDoc.appVersion === "string" ? currentDoc.appVersion : "unknown",
    exportedAt:
      typeof currentDoc.exportedAt === "string" ? currentDoc.exportedAt : new Date(0).toISOString(),
    moduleVersions: isRecord(currentDoc.moduleVersions)
      ? (currentDoc.moduleVersions as BackupDocumentV1["moduleVersions"])
      : {
          auth: 1,
          sshHosts: 1,
          sshActivities: 1,
          hostSoftwareState: 1,
          mesh: 1,
          proxy: 1,
          services: 1,
          traffic: 1,
          githubAccess: 1,
          aiSettings: 1,
          routers: 1,
          lanProxy: 1,
        },
    core: {
      auth,
      sshHosts,
      mesh: core.mesh as unknown as MeshWorkspaceState,
      proxy: core.proxy as unknown as TransparentProxyWorkspaceState,
      services,
      githubAccess: core.githubAccess as unknown as GitHubAccessSettings,
      aiSettings: core.aiSettings as unknown as AiSettingsConfig,
      routers,
      // 旧备份包没有该分段，回退为空注册表而不是拒绝整包，保证可以回滚导入
      lanProxy: isRecord(core.lanProxy)
        ? (core.lanProxy as unknown as BackupDocumentV1["core"]["lanProxy"])
        : { version: 1, services: [], updatedAt: new Date(0).toISOString() },
    },
    auxiliary: auxResult.auxiliary,
    ...(theme ? { clientPreferences: { theme } } : {}),
  };

  return {
    document,
    sourceSchemaVersion: bodyVersion,
    targetSchemaVersion: targetVersion,
    migrated: bodyVersion < targetVersion,
    migrationNotes,
    auxiliaryHealthy: auxResult.healthy,
    auxiliaryWarnings: auxResult.warnings,
    summary: buildBackupContentSummary(document),
  };
}
