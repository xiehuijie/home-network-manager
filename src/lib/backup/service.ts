import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import packageJson from "../../../package.json";
import { readAiSettings } from "../ai/store";
import { clearPendingAiTerminalApprovals } from "../ai/terminal-agent";
import {
  createRestoredAuthRecord,
  exportAuthRecordForBackup,
  invalidateAuthCache,
  verifyPasswordAgainstHash,
} from "../auth";
import { hasRunningDeployJobs, resetAllDeployJobs } from "../deploy/deploy-job-manager";
import { clearGitHubReleaseCache, getGitHubAccessSettings } from "../github/access";
import { readMeshWorkspace } from "../mesh/store";
import { clearAllPreviewSessions } from "../preview/proxy-session";
import { readTransparentProxyWorkspace } from "../proxy/store";
import { hasIssuingCertificates } from "../services/ssl-issuer";
import { readLanProxyState } from "../lan-proxy/store";
import { readCertFiles, readServicesWorkspace } from "../services/store";
import {
  closeTrafficDb,
  exportAllTrafficRowsForBackup,
  writeTrafficDatabaseForRestore,
} from "../services/traffic-db";
import { softwareTaskManager } from "../software/task-manager";
import { sshActivityStore, writeSshActivityDatabaseForRestore } from "../ssh/activity-store";
import { sshHostMonitor } from "../ssh/monitor";
import { sshSessionManager } from "../ssh/session-manager";
import { listSshHostRecords } from "../ssh/store";
import { routerMonitor } from "../router/monitor";
import { listRouterRecords } from "../router/store";
import { getDataDir } from "../storage/data-dir";
import { DATA_FILES } from "../storage/registry";
import type { ThemePreference } from "../theme";

import { decodeBackupBinary, encodeBackupBinary } from "./binary-codec";
import { buildBackupContentSummary, isSafeCertId, migrateAndValidateBackup } from "./migrator";
import {
  CURRENT_BACKUP_SCHEMA_VERSION,
  type BackupContentSummary,
  type BackupDocumentV1,
  type BackupInspectionReport,
  type BackupRestoreResult,
  type CertFileBundleEntry,
  type PersistedHostSoftwareStateForBackup,
} from "./types";

const RESTORE_TEMP_PREFIX = ".restore-";

const globalForBackup = globalThis as unknown as {
  __hncBackupRestoreInProgress?: boolean;
};

function readAllHostSoftwareStateForBackup(): Record<string, PersistedHostSoftwareStateForBackup> {
  const filePath = join(getDataDir(), DATA_FILES.hostSoftwareState);
  if (!existsSync(filePath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, PersistedHostSoftwareStateForBackup>;
    }
    return {};
  } catch {
    return {};
  }
}

function collectAllCertFiles(certIds: string[]): Record<string, CertFileBundleEntry> {
  const certFiles: Record<string, CertFileBundleEntry> = {};
  const idSet = new Set(certIds);

  // 同时扫描磁盘 certs/ 目录，防止遗漏任何证书文件
  const certsRoot = join(getDataDir(), "certs");
  if (existsSync(certsRoot)) {
    try {
      for (const entry of readdirSync(certsRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && isSafeCertId(entry.name)) {
          idSet.add(entry.name);
        }
      }
    } catch {
      // ignore
    }
  }

  for (const certId of idSet) {
    if (!isSafeCertId(certId)) continue;
    const files = readCertFiles(certId);
    if (files) {
      certFiles[certId] = {
        fullchainPem: files.certPem,
        privkeyPem: files.keyPem,
      };
    }
  }

  return certFiles;
}

function formatBackupFilename(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `hnc-backup-${stamp}.bin`;
}

/**
 * 清理此前异常中断遗留的临时暂存目录（仅清理 staging，绝不动用户数据）。
 */
function cleanupStaleStagingDirs(dataDir: string): void {
  if (!existsSync(dataDir)) return;
  try {
    for (const entry of readdirSync(dataDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(`${RESTORE_TEMP_PREFIX}staging-`)) {
        rmSync(join(dataDir, entry.name), { recursive: true, force: true });
      }
    }
  } catch {
    // ignore
  }
}

/**
 * 导出当前实例的全量持久化配置、证书私钥与完整 SQLite 数据为 `*.bin` 二进制压缩包。
 */
export function exportFullBackupBinary(options?: { theme?: ThemePreference }): {
  buffer: Buffer;
  filename: string;
  summary: BackupContentSummary;
} {
  const authRecord = exportAuthRecordForBackup();
  if (!authRecord) {
    throw new Error("当前控制台尚未初始化管理员密码，无法导出备份包。");
  }

  const now = new Date();
  const exportedAt = now.toISOString();
  const servicesWorkspace = readServicesWorkspace();
  const certFiles = collectAllCertFiles(servicesWorkspace.certificates.map((c) => c.id));

  const doc: BackupDocumentV1 = {
    schemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
    appVersion: typeof packageJson.version === "string" ? packageJson.version : "0.1.0",
    exportedAt,
    moduleVersions: {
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
      auth: authRecord,
      sshHosts: listSshHostRecords(),
      mesh: readMeshWorkspace(),
      proxy: readTransparentProxyWorkspace(),
      services: {
        workspace: servicesWorkspace,
        certFiles,
      },
      githubAccess: getGitHubAccessSettings(),
      aiSettings: readAiSettings(),
      routers: listRouterRecords(),
      lanProxy: readLanProxyState(),
    },
    auxiliary: {
      sshActivities: sshActivityStore.exportAllRowsForBackup(),
      traffic: exportAllTrafficRowsForBackup(),
      hostSoftwareState: readAllHostSoftwareStateForBackup(),
    },
    ...(options?.theme ? { clientPreferences: { theme: options.theme } } : {}),
  };

  const buffer = encodeBackupBinary(doc, { compress: true, exportedAtMs: now.getTime() });
  return {
    buffer,
    filename: formatBackupFilename(now),
    summary: buildBackupContentSummary(doc),
  };
}

/**
 * 无副作用预检 `*.bin` 备份包：校验魔术头、SHA-256、解压安全上限、版本兼容性并在内存中试跑迁移。
 */
export function inspectBackupBinary(buffer: Buffer): BackupInspectionReport {
  const { header, rawJson } = decodeBackupBinary(buffer, {
    maxSupportedSchemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
  });
  const migrated = migrateAndValidateBackup(rawJson, header.schemaVersion);

  return {
    compatible: true,
    appVersion: migrated.document.appVersion,
    exportedAt: migrated.document.exportedAt,
    sourceSchemaVersion: migrated.sourceSchemaVersion,
    targetSchemaVersion: migrated.targetSchemaVersion,
    migrated: migrated.migrated,
    migrationNotes: migrated.migrationNotes,
    compressedBytes: buffer.byteLength,
    uncompressedBytes: header.rawByteLength,
    sha256Hex: header.sha256Hex,
    auxiliaryHealthy: migrated.auxiliaryHealthy,
    auxiliaryWarnings: migrated.auxiliaryWarnings,
    summary: migrated.summary,
  };
}

function writeJsonFile(filePath: string, data: unknown): void {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function buildStagedDataDir(
  stagingDir: string,
  doc: BackupDocumentV1,
  includeAuxiliary: boolean,
): void {
  mkdirSync(stagingDir, { recursive: true });

  // 1. 认证记录（保留原密码哈希并轮换新的 sessionVersion 使旧设备会话立即失效）
  const restoredAuth = createRestoredAuthRecord(doc.core.auth);
  writeJsonFile(join(stagingDir, DATA_FILES.auth), restoredAuth);

  // 2. 各核心业务模块 JSON 配置
  writeJsonFile(join(stagingDir, DATA_FILES.sshHosts), doc.core.sshHosts);
  writeJsonFile(join(stagingDir, DATA_FILES.wireguardMesh), doc.core.mesh);
  writeJsonFile(join(stagingDir, DATA_FILES.transparentProxy), doc.core.proxy);
  writeJsonFile(join(stagingDir, DATA_FILES.servicesGateway), doc.core.services.workspace);
  writeJsonFile(join(stagingDir, DATA_FILES.githubAccess), doc.core.githubAccess);
  writeJsonFile(join(stagingDir, DATA_FILES.aiSettings), doc.core.aiSettings);
  writeJsonFile(join(stagingDir, DATA_FILES.routers), doc.core.routers);
  writeJsonFile(join(stagingDir, DATA_FILES.lanProxy), doc.core.lanProxy);

  // 3. SSL 证书链与私钥 PEM 文件
  const certEntries = Object.entries(doc.core.services.certFiles);
  if (certEntries.length > 0) {
    const certsRoot = join(stagingDir, DATA_FILES.certsDir);
    mkdirSync(certsRoot, { recursive: true });
    for (const [certId, files] of certEntries) {
      if (!isSafeCertId(certId)) {
        throw new Error(`非法证书目录标识：${certId}`);
      }
      const certDir = join(certsRoot, certId);
      mkdirSync(certDir, { recursive: true });
      writeFileSync(join(certDir, "fullchain.pem"), files.fullchainPem, "utf8");
      writeFileSync(join(certDir, "privkey.pem"), files.privkeyPem, "utf8");
    }
  }

  // 4. 附属历史与缓存（软件探测快照、ssh-activity.db 全表、traffic.db 全表）
  if (includeAuxiliary) {
    writeJsonFile(join(stagingDir, DATA_FILES.hostSoftwareState), doc.auxiliary.hostSoftwareState);
    writeSshActivityDatabaseForRestore(
      join(stagingDir, DATA_FILES.sshActivityDb),
      doc.auxiliary.sshActivities,
      doc.exportedAt,
    );
    writeTrafficDatabaseForRestore(join(stagingDir, DATA_FILES.trafficDb), doc.auxiliary.traffic);
  } else {
    writeJsonFile(join(stagingDir, DATA_FILES.hostSoftwareState), {});
    writeSshActivityDatabaseForRestore(
      join(stagingDir, DATA_FILES.sshActivityDb),
      [],
      doc.exportedAt,
    );
    writeTrafficDatabaseForRestore(join(stagingDir, DATA_FILES.trafficDb), {
      httpAccessLogs: [],
      streamAccessLogs: [],
      logOffsets: [],
    });
  }
}

/**
 * 全量覆盖恢复 `*.bin` 备份包：
 * - 前置校验：互斥锁、无运行中远端任务、显式二次确认、待导入数据包管理员密码 scrypt 强校验；
 * - 优雅销毁：清理终端会话、AI 审批队列、内网预览会话、SSH 连接池与 SQLite 句柄；
 * - Docker 挂载卷安全：在 DATA_DIR 内部通过同分区隐藏目录执行子项原子置换与自动回滚，绝不删除 DATA_DIR 根目录本身。
 */
export function importFullBackupBinary(
  buffer: Buffer,
  options: {
    password: string;
    confirmOverwrite: boolean;
    includeAuxiliary?: boolean;
    /** 单元测试可跳过恢复后的后台 SSH 自动探活 */
    skipPostRestoreProbe?: boolean;
  },
): BackupRestoreResult {
  if (globalForBackup.__hncBackupRestoreInProgress) {
    throw new Error("当前正在执行另一项配置恢复操作，请稍候再试。");
  }

  if (!options.confirmOverwrite) {
    throw new Error("请先勾选二次确认选项，确认清空现有配置后再执行导入。");
  }

  if (!options.password || options.password.length === 0) {
    throw new Error("请输入即将导入的数据包的管理员登录密码。");
  }

  if (softwareTaskManager.hasRunningTasks() || hasRunningDeployJobs() || hasIssuingCertificates()) {
    throw new Error(
      "检测到当前存在正在执行的后台软件维护、配置下发或证书签发任务，请等待完成或手动终止后再导入备份。",
    );
  }

  // 在触碰任何现有状态前，先完成二进制解码、版本迁移、结构校验与目标包密码核验
  const { header, rawJson } = decodeBackupBinary(buffer, {
    maxSupportedSchemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
  });
  const migrated = migrateAndValidateBackup(rawJson, header.schemaVersion);

  if (!verifyPasswordAgainstHash(options.password, migrated.document.core.auth.passwordHash)) {
    throw new Error("密码与待导入数据包的管理员密码不匹配，导入已中止，当前系统数据未受任何影响。");
  }

  const includeAuxiliary = options.includeAuxiliary ?? true;
  const dataDir = getDataDir();
  mkdirSync(dataDir, { recursive: true });
  cleanupStaleStagingDirs(dataDir);

  const txId = randomUUID().slice(0, 8);
  const stagingDir = join(dataDir, `${RESTORE_TEMP_PREFIX}staging-${txId}`);
  const rollbackDir = join(dataDir, `${RESTORE_TEMP_PREFIX}rollback-${txId}`);

  globalForBackup.__hncBackupRestoreInProgress = true;
  let movedOldEntries: string[] = [];
  let movedNewEntries: string[] = [];

  try {
    // 1. 先在同分区暂存目录构建完整新数据（若构建失败，现网服务与数据丝毫不受影响）
    buildStagedDataDir(stagingDir, migrated.document, includeAuxiliary);

    // 2. 优雅终止活跃会话与连接池，彻底关闭 SQLite 句柄释放文件锁
    clearPendingAiTerminalApprovals();
    sshSessionManager.closeAllSessions("系统正在导入备份配置，终端会话已自动关闭。");
    clearAllPreviewSessions();
    sshHostMonitor.resetForRestore();
    routerMonitor.resetForRestore();
    sshActivityStore.prepareForRestore();
    closeTrafficDb();

    // 3. 将 DATA_DIR 中除临时事务目录外的全部既有文件/目录移入同分区回滚目录（绝不删除 DATA_DIR 挂载根）
    mkdirSync(rollbackDir, { recursive: true });
    const existingEntries = readdirSync(dataDir).filter(
      (name) => !name.startsWith(RESTORE_TEMP_PREFIX),
    );

    for (const name of existingEntries) {
      renameSync(join(dataDir, name), join(rollbackDir, name));
      movedOldEntries.push(name);
    }

    // 4. 将暂存目录中的全新数据原子移入 DATA_DIR
    const stagedEntries = readdirSync(stagingDir);
    for (const name of stagedEntries) {
      renameSync(join(stagingDir, name), join(dataDir, name));
      movedNewEntries.push(name);
    }

    // 5. 清理临时目录与旧内存缓存
    rmSync(stagingDir, { recursive: true, force: true });
    rmSync(rollbackDir, { recursive: true, force: true });
    invalidateAuthCache();
    clearGitHubReleaseCache();
    softwareTaskManager.clearFinishedTasks();
    resetAllDeployJobs();

    // 6. 后台异步向新导入的主机建立保活探活连接
    if (!options.skipPostRestoreProbe) {
      void sshHostMonitor.refreshAllHosts(true);
      void routerMonitor.refreshAllRouters();
    }

    return {
      restoredAt: new Date().toISOString(),
      sourceSchemaVersion: migrated.sourceSchemaVersion,
      targetSchemaVersion: migrated.targetSchemaVersion,
      migrated: migrated.migrated,
      migrationNotes: migrated.migrationNotes,
      includedAuxiliary: includeAuxiliary,
      summary: migrated.summary,
      theme: migrated.document.clientPreferences?.theme,
    };
  } catch (err) {
    // 发生任何异常时自动从同分区 rollbackDir 完整回滚，保障系统绝不处于半损状态
    try {
      for (const name of movedNewEntries) {
        const target = join(dataDir, name);
        if (existsSync(target)) {
          rmSync(target, { recursive: true, force: true });
        }
      }
      for (const name of movedOldEntries) {
        const src = join(rollbackDir, name);
        if (existsSync(src)) {
          renameSync(src, join(dataDir, name));
        }
      }
    } catch {
      // ignore secondary rollback errors
    } finally {
      try {
        if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
        if (existsSync(rollbackDir)) rmSync(rollbackDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    throw err;
  } finally {
    globalForBackup.__hncBackupRestoreInProgress = false;
  }
}
