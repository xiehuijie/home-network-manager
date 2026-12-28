import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  __resetPreviewSecretCacheForTests,
  consumePreviewTicket,
  createSubdomainPreviewSession,
  deletePreviewSession,
  detectPreviewAccessContext,
  extractTokenFromHost,
  getPreviewSession,
  PREVIEW_TICKET_QUERY_KEY,
  resolveDirectLanPreviewUrl,
  signPreviewAuthCookie,
  verifyPreviewAuthCookie,
} from "./proxy-session";
import {
  normalizeUpstreamLocation,
  normalizeUpstreamSetCookie,
  resolveUpstreamProtectionMode,
  stripCookieDomainAttribute,
} from "./wildcard-proxy-server";

const originalEnv = {
  DATA_DIR: process.env.DATA_DIR,
  AUTH_SECRET: process.env.AUTH_SECRET,
  INITIAL_ADMIN_PASSWORD: process.env.INITIAL_ADMIN_PASSWORD,
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
};
let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hnc-preview-test-"));
  process.env.DATA_DIR = tempDir;
  process.env.AUTH_SECRET = "unit-test-preview-secret";
  delete process.env.INITIAL_ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  __resetPreviewSecretCacheForTests();
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(tempDir, { recursive: true, force: true });
  __resetPreviewSecretCacheForTests();
});

describe("preview / access mode auto-detection", () => {
  it("HTTPS + 域名访问自动识别为泛域名子域隧道模式", () => {
    const req = new Request("http://127.0.0.1:3000/api/preview/sessions", {
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "home-net.geek213.cn",
      },
    });
    const ctx = detectPreviewAccessContext(req);
    expect(ctx).toEqual({
      deliveryMode: "subdomain",
      proto: "https",
      domain: "home-net.geek213.cn",
    });
  });

  it("内网 IP + 端口或 localhost 访问自动识别为内网直连模式", () => {
    const lanReq = new Request("http://192.168.10.118:3000/api/preview/sessions", {
      headers: { host: "192.168.10.118:3000" },
    });
    expect(detectPreviewAccessContext(lanReq).deliveryMode).toBe("direct-lan");

    const httpsIpReq = new Request("https://192.168.10.118:3000/api/preview/sessions", {
      headers: { "x-forwarded-proto": "https", host: "192.168.10.118:3000" },
    });
    expect(detectPreviewAccessContext(httpsIpReq).deliveryMode).toBe("direct-lan");

    const localReq = new Request("https://localhost:3000/api/preview/sessions", {
      headers: { "x-forwarded-proto": "https", host: "localhost:3000" },
    });
    expect(detectPreviewAccessContext(localReq).deliveryMode).toBe("direct-lan");
  });
});

describe("preview / subdomain session, ticket & cookie auth", () => {
  it("签发 DNS 合法子域 token、一次性票据与 HMAC Cookie 并防重放", () => {
    const created = createSubdomainPreviewSession({
      title: "DDNS-Go · 长兴",
      mode: "ssh",
      hostId: "host-cx",
      targetHost: "127.0.0.1",
      targetPort: 9876,
      scheme: "http",
      initialPath: "/",
      parentDomain: "home-net.geek213.cn",
    });

    expect(created.session.token).toMatch(/^pv-[a-f0-9]{24}$/);
    expect(created.subdomainHost).toBe(`${created.session.token}.home-net.geek213.cn`);
    expect(created.previewUrl).toContain(
      `https://${created.subdomainHost}/?${PREVIEW_TICKET_QUERY_KEY}=`,
    );
    expect(getPreviewSession(created.session.token)?.targetPort).toBe(9876);

    // 同一目标复用已有会话并签发新票据
    const reused = createSubdomainPreviewSession({
      mode: "ssh",
      hostId: "host-cx",
      targetHost: "127.0.0.1",
      targetPort: 9876,
      scheme: "http",
      parentDomain: "home-net.geek213.cn",
    });
    expect(reused.session.token).toBe(created.session.token);

    // 一次性票据仅能消费一次，且仅对所属 token 生效
    expect(consumePreviewTicket(created.ticket, "pv-000000000000")).toBe(false);
    expect(consumePreviewTicket(reused.ticket, reused.session.token)).toBe(true);
    expect(consumePreviewTicket(reused.ticket, reused.session.token)).toBe(false);

    // 子域 Cookie HMAC 签名与防跨子域盗用校验
    const now = Date.now();
    const cookieVal = signPreviewAuthCookie(created.session.token, now);
    expect(verifyPreviewAuthCookie(cookieVal, created.session.token, now + 1000)).toBe(true);
    expect(verifyPreviewAuthCookie(cookieVal, "pv-ffffffffffff", now + 1000)).toBe(false);
    expect(
      verifyPreviewAuthCookie(cookieVal, created.session.token, now + 9 * 60 * 60 * 1000),
    ).toBe(false);

    // Host 提取 token
    expect(extractTokenFromHost(`${created.subdomainHost}:3001`)).toBe(created.session.token);
    expect(extractTokenFromHost("home-net.geek213.cn")).toBeNull();

    deletePreviewSession(created.session.token);
    expect(getPreviewSession(created.session.token)).toBeNull();
  });

  it("内网直连模式能正确拼装直连 URL", () => {
    const res = resolveDirectLanPreviewUrl({
      mode: "direct",
      targetHost: "192.168.100.10",
      targetPort: 9876,
      scheme: "http",
      initialPath: "/ui/",
    });
    expect(res.previewUrl).toBe("http://192.168.100.10:9876/ui/");
  });
});

describe("preview / wildcard proxy header normalizers", () => {
  it("规范化上游 Set-Cookie 与 127.0.0.1 Location 重定向", () => {
    const cookie = normalizeUpstreamSetCookie(
      "token=abc; Path=/; Domain=127.0.0.1; HttpOnly; SameSite=Lax",
    );
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookie).toContain("SameSite=None");
    expect(cookie).toContain("Secure");

    const loc = normalizeUpstreamLocation("http://127.0.0.1:9876/login?next=/", {
      token: "pv-1234567890ab",
      title: "DDNS-Go",
      mode: "ssh",
      hostId: "h1",
      targetHost: "127.0.0.1",
      targetPort: 9876,
      scheme: "http",
      initialPath: "/",
      createdAt: 0,
      lastAccessAt: 0,
    });
    expect(loc).toBe("/login?next=/");
  });

  it("Sec-Fetch-Dest 分流：iframe 重写、顶层透传、PREVIEW_STRICT_COOKIES 逃生舱", () => {
    expect(resolveUpstreamProtectionMode("iframe", undefined)).toBe("rewrite");
    expect(resolveUpstreamProtectionMode("IFRAME", "")).toBe("rewrite");
    expect(resolveUpstreamProtectionMode("document", undefined)).toBe("passthrough");
    expect(resolveUpstreamProtectionMode(undefined, undefined)).toBe("passthrough");
    expect(resolveUpstreamProtectionMode("iframe", "true")).toBe("passthrough");
    expect(resolveUpstreamProtectionMode("iframe", "1")).toBe("passthrough");
    expect(resolveUpstreamProtectionMode("iframe", "false")).toBe("rewrite");

    // 顶层访问：保留上游 SameSite/Secure，仅无条件剥离 Domain=
    const passthrough = stripCookieDomainAttribute(
      "sid=abc; Path=/; Domain=127.0.0.1; HttpOnly; SameSite=Lax",
    );
    expect(passthrough).not.toMatch(/Domain=/i);
    expect(passthrough).toContain("SameSite=Lax");
    expect(passthrough).not.toContain("Secure");
  });
});
