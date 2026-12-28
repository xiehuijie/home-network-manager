import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { formatHostKeyFingerprint } from "./client";
import { parseTelemetryOutput } from "./monitor";
import {
  createSshHost,
  deleteSshHost,
  getSshHostRecord,
  listSshHosts,
  migrateLegacySshTelemetry,
  setSshHostTrustedFingerprint,
  updateSshHost,
} from "./store";
import { saveSshHostTelemetry } from "./telemetry-store";

describe("ssh host store & fingerprint utils", () => {
  let tempDir: string;
  const originalDataDir = process.env.DATA_DIR;
  const originalPassword = process.env.ADMIN_PASSWORD;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-ssh-test-"));
    process.env.DATA_DIR = tempDir;
    process.env.ADMIN_PASSWORD = "unit-test-admin-password";
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalPassword === undefined) {
      delete process.env.ADMIN_PASSWORD;
    } else {
      process.env.ADMIN_PASSWORD = originalPassword;
    }
  });

  it("formats SSH host key buffer to OpenSSH SHA256 fingerprint", () => {
    const fp = formatHostKeyFingerprint(Buffer.from("sample-host-key-bytes", "utf8"));
    expect(fp.startsWith("SHA256:")).toBe(true);
    expect(fp.endsWith("=")).toBe(false);
  });

  it("stores credentials in plain JSON file and masks them in public view", async () => {
    const created = await createSshHost({
      name: "OpenWrt Main",
      host: "192.168.1.1",
      port: 22,
      username: "root",
      authType: "password",
      password: "super-secret-router-pass",
      fingerprintPolicy: "strict",
      tags: ["router", "openwrt"],
    });

    expect(created.hasPassword).toBe(true);
    expect(created.hasPrivateKey).toBe(false);
    expect("password" in created).toBe(false);

    const record = getSshHostRecord(created.id);
    expect(record?.password).toBe("super-secret-router-pass");

    const list = listSshHosts();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(created.id);
  });

  it("preserves existing password on partial update and updates trusted fingerprint", async () => {
    const created = await createSshHost({
      name: "NAS",
      host: "192.168.1.10",
      username: "admin",
      authType: "password",
      password: "nas-password",
      fingerprintPolicy: "strict",
    });

    const updated = await updateSshHost(created.id, { name: "Synology NAS", port: 2222 });
    expect(updated?.name).toBe("Synology NAS");
    expect(updated?.port).toBe(2222);
    expect(getSshHostRecord(created.id)?.password).toBe("nas-password");

    const trusted = await setSshHostTrustedFingerprint(created.id, "SHA256:abc123fingerprint");
    expect(trusted?.trustedFingerprint).toBe("SHA256:abc123fingerprint");

    expect(await deleteSshHost(created.id)).toBe(true);
    expect(listSshHosts()).toHaveLength(0);
  });

  it("parses Linux/OpenWrt telemetry output and persists historical snapshot", async () => {
    const sample = [
      "OS=Debian GNU/Linux 13 (trixie)",
      "KERNEL=Linux 6.12.0 x86_64",
      "UPTIME=93600",
      "LOAD=0.42",
      "MEM_TOTAL=8192000",
      "MEM_AVAIL=4096000",
      "DISK=104857600 31457280",
      "IPS=192.168.10.10,10.0.0.1,",
      "NICS=3",
    ].join("\n");

    const collectedAt = "2026-12-11T00:25:00.000Z";
    const telemetry = parseTelemetryOutput(sample, collectedAt);
    expect(telemetry.osVersion).toBe("Debian GNU/Linux 13 (trixie)");
    expect(telemetry.uptimeSeconds).toBe(93600);
    expect(telemetry.memoryTotalMb).toBe(8000);
    expect(telemetry.memoryUsedMb).toBe(4000);
    expect(telemetry.diskTotalGb).toBe(100);
    expect(telemetry.diskUsedGb).toBe(30);
    expect(telemetry.ipAddresses).toEqual(["192.168.10.10", "10.0.0.1"]);
    expect(telemetry.nicCount).toBe(3);

    const created = await createSshHost({
      name: "Router",
      host: "192.168.10.10",
      username: "root",
      authType: "password",
      password: "pass",
    });
    await saveSshHostTelemetry(created.id, telemetry);

    const hosts = listSshHosts();
    expect(hosts[0].lastTelemetry?.osVersion).toBe("Debian GNU/Linux 13 (trixie)");
    expect(hosts[0].lastTelemetry?.collectedAt).toBe(collectedAt);
  });

  it("migrates legacy inline telemetry out of the credentials file", async () => {
    const hostsFile = join(tempDir, "ssh-hosts.json");
    writeFileSync(
      hostsFile,
      JSON.stringify([
        {
          id: "host-legacy",
          name: "Legacy Router",
          host: "192.168.1.1",
          port: 22,
          username: "root",
          authType: "password",
          password: "legacy-pass",
          fingerprintPolicy: "strict",
          tags: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          lastTelemetry: {
            osVersion: "OpenWrt 23.05",
            ipAddresses: ["192.168.1.1"],
            collectedAt: "2026-01-02T00:00:00.000Z",
          },
        },
      ]),
      "utf8",
    );

    await migrateLegacySshTelemetry();

    const record = getSshHostRecord("host-legacy") as unknown as { lastTelemetry?: unknown };
    expect(record.lastTelemetry).toBeUndefined();
    expect(readFileSync(hostsFile, "utf8")).not.toContain("lastTelemetry");
    expect(listSshHosts()[0].lastTelemetry?.osVersion).toBe("OpenWrt 23.05");

    // 迁移后遥测写入不再触碰凭据文件（消除轮询写放大）
    const hostsSnapshot = readFileSync(hostsFile, "utf8");
    await saveSshHostTelemetry("host-legacy", {
      ipAddresses: [],
      collectedAt: "2026-01-03T00:00:00.000Z",
    });
    expect(readFileSync(hostsFile, "utf8")).toBe(hostsSnapshot);
  });

  it("does not lose user edits that land during the async telemetry collection gap", async () => {
    const created = await createSshHost({
      name: "PVE",
      host: "192.168.10.30",
      username: "root",
      authType: "password",
      password: "pve-pass",
    });

    // 模拟 monitor：读取主机 -> await 远端 exec -> 落盘遥测
    const collectedAt = "2026-01-05T00:00:00.000Z";
    const collection = (async () => {
      getSshHostRecord(created.id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await saveSshHostTelemetry(created.id, { ipAddresses: ["192.168.10.30"], collectedAt });
    })();

    // 采集等待期间用户改了主机名与端口
    await new Promise((resolve) => setTimeout(resolve, 1));
    const updated = await updateSshHost(created.id, { name: "PVE 主机", port: 2222 });
    await collection;

    expect(updated?.name).toBe("PVE 主机");
    expect(updated?.port).toBe(2222);
    const final = getSshHostRecord(created.id);
    expect(final?.name).toBe("PVE 主机");
    expect(final?.port).toBe(2222);
    expect(listSshHosts()[0].lastTelemetry?.collectedAt).toBe(collectedAt);
  });
});
