import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { readAiSettings, upsertAiProfile } from "../ai/store";
import { parseSshAuditOutput } from "./log-analyzer";

describe("AI settings & SSH log audit", () => {
  let tempDir: string;
  const origDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-feature-test-"));
    process.env.DATA_DIR = tempDir;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (origDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = origDataDir;
    }
  });

  it("persists AI assistant profiles and sets default profile", async () => {
    const { settings, profile } = await upsertAiProfile({
      name: "DeepSeek Main",
      provider: "deepseek",
      apiKey: "sk-test-123",
      model: "deepseek-chat",
      setAsDefault: true,
    });

    expect(settings.defaultProfileId).toBe(profile.id);
    expect(readAiSettings().profiles).toHaveLength(1);
  });

  it("parses systemd journalctl JSON SSH accepted and rejected logs", () => {
    const raw = [
      "__SRC=journalctl__",
      JSON.stringify({
        __REALTIME_TIMESTAMP: "1796922278527871",
        SYSLOG_PID: "80031",
        MESSAGE:
          "Accepted publickey for xiehuijie from 192.168.10.127 port 51995 ssh2: ED25519 SHA256:YUnwJlh",
      }),
      JSON.stringify({
        __REALTIME_TIMESTAMP: "1796922300000000",
        SYSLOG_PID: "80099",
        MESSAGE: "Failed password for invalid user admin from 203.0.113.42 port 40122 ssh2",
      }),
    ].join("\n");

    const report = parseSshAuditOutput("host-1", raw);
    expect(report.source).toBe("journalctl");
    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0].user).toBe("xiehuijie");
    expect(report.accepted[0].ip).toBe("192.168.10.127");
    expect(report.rejected).toHaveLength(1);
    expect(report.rejected[0].user).toBe("admin");
    expect(report.rejected[0].ip).toBe("203.0.113.42");
    expect(report.summary.topRejectedIps[0]).toEqual({ ip: "203.0.113.42", count: 1 });
  });
});
