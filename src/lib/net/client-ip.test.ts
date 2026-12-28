import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  classifyHost,
  getTrustRules,
  normalizeIp,
  parseTrustRules,
  resetTrustRulesCache,
  resolveBucketKeys,
} from "./client-ip";

function headersOf(init: Record<string, string>): Headers {
  return new Headers(init);
}

describe("client-ip trust rules and bucket keys", () => {
  const originalRules = process.env.CLIENT_IP_TRUST_RULES;
  const originalDataDir = process.env.DATA_DIR;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-client-ip-test-"));
    process.env.DATA_DIR = tempDir;
    delete process.env.CLIENT_IP_TRUST_RULES;
    resetTrustRulesCache();
  });

  afterEach(() => {
    if (originalRules === undefined) {
      delete process.env.CLIENT_IP_TRUST_RULES;
    } else {
      process.env.CLIENT_IP_TRUST_RULES = originalRules;
    }
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
    resetTrustRulesCache();
  });

  describe("parseTrustRules", () => {
    it("parses rule chains where a bare segment appends a source to the previous rule", () => {
      const rules = parseTrustRules(
        "*.cdn.example.com=>cf-connecting-ip, api.example.com=>x-real-ip, xff-first, junk-token",
      );
      expect(rules.entries).toHaveLength(2);
      expect(rules.entries[0]).toEqual({
        glob: "*.cdn.example.com",
        sources: ["cf-connecting-ip"],
      });
      expect(rules.entries[1]).toEqual({
        glob: "api.example.com",
        sources: ["x-real-ip", "xff-first"],
      });
    });

    it("drops invalid segments and defaults to empty rules", () => {
      expect(parseTrustRules("").entries).toHaveLength(0);
      expect(parseTrustRules(null).entries).toHaveLength(0);
      expect(parseTrustRules(undefined).entries).toHaveLength(0);
      // 无 => 的开头段、未知 source、空 glob 全部静默丢弃
      expect(parseTrustRules("xff-first, =>cf-connecting-ip, x.com=>bogus").entries).toHaveLength(
        0,
      );
    });

    it("memoizes getTrustRules but re-resolves when the env value changes", () => {
      process.env.CLIENT_IP_TRUST_RULES = "a.example.com=>x-real-ip";
      const first = getTrustRules();
      expect(getTrustRules()).toBe(first);
      process.env.CLIENT_IP_TRUST_RULES = "b.example.com=>x-real-ip";
      expect(getTrustRules()).not.toBe(first);
      expect(getTrustRules().entries[0]?.glob).toBe("b.example.com");
    });
  });

  describe("classifyHost", () => {
    const noRules = parseTrustRules("");

    it("classifies private IPv4 literals as lan-direct with exact boundary ranges", () => {
      expect(classifyHost("10.1.2.3:3000", noRules)).toBe("lan-direct");
      expect(classifyHost("172.16.0.1", noRules)).toBe("lan-direct");
      expect(classifyHost("172.31.255.255", noRules)).toBe("lan-direct");
      expect(classifyHost("192.168.1.10", noRules)).toBe("lan-direct");
      expect(classifyHost("127.0.0.1", noRules)).toBe("lan-direct");
      // 负例：172.15 与 172.32 都是公网段，绝不落进 172.16/12
      expect(classifyHost("172.15.0.1", noRules)).toBe("public-direct");
      expect(classifyHost("172.32.0.1", noRules)).toBe("public-direct");
    });

    it("classifies localhost, IPv6 ULA/link-local and bracketed forms as lan-direct", () => {
      expect(classifyHost("localhost:3000", noRules)).toBe("lan-direct");
      expect(classifyHost("nas.localhost", noRules)).toBe("lan-direct");
      expect(classifyHost("fc00::1", noRules)).toBe("lan-direct");
      expect(classifyHost("fd12:3456::78", noRules)).toBe("lan-direct");
      expect(classifyHost("fe80::1%eth0", noRules)).toBe("lan-direct");
      expect(classifyHost("[::1]:3000", noRules)).toBe("lan-direct");
      // febf 是 fe80::/10 的末端，fec0 不是
      expect(classifyHost("febf::1", noRules)).toBe("lan-direct");
      expect(classifyHost("fec0::1", noRules)).toBe("public-direct");
    });

    it("classifies public IP literals and public domains without rules", () => {
      expect(classifyHost("203.0.113.7:3000", noRules)).toBe("public-direct");
      expect(classifyHost("2001:db8::1", noRules)).toBe("public-direct");
      expect(classifyHost("www.example.com", noRules)).toBe("unknown");
      expect(classifyHost(null, noRules)).toBe("unknown");
    });

    it("maps rule sources to cdn vs reverse-proxy, first matching rule wins", () => {
      const rules = parseTrustRules(
        "cdn.example.com=>x-real-ip, *.example.com=>cf-connecting-ip, *.other.net=>eo-connecting-ip",
      );
      // 精确规则在前 → 先命中先赢
      expect(classifyHost("cdn.example.com", rules)).toBe("reverse-proxy");
      expect(classifyHost("eu.example.com", rules)).toBe("cdn");
      // 通配在前会吞掉后面的规则（文档化行为）
      expect(classifyHost("x.other.net", rules)).toBe("cdn");
      expect(classifyHost("unmatched.example.org", rules)).toBe("unknown");
      // 通配符：leading *. 只匹配子域，trailing * 匹配前缀
      const wild = parseTrustRules("*.only-sub.example.com=>x-real-ip, prefix*=>cf-connecting-ip");
      expect(classifyHost("a.only-sub.example.com", wild)).toBe("reverse-proxy");
      expect(classifyHost("only-sub.example.com", wild)).toBe("unknown");
      expect(classifyHost("prefix-1.example.io", wild)).toBe("cdn");
    });

    it("never lets a rule upgrade a private IP literal host away from lan-direct", () => {
      const rules = parseTrustRules("*=>cf-connecting-ip");
      expect(classifyHost("192.168.1.10:3000", rules)).toBe("lan-direct");
    });
  });

  describe("normalizeIp", () => {
    it("validates via net.isIP and strips IPv6 brackets and zones", () => {
      expect(normalizeIp("1.2.3.4")).toBe("1.2.3.4");
      expect(normalizeIp(" 10.0.0.1 ")).toBe("10.0.0.1");
      expect(normalizeIp("[::1]")).toBe("::1");
      expect(normalizeIp("[fe80::1%eth0]")).toBe("fe80::1");
      expect(normalizeIp("FE80::1%wlan0")).toBe("fe80::1");
      expect(normalizeIp("999.1.1.1")).toBeNull();
      expect(normalizeIp("example.com")).toBeNull();
      expect(normalizeIp("")).toBeNull();
    });
  });

  describe("resolveBucketKeys", () => {
    it("derives ipKey from a single-hop injected XFF for lan-direct hosts", () => {
      // 依赖 standalone Next 的 req.headers['x-forwarded-for'] ??= socket.remoteAddress
      const result = resolveBucketKeys(
        headersOf({ host: "192.168.1.10:3000", "x-forwarded-for": "192.168.1.55" }),
      );
      expect(result.hostClass).toBe("lan-direct");
      expect(result.ipKey).toBe("192.168.1.55");
      expect(result.sharedKey).toBe("shared:lan-direct:192.168.1.10");
    });

    it("refuses multi-hop XFF and conflicting forwarding headers on untrusted classes", () => {
      const multiHop = resolveBucketKeys(
        headersOf({ host: "192.168.1.10", "x-forwarded-for": "1.2.3.4, 5.6.7.8" }),
      );
      expect(multiHop.ipKey).toBeNull();

      const withRealIp = resolveBucketKeys(
        headersOf({ host: "192.168.1.10", "x-forwarded-for": "1.2.3.4", "x-real-ip": "9.9.9.9" }),
      );
      expect(withRealIp.ipKey).toBeNull();

      const withCf = resolveBucketKeys(
        headersOf({
          host: "203.0.113.7",
          "x-forwarded-for": "1.2.3.4",
          "cf-connecting-ip": "8.8.8.8",
        }),
      );
      expect(withCf.hostClass).toBe("public-direct");
      expect(withCf.ipKey).toBeNull();

      const garbageXff = resolveBucketKeys(
        headersOf({ host: "203.0.113.7", "x-forwarded-for": "not-an-ip" }),
      );
      expect(garbageXff.ipKey).toBeNull();
    });

    it("ignores a forged cf-connecting-ip on an unmatched host (empty rules trust nothing)", () => {
      const result = resolveBucketKeys(
        headersOf({
          host: "www.example.com",
          "cf-connecting-ip": "1.2.3.4",
          "x-forwarded-for": "5.6.7.8",
        }),
      );
      expect(result.hostClass).toBe("unknown");
      expect(result.ipKey).toBeNull();
      expect(result.sharedKey).toBe("shared:unknown:www.example.com");
    });

    it("honours configured cdn and reverse-proxy chains", () => {
      process.env.CLIENT_IP_TRUST_RULES =
        "*.cdn.example.com=>cf-connecting-ip, app.example.com=>x-real-ip, xff-first";
      resetTrustRulesCache();

      const cdn = resolveBucketKeys(
        headersOf({ host: "eu.cdn.example.com", "cf-connecting-ip": "203.0.113.9" }),
      );
      expect(cdn.hostClass).toBe("cdn");
      expect(cdn.ipKey).toBe("203.0.113.9");
      expect(cdn.sharedKey).toBe("shared:cdn:eu.cdn.example.com");

      const cdnInvalid = resolveBucketKeys(
        headersOf({ host: "eu.cdn.example.com", "cf-connecting-ip": "spoofed" }),
      );
      expect(cdnInvalid.ipKey).toBeNull();

      // x-real-ip 缺失时回落到 xff-first
      const proxy = resolveBucketKeys(
        headersOf({ host: "app.example.com", "x-forwarded-for": "5.6.7.8, 9.9.9.9" }),
      );
      expect(proxy.hostClass).toBe("reverse-proxy");
      expect(proxy.ipKey).toBe("5.6.7.8");
    });

    it("always produces a non-empty sharedKey even with no host at all", () => {
      const result = resolveBucketKeys(headersOf({}));
      expect(result.sharedKey).toBe("shared:unknown:-");
      expect(result.ipKey).toBeNull();
      expect(result.sharedKey.length).toBeGreaterThan(0);
    });
  });
});
