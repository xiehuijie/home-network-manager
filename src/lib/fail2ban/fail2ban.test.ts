import { describe, expect, it } from "vite-plus/test";

import {
  buildManagedJailIni,
  parseBanIpWithTime,
  parseFail2banLogLines,
  parseManagedJailIni,
} from "./service";

describe("fail2ban parsers & INI builder", () => {
  it("parses banip --with-time output and calculates remaining seconds", () => {
    const nowMs = Date.parse("2026-12-18T10:30:00");
    const rows = parseBanIpWithTime(
      "sshd",
      [
        "198.51.100.10 \t2026-12-18 10:00:00 + 3600 = 2026-12-18 11:00:00",
        "203.0.113.20 \t2026-12-18 09:00:00 + -1 = -1",
      ].join("\n"),
      nowMs,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      ip: "198.51.100.10",
      jail: "sshd",
      remainingSeconds: 1800,
    });
    expect(rows[1]).toMatchObject({
      ip: "203.0.113.20",
      expiresAt: "永久",
    });
  });

  it("parses fail2ban.log Ban / Unban / Found events in reverse chronological order", () => {
    const events = parseFail2banLogLines(
      [
        "2026-12-18 12:00:01,100 fail2ban.filter [99]: INFO [sshd] Found 198.51.100.5",
        "2026-12-18 12:00:05,200 fail2ban.actions [99]: NOTICE [sshd] Ban 198.51.100.5",
        "2026-12-18 13:00:05,300 fail2ban.actions [99]: NOTICE [sshd] Unban 198.51.100.5",
      ].join("\n"),
    );
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ action: "Unban", ip: "198.51.100.5", jail: "sshd" });
    expect(events[2]).toMatchObject({ action: "Found", ip: "198.51.100.5" });
  });

  it("serializes and round-trips managed jail INI config", () => {
    const ini = buildManagedJailIni({
      ignoreIps: ["127.0.0.1/8", "192.168.10.0/24"],
      jails: [
        {
          name: "sshd",
          enabled: true,
          port: "ssh",
          maxretry: 4,
          findtime: "15m",
          bantime: "2h",
        },
      ],
    });
    expect(ini).toContain("ignoreip = 127.0.0.1/8 192.168.10.0/24");
    expect(ini).toContain("[sshd]");

    const parsed = parseManagedJailIni(ini);
    expect(parsed.ignoreIps).toEqual(["127.0.0.1/8", "192.168.10.0/24"]);
    expect(parsed.jails[0]).toMatchObject({
      name: "sshd",
      enabled: true,
      maxretry: 4,
      findtime: "15m",
      bantime: "2h",
    });
  });
});
