import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { appendAuthAudit, flushAuditWrites, getAuditLogPath, resetAuditDedupe } from "./audit";

describe("auth audit log", () => {
  const originalDataDir = process.env.DATA_DIR;
  const originalMaxBytes = process.env.AUDIT_LOG_MAX_BYTES;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-audit-test-"));
    process.env.DATA_DIR = tempDir;
    delete process.env.AUDIT_LOG_MAX_BYTES;
    resetAuditDedupe();
  });

  afterEach(() => {
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalMaxBytes === undefined) {
      delete process.env.AUDIT_LOG_MAX_BYTES;
    } else {
      process.env.AUDIT_LOG_MAX_BYTES = originalMaxBytes;
    }
    rmSync(tempDir, { recursive: true, force: true });
    resetAuditDedupe();
  });

  function readLines(): string[] {
    const path = getAuditLogPath();
    if (!existsSync(path)) {
      return [];
    }
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.length > 0);
  }

  it("points at DATA_DIR/audit/auth.jsonl", () => {
    expect(getAuditLogPath()).toBe(join(tempDir, "audit", "auth.jsonl"));
  });

  it("writes one JSON line per event with only whitelisted fields", async () => {
    appendAuthAudit("login.success", {
      ipClass: "lan-direct",
      ipKey: "192.168.1.55",
      outcome: "ok",
      detail: "browser",
    });
    await flushAuditWrites();

    const lines = readLines();
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(Object.keys(record).sort()).toEqual(
      ["detail", "event", "ipClass", "ipKey", "outcome", "ts"].sort(),
    );
    expect(record.event).toBe("login.success");
    expect(record.ipClass).toBe("lan-direct");
    expect(record.outcome).toBe("ok");
    expect(typeof record.ts).toBe("string");
  });

  it("never lets credential-looking material reach the file bytes", async () => {
    appendAuthAudit("login.fail", { detail: "password=hunter2secret" });
    appendAuthAudit("mfa.setup", { detail: "totp secret: JBSWY3DPEHPK3PXP" });
    appendAuthAudit("recovery.use", { detail: "code=deadbeefcafebabe1234" });
    appendAuthAudit("login.blocked", { ipKey: null, outcome: "deny", detail: "cooldown=880s" });
    await flushAuditWrites();

    const raw = readFileSync(getAuditLogPath(), "utf8");
    expect(raw).not.toContain("hunter2secret");
    expect(raw).not.toContain("JBSWY3DPEHPK3PXP");
    expect(raw).not.toContain("deadbeefcafebabe1234");
    // 无害 detail 原样保留（截断 120 字符以内）
    expect(raw).toContain("cooldown=880s");
  });

  it("dedupes repeated events sharing a dedupeKey within the window", async () => {
    appendAuthAudit("login.blocked", {
      dedupeKey: "loginShared:shared:unknown:a",
      outcome: "deny",
    });
    appendAuthAudit("login.blocked", {
      dedupeKey: "loginShared:shared:unknown:a",
      outcome: "deny",
    });
    appendAuthAudit("login.blocked", {
      dedupeKey: "loginShared:shared:unknown:b",
      outcome: "deny",
    });
    await flushAuditWrites();
    expect(readLines()).toHaveLength(2);
  });

  it("rotates to auth.jsonl.1 once the file exceeds AUDIT_LOG_MAX_BYTES", async () => {
    process.env.AUDIT_LOG_MAX_BYTES = "120";
    for (let i = 0; i < 6; i += 1) {
      appendAuthAudit("login.fail", {
        ipKey: `203.0.113.${i}`,
        outcome: "deny",
        detail: `attempt-${i}`,
      });
    }
    await flushAuditWrites();

    const rotated = `${getAuditLogPath()}.1`;
    expect(existsSync(rotated)).toBe(true);
    expect(statSync(rotated).size).toBeGreaterThan(0);
    // 轮换后当前文件只含最新一段事件
    const lines = readLines();
    expect(lines.length).toBeLessThan(6);
    expect(lines.some((line) => line.includes("attempt-0"))).toBe(false);
  });

  it("swallows write failures when the data dir is unwritable (parent is a file)", async () => {
    const blocker = join(tempDir, "blocker-file");
    writeFileSync(blocker, "not a directory", "utf8");
    process.env.DATA_DIR = join(blocker, "nested-data");

    expect(() => appendAuthAudit("login.success", { ipKey: "10.0.0.1" })).not.toThrow();
    await flushAuditWrites();
    expect(existsSync(join(blocker, "nested-data"))).toBe(false);
  });

  it("truncates oversized details defensively", async () => {
    mkdirSync(join(tempDir, "audit"), { recursive: true });
    appendAuthAudit("logout", { detail: "x".repeat(500) });
    await flushAuditWrites();
    const lines = readLines();
    const record = JSON.parse(lines[0]) as { detail: string };
    expect(record.detail.length).toBeLessThanOrEqual(120);
  });
});
