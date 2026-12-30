import { describe, expect, it } from "vite-plus/test";

// vp test 不解析 tsconfig 路径别名，必须相对导入
import {
  LAN_ONLY_CIDRS,
  MAX_ACCESS_RULES,
  buildAccessDirectives,
  normalizeDefaultSite,
  normalizeIpAccessControl,
  validateDefaultSite,
  validateIpAccessControl,
} from "./access-control";
import type { SslCertificateRecord } from "./types";

const cert: SslCertificateRecord = {
  id: "cert-1",
  name: "测试证书",
  domains: ["example.com"],
  source: "manual",
  status: "valid",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("services / access-control LAN_ONLY_CIDRS", () => {
  it("covers IPv4/IPv6 private ranges incl. CGNAT, but not IPv4-mapped space", () => {
    expect(LAN_ONLY_CIDRS).toContain("10.0.0.0/8");
    expect(LAN_ONLY_CIDRS).toContain("172.16.0.0/12");
    expect(LAN_ONLY_CIDRS).toContain("192.168.0.0/16");
    expect(LAN_ONLY_CIDRS).toContain("100.64.0.0/10");
    expect(LAN_ONLY_CIDRS).toContain("127.0.0.0/8");
    expect(LAN_ONLY_CIDRS).toContain("::1/128");
    expect(LAN_ONLY_CIDRS).toContain("fc00::/7");
    expect(LAN_ONLY_CIDRS).toContain("fe80::/10");
    // ::ffff:0:0/96 会放行全部 IPv4 映射公网地址，必须排除
    expect(LAN_ONLY_CIDRS).not.toContain("::ffff:0:0/96");
  });
});

describe("services / access-control normalize & validate", () => {
  it("normalize tolerates invalid input without throwing", () => {
    expect(normalizeIpAccessControl(undefined)).toEqual({ mode: "off", rules: [] });
    expect(normalizeIpAccessControl(null)).toEqual({ mode: "off", rules: [] });
    expect(normalizeIpAccessControl({ mode: "bogus", rules: ["1.2.3.4"] })).toEqual({
      mode: "off",
      rules: [],
    });
    expect(normalizeIpAccessControl({ mode: "allowlist", rules: "nope" })).toEqual({
      mode: "allowlist",
      rules: [],
    });
    expect(
      normalizeIpAccessControl({
        mode: "allowlist",
        rules: [" 10.0.0.1 ", "", "10.0.0.1", 42, "192.168.0.0/16"],
      }),
    ).toEqual({ mode: "allowlist", rules: ["10.0.0.1", "192.168.0.0/16"] });
    expect(normalizeIpAccessControl({ mode: "lan-only", rules: ["1.2.3.4"] })).toEqual({
      mode: "lan-only",
      rules: [],
    });
  });

  it("validate rejects invalid mode, empty lists, bad CIDR and oversized lists", () => {
    expect(() => validateIpAccessControl({ mode: "nope" })).toThrow("访问控制模式无效");
    expect(() => validateIpAccessControl({ mode: "allowlist", rules: [] })).toThrow(
      "白名单至少需要一条",
    );
    expect(() => validateIpAccessControl({ mode: "denylist", rules: [] })).toThrow(
      "黑名单至少需要一条",
    );
    expect(() => validateIpAccessControl({ mode: "allowlist", rules: ["999.1.1.1"] })).toThrow(
      "IP/CIDR 格式无效：999.1.1.1",
    );
    expect(() => validateIpAccessControl({ mode: "allowlist", rules: ["10.0.0.0/33"] })).toThrow(
      "IP/CIDR 格式无效",
    );
    expect(() =>
      validateIpAccessControl({
        mode: "allowlist",
        rules: Array.from({ length: MAX_ACCESS_RULES + 1 }, (_, i) => `10.0.0.${i}`),
      }),
    ).toThrow(`不能超过 ${MAX_ACCESS_RULES} 条`);
  });

  it("validate accepts valid lists and clears rules for off/lan-only", () => {
    // 缺省（旧调用方不传 accessControl）回落 off，不抛错
    expect(validateIpAccessControl(undefined)).toEqual({ mode: "off", rules: [] });
    expect(validateIpAccessControl({})).toEqual({ mode: "off", rules: [] });
    expect(
      validateIpAccessControl({ mode: "allowlist", rules: ["192.168.10.0/24", "2001:db8::1"] }),
    ).toEqual({ mode: "allowlist", rules: ["192.168.10.0/24", "2001:db8::1"] });
    expect(validateIpAccessControl({ mode: "off", rules: ["1.2.3.4"] })).toEqual({
      mode: "off",
      rules: [],
    });
    expect(validateIpAccessControl({ mode: "lan-only", rules: ["1.2.3.4"] })).toEqual({
      mode: "lan-only",
      rules: [],
    });
  });
});

describe("services / access-control directives", () => {
  it("builds allow/deny lines per mode with the given indent", () => {
    expect(buildAccessDirectives({ mode: "off", rules: [] }, "  ")).toEqual([]);

    const lan = buildAccessDirectives({ mode: "lan-only", rules: [] }, "  ");
    expect(lan).toContain("  allow 100.64.0.0/10;");
    expect(lan).toContain("  allow fc00::/7;");
    expect(lan[lan.length - 1]).toBe("  deny all;");

    const allow = buildAccessDirectives({ mode: "allowlist", rules: ["203.0.113.0/24"] }, "    ");
    expect(allow).toEqual(["    allow 203.0.113.0/24;", "    deny all;"]);

    const deny = buildAccessDirectives({ mode: "denylist", rules: ["198.51.100.7"] }, "  ");
    expect(deny).toEqual(["  deny 198.51.100.7;", "  allow all;"]);
  });
});

describe("services / default-site normalize & validate", () => {
  it("normalize falls back to enabled built-in site", () => {
    expect(normalizeDefaultSite(undefined)).toEqual({
      enabled: true,
      mode: "built-in",
      customHtml: undefined,
      redirectUrl: undefined,
      sslCertId: undefined,
    });
    expect(normalizeDefaultSite({ enabled: false, mode: "bogus" })).toMatchObject({
      enabled: false,
      mode: "built-in",
    });
    expect(normalizeDefaultSite({ mode: "html", customHtml: "<p>hi</p>" })).toMatchObject({
      enabled: true,
      mode: "html",
      customHtml: "<p>hi</p>",
    });
  });

  it("validate enforces redirect URL, html size and certificate existence", () => {
    expect(() => validateDefaultSite({ mode: "redirect" }, [])).toThrow("重定向目标地址");
    expect(() => validateDefaultSite({ mode: "redirect", redirectUrl: "not a url" }, [])).toThrow(
      "http/https",
    );
    expect(() =>
      validateDefaultSite({ mode: "redirect", redirectUrl: "ftp://example.com/" }, []),
    ).toThrow("http/https");
    expect(() =>
      validateDefaultSite({ mode: "redirect", redirectUrl: 'https://example.com/";x' }, []),
    ).toThrow("非法字符");
    // 分号在 URL 路径中合法但会截断 nginx 指令，规范化后仍须拒绝
    expect(() =>
      validateDefaultSite({ mode: "redirect", redirectUrl: "https://example.com/a;b" }, []),
    ).toThrow("非法字符");
    expect(() => validateDefaultSite({ mode: "html", customHtml: "  " }, [])).toThrow(
      "自定义 HTML",
    );
    expect(() =>
      validateDefaultSite({ mode: "html", customHtml: "x".repeat(64 * 1024 + 1) }, []),
    ).toThrow("64KB");
    expect(() => validateDefaultSite({ mode: "built-in", sslCertId: "missing" }, [])).toThrow(
      "默认证书不存在",
    );
  });

  it("normalizes redirect URL to percent-encoded href (spaces would break nginx return)", () => {
    const saved = validateDefaultSite(
      { mode: "redirect", redirectUrl: "https://example.com/a b" },
      [],
    );
    expect(saved.redirectUrl).toBe("https://example.com/a%20b");
  });

  it("validate keeps draft fields of other modes when switching", () => {
    const saved = validateDefaultSite(
      {
        mode: "redirect",
        redirectUrl: "https://example.com/",
        customHtml: "<p>draft</p>",
        sslCertId: "cert-1",
      },
      [cert],
    );
    expect(saved).toEqual({
      enabled: true,
      mode: "redirect",
      redirectUrl: "https://example.com/",
      customHtml: "<p>draft</p>",
      sslCertId: "cert-1",
    });
  });
});
