import { mkdtempSync, rmSync } from "node:fs";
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
  saveSshHostTelemetry,
  setSshHostTrustedFingerprint,
  updateSshHost,
} from "./store";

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

  it("stores credentials in plain JSON file and masks them in public view", () => {
    const created = createSshHost({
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

  it("preserves existing password on partial update and updates trusted fingerprint", () => {
    const created = createSshHost({
      name: "NAS",
      host: "192.168.1.10",
      username: "admin",
      authType: "password",
      password: "nas-password",
      fingerprintPolicy: "strict",
    });

    const updated = updateSshHost(created.id, { name: "Synology NAS", port: 2222 });
    expect(updated?.name).toBe("Synology NAS");
    expect(updated?.port).toBe(2222);
    expect(getSshHostRecord(created.id)?.password).toBe("nas-password");

    const trusted = setSshHostTrustedFingerprint(created.id, "SHA256:abc123fingerprint");
    expect(trusted?.trustedFingerprint).toBe("SHA256:abc123fingerprint");

    expect(deleteSshHost(created.id)).toBe(true);
    expect(listSshHosts()).toHaveLength(0);
  });

  it("parses Linux/OpenWrt telemetry output and persists historical snapshot", () => {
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

    const created = createSshHost({
      name: "Router",
      host: "192.168.10.10",
      username: "root",
      authType: "password",
      password: "pass",
    });
    saveSshHostTelemetry(created.id, telemetry);

    const hosts = listSshHosts();
    expect(hosts[0].lastTelemetry?.osVersion).toBe("Debian GNU/Linux 13 (trixie)");
    expect(hosts[0].lastTelemetry?.collectedAt).toBe(collectedAt);
  });
});
