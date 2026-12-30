import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { readAiSettings, upsertAiProfile } from "../ai/store";
import {
  createSessionToken,
  setupAdminPassword,
  verifyAdminPassword,
  verifySessionToken,
} from "../auth";
import { getGitHubAccessSettings, saveGitHubAccessSettings } from "../github/access";
import { readMeshWorkspace, syncSelectedMeshNodes, upsertMeshClient } from "../mesh/store";
import {
  readTransparentProxyWorkspace,
  setProxyTargetHosts,
  upsertProxySubscription,
} from "../proxy/store";
import {
  hasCertFiles,
  readCertFiles,
  readServicesWorkspace,
  upsertCertificateRecord,
  upsertProxyService,
  upsertStreamForward,
} from "../services/store";
import {
  closeTrafficDb,
  getLogOffset,
  insertHttpAccessLogs,
  insertStreamAccessLogs,
  queryTrafficStats,
  saveLogOffset,
} from "../services/traffic-db";
import { getSqliteUserVersion, runSqliteMigrations } from "../sqlite-migrator";
import { sshActivityStore } from "../ssh/activity-store";
import { createSshHost, listSshHostRecords } from "../ssh/store";
import { createRouter, listRouterRecords } from "../router/store";

import { decodeBackupBinary, encodeBackupBinary, inspectBackupBinaryHeader } from "./binary-codec";
import { migrateAndValidateBackup } from "./migrator";
import { exportFullBackupBinary, importFullBackupBinary, inspectBackupBinary } from "./service";
import {
  BACKUP_HEADER_BYTES,
  CURRENT_BACKUP_SCHEMA_VERSION,
  MAX_BACKUP_UNCOMPRESSED_BYTES,
  type BackupMigrationStep,
} from "./types";

describe("Full configuration binary backup & restore (*.bin)", () => {
  const originalDataDir = process.env.DATA_DIR;
  let tempRoot = "";
  let sourceDir = "";
  let targetDir = "";

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "hnc-backup-test-"));
    sourceDir = join(tempRoot, "source-data");
    targetDir = join(tempRoot, "target-data");
    process.env.DATA_DIR = sourceDir;
  });

  afterEach(() => {
    sshActivityStore.prepareForRestore();
    closeTrafficDb();
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (tempRoot && existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  async function seedSourceData(password: string) {
    await setupAdminPassword(password);

    const host = createSshHost({
      name: "杭州主节点",
      host: "192.168.10.10",
      port: 22,
      username: "xiehuijie",
      authType: "privateKey",
      privateKey:
        "-----BEGIN OPENSSH PRIVATE KEY-----\nTEST-KEY\n-----END OPENSSH PRIVATE KEY-----",
      proxy: { enabled: true, url: "http://192.168.10.10:7890" },
      tags: ["主网关"],
    });

    // SSH 活动记录：一条已结束，一条导出时仍处于 active 状态
    const doneAct = sshActivityStore.openActivity({
      hostId: host.id,
      hostName: host.name,
      category: "software",
      kind: "task",
      reason: "安装 Docker",
      initialTranscript: "$ apt-get install docker\nOK\n",
    });
    sshActivityStore.closeActivity(doneAct.id, { status: "completed", exitCode: 0 });

    const liveAct = sshActivityStore.openActivity({
      hostId: host.id,
      hostName: host.name,
      category: "host",
      kind: "session",
      reason: "后台保活长连接",
      initialTranscript: "[keepalive] online\n",
    });
    sshActivityStore.appendTranscript(liveAct.id, "heartbeat #1\n");

    // 组网、透明代理、服务网关与证书文件
    syncSelectedMeshNodes([host.id]);
    upsertMeshClient({ name: "iPhone 漫游", routeMode: "lan" });

    setProxyTargetHosts([host.id]);
    upsertProxySubscription({ name: "主力机场", url: "https://example.com/sub" });

    const { cert } = upsertCertificateRecord({
      name: "主域名证书",
      domains: ["home.example.com"],
      source: "manual",
      certPem: "-----BEGIN CERTIFICATE-----\nCERT-DATA\n-----END CERTIFICATE-----",
      keyPem: "-----BEGIN PRIVATE KEY-----\nKEY-DATA\n-----END PRIVATE KEY-----",
    });
    upsertProxyService({
      name: "控制台入口",
      domains: ["home.example.com"],
      upstreamHost: "127.0.0.1",
      upstreamPort: 3000,
      sslEnabled: true,
      sslCertId: cert.id,
    });
    upsertStreamForward({
      name: "SSH 端口转发",
      listenPort: 2222,
      protocol: "tcp",
      upstreamHost: "192.168.10.10",
      upstreamPort: 22,
    });

    // 网关流量 SQLite（含增量采集偏移量）
    insertHttpAccessLogs([
      {
        ts: Date.now(),
        hostId: host.id,
        hostName: host.name,
        serviceId: "svc-1",
        serviceName: "控制台入口",
        domain: "home.example.com",
        clientIp: "192.168.10.88",
        method: "GET",
        uri: "/dashboard",
        status: 200,
        requestTimeMs: 12.5,
        upstreamTimeMs: 10.1,
        bytesSent: 4096,
        requestLength: 512,
        userAgent: "TestAgent",
        referer: "-",
      },
    ]);
    insertStreamAccessLogs([
      {
        ts: Date.now(),
        hostId: host.id,
        hostName: host.name,
        serviceId: "stream-1",
        serviceName: "SSH 端口转发",
        clientIp: "192.168.10.88",
        protocol: "tcp",
        status: "200",
        sessionTimeMs: 1200,
        bytesSent: 1024,
        bytesReceived: 2048,
        upstreamAddr: "192.168.10.10:22",
      },
    ]);
    saveLogOffset(host.id, "http", "inode-12345", 98765);

    // GitHub 与 AI 配置
    saveGitHubAccessSettings({ mode: "mirror", mirrorPreset: "gh-proxy" });
    upsertAiProfile({
      name: "主力助手",
      provider: "openai",
      apiKey: "sk-test-secret",
      model: "gpt-4.1",
      setAsDefault: true,
    });

    // 主机软件探测缓存
    writeFileSync(
      join(sourceDir, "host-software-state.json"),
      JSON.stringify({
        [host.id]: {
          hostId: host.id,
          adapterId: "debian",
          verified: true,
          software: [],
          systemUpgradable: [],
          updatedAt: new Date().toISOString(),
        },
      }),
      "utf8",
    );

    return { host, cert, doneAct, liveAct };
  }

  it("exports *.bin and atomically wipes + restores all configs, certs, and SQLite tables", async () => {
    const sourcePassword = "SourcePassword#2026";
    const { host, cert, liveAct } = await seedSourceData(sourcePassword);
    const router = createRouter({
      name: "主路由",
      baseUrl: "https://192.168.9.1/",
      username: "admin",
      password: "tok-xyz",
      tags: ["核心"],
    });

    const exported = exportFullBackupBinary({ theme: "dark" });
    expect(exported.filename).toMatch(/^hnc-backup-\d{8}-\d{6}\.bin$/);
    expect(exported.buffer.byteLength).toBeGreaterThan(BACKUP_HEADER_BYTES);

    const inspection = inspectBackupBinary(exported.buffer);
    expect(inspection.compatible).toBe(true);
    expect(inspection.migrated).toBe(false);
    expect(inspection.summary.sshHostCount).toBe(1);
    expect(inspection.summary.sshActivityCount).toBe(2);
    expect(inspection.summary.serviceCertFileCount).toBe(1);
    expect(inspection.summary.trafficHttpLogCount).toBe(1);
    expect(inspection.summary.trafficStreamLogCount).toBe(1);
    expect(inspection.summary.trafficOffsetCount).toBe(1);
    expect(inspection.summary.routerCount).toBe(1);
    expect(inspection.summary.theme).toBe("dark");

    // 切换到已有旧脏数据的目标 DATA_DIR
    sshActivityStore.prepareForRestore();
    closeTrafficDb();
    process.env.DATA_DIR = targetDir;

    await setupAdminPassword("OldTargetPassword#999");
    const oldToken = createSessionToken();
    expect(verifySessionToken(oldToken)).not.toBeNull();

    createSshHost({
      name: "即将被清除的旧主机",
      host: "10.0.0.99",
      port: 22,
      username: "root",
      authType: "password",
      password: "old",
    });
    const { cert: staleCert } = upsertCertificateRecord({
      name: "旧证书",
      domains: ["stale.example.com"],
      source: "manual",
      certPem: "STALE-CERT",
      keyPem: "STALE-KEY",
    });
    writeFileSync(join(targetDir, "legacy-leftover.json"), '{"stale":true}', "utf8");

    // 1. 密码错误时必须直接拒绝，且目标数据毫发无损
    expect(() =>
      importFullBackupBinary(exported.buffer, {
        password: "WrongPassword#000",
        confirmOverwrite: true,
        skipPostRestoreProbe: true,
      }),
    ).toThrow(/密码与待导入数据包的管理员密码不匹配/);
    expect(await verifyAdminPassword("OldTargetPassword#999")).toBe(true);
    expect(listSshHostRecords()[0]?.name).toBe("即将被清除的旧主机");
    expect(existsSync(join(targetDir, "legacy-leftover.json"))).toBe(true);

    // 2. 未勾选二次确认时拒绝导入
    expect(() =>
      importFullBackupBinary(exported.buffer, {
        password: sourcePassword,
        confirmOverwrite: false,
        skipPostRestoreProbe: true,
      }),
    ).toThrow(/二次确认/);

    // 3. 正确密码 + 二次确认 -> 原子全量清空并恢复
    const restoreRes = importFullBackupBinary(exported.buffer, {
      password: sourcePassword,
      confirmOverwrite: true,
      includeAuxiliary: true,
      skipPostRestoreProbe: true,
    });
    expect(restoreRes.includedAuxiliary).toBe(true);
    expect(restoreRes.theme).toBe("dark");

    // 旧脏数据与旧会话彻底清除
    expect(existsSync(join(targetDir, "legacy-leftover.json"))).toBe(false);
    expect(hasCertFiles(staleCert.id)).toBe(false);
    expect(verifySessionToken(oldToken)).toBeNull();
    expect(await verifyAdminPassword("OldTargetPassword#999")).toBe(false);
    expect(await verifyAdminPassword(sourcePassword)).toBe(true);

    // 核心配置与证书私钥 100% 还原
    const hosts = listSshHostRecords();
    expect(hosts).toHaveLength(1);
    expect(hosts[0]?.id).toBe(host.id);
    expect(hosts[0]?.privateKey).toContain("TEST-KEY");
    expect(hosts[0]?.proxy?.url).toBe("http://192.168.10.10:7890");

    expect(readMeshWorkspace().nodes).toHaveLength(1);
    expect(readMeshWorkspace().clients).toHaveLength(1);
    expect(readTransparentProxyWorkspace().subscriptions).toHaveLength(1);
    expect(readServicesWorkspace().proxies).toHaveLength(1);
    expect(readServicesWorkspace().streams).toHaveLength(1);
    expect(readCertFiles(cert.id)?.keyPem).toContain("KEY-DATA");
    expect(getGitHubAccessSettings().mode).toBe("mirror");
    expect(readAiSettings().profiles[0]?.apiKey).toBe("sk-test-secret");
    const restoredRouters = listRouterRecords();
    expect(restoredRouters).toHaveLength(1);
    expect(restoredRouters[0]?.id).toBe(router.id);
    expect(restoredRouters[0]?.username).toBe("admin");
    expect(restoredRouters[0]?.password).toBe("tok-xyz");
    expect(restoredRouters[0]?.baseUrl).toBe("https://192.168.9.1");

    // 双 SQLite 全表完整还原（且原 active 会话安全归档为 closed，log_offsets 完整保留）
    const acts = sshActivityStore.listHostActivities(host.id, { limit: 20 });
    expect(acts.total).toBe(2);
    expect(acts.activeCount).toBe(0);
    const restoredLive = sshActivityStore.getActivity(liveAct.id);
    expect(restoredLive?.status).toBe("closed");
    expect(restoredLive?.transcript).toContain("heartbeat #1");

    const trafficStats = queryTrafficStats({ rangeHours: 24 });
    expect(trafficStats.summary.totalRequests).toBe(2);
    expect(getLogOffset(host.id, "http")).toEqual({ inode: "inode-12345", byteOffset: 98765 });
  });

  it("supports restoring core configs while resetting auxiliary logs when includeAuxiliary is false", async () => {
    const pwd = "CoreOnlyPass#2026";
    const { host } = await seedSourceData(pwd);
    const { buffer } = exportFullBackupBinary();

    sshActivityStore.prepareForRestore();
    closeTrafficDb();
    process.env.DATA_DIR = targetDir;

    importFullBackupBinary(buffer, {
      password: pwd,
      confirmOverwrite: true,
      includeAuxiliary: false,
      skipPostRestoreProbe: true,
    });

    expect(listSshHostRecords()).toHaveLength(1);
    expect(sshActivityStore.listHostActivities(host.id).total).toBe(0);
    expect(queryTrafficStats({ rangeHours: 24 }).summary.totalRequests).toBe(0);
    expect(getLogOffset(host.id, "http")).toBeNull();
  });

  it("rejects tampered, truncated, wrong-magic, future-version, and zip-bomb *.bin buffers", async () => {
    await seedSourceData("CodecCheck#2026");
    const { buffer } = exportFullBackupBinary();

    // 1. 魔术头不匹配
    const badMagic = Buffer.from(buffer);
    badMagic[0] = 0x00;
    expect(() => inspectBackupBinaryHeader(badMagic)).toThrow(/魔术头/);

    // 2. 截断文件
    const truncated = buffer.subarray(0, buffer.byteLength - 5);
    expect(() => inspectBackupBinaryHeader(truncated)).toThrow(/截断/);

    // 3. 单字节 SHA-256 篡改
    const tamperedHash = Buffer.from(buffer);
    tamperedHash[40] ^= 0xff;
    expect(() => decodeBackupBinary(tamperedHash)).toThrow(/SHA-256/);

    // 4. 未来高版本（v99）在 O(1) 头部检查阶段即阻断
    const futureVer = Buffer.from(buffer);
    futureVer.writeUInt32BE(99, 12);
    expect(() => decodeBackupBinary(futureVer, { maxSupportedSchemaVersion: 1 })).toThrow(
      /高于当前控制台支持的版本/,
    );

    // 5. 伪造超大解压体积（防解压炸弹）
    const hugeRaw = Buffer.from(buffer);
    hugeRaw.writeUInt32BE(MAX_BACKUP_UNCOMPRESSED_BYTES + 1024, 24);
    expect(() => inspectBackupBinaryHeader(hugeRaw)).toThrow(/超出安全限制/);
  });

  it("runs sequential migration pipeline (v1 -> v2 -> v3) and blocks path traversal certIds", async () => {
    await seedSourceData("MigrationPass#2026");
    const { buffer } = exportFullBackupBinary();
    const { header, rawJson } = decodeBackupBinary(buffer);

    const start = header.schemaVersion;
    const mockMigrations: Record<number, BackupMigrationStep> = {
      [start]: {
        fromVersion: start,
        toVersion: start + 1,
        note: `补齐 v${start + 1} 默认字段`,
        migrate: (doc) => ({ ...doc, marker: true }),
      },
      [start + 1]: {
        fromVersion: start + 1,
        toVersion: start + 2,
        note: `标准化 v${start + 2} 主题偏好`,
        migrate: (doc) => ({ ...doc, clientPreferences: { theme: "light" } }),
      },
    };

    const migrated = migrateAndValidateBackup(rawJson, start, {
      targetVersion: start + 2,
      migrations: mockMigrations,
    });
    expect(migrated.migrated).toBe(true);
    expect(migrated.sourceSchemaVersion).toBe(start);
    expect(migrated.targetSchemaVersion).toBe(start + 2);
    expect(migrated.migrationNotes).toEqual([
      `v${start} → v${start + 1}：补齐 v${start + 1} 默认字段`,
      `v${start + 1} → v${start + 2}：标准化 v${start + 2} 主题偏好`,
    ]);
    expect(migrated.document.clientPreferences?.theme).toBe("light");

    // 非法证书 ID 路径穿越拦截
    const evilDoc = structuredClone(rawJson) as Record<string, unknown>;
    const core = evilDoc.core as Record<string, unknown>;
    const services = core.services as Record<string, unknown>;
    services.certFiles = {
      "../escape": { fullchainPem: "a", privkeyPem: "b" },
    };
    const evilBin = encodeBackupBinary(evilDoc as never);
    expect(() => inspectBackupBinary(evilBin)).toThrow(/路径穿越/);
  });

  it("migrates legacy v1 backups that lack core.routers into an empty segment", async () => {
    await seedSourceData("LegacyRouters#2026");
    const { rawJson } = decodeBackupBinary(exportFullBackupBinary().buffer);

    // 模拟旧版 v1 备份：schemaVersion 回退为 1 且不含 core.routers 分段
    const doc = structuredClone(rawJson) as Record<string, unknown>;
    doc.schemaVersion = 1;
    delete (doc.core as Record<string, unknown>).routers;

    const migrated = migrateAndValidateBackup(doc, 1);
    expect(migrated.migrated).toBe(true);
    expect(migrated.sourceSchemaVersion).toBe(1);
    expect(migrated.targetSchemaVersion).toBe(CURRENT_BACKUP_SCHEMA_VERSION);
    expect(migrated.migrationNotes).toEqual(["v1 → v2：新增 iKuai 路由器配置分段（core.routers）"]);
    expect(migrated.document.core.routers).toEqual([]);
  });

  it("executes SQLite PRAGMA user_version migrations idempotently", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const steps = [
        {
          version: 1,
          description: "create demo table",
          up: (d: DatabaseSync) => {
            d.exec("CREATE TABLE demo (id INTEGER PRIMARY KEY, name TEXT)");
          },
        },
        {
          version: 2,
          description: "add note column",
          up: (d: DatabaseSync) => {
            d.exec("ALTER TABLE demo ADD COLUMN note TEXT DEFAULT ''");
          },
        },
      ];

      expect(getSqliteUserVersion(db)).toBe(0);
      expect(runSqliteMigrations(db, steps)).toBe(2);
      expect(getSqliteUserVersion(db)).toBe(2);
      // 重复调用完全幂等
      expect(runSqliteMigrations(db, steps)).toBe(2);
    } finally {
      db.close();
    }
  });
});
