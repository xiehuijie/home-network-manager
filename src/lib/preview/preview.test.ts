import { describe, expect, it } from "vite-plus/test";

import {
  consumePreviewTicket,
  createSubdomainPreviewSession,
  deletePreviewSession,
  detectPreviewAccessContext,
  extractTokenFromHost,
  getPreviewSession,
  PREVIEW_AUTH_COOKIE_TTL_MS,
  PREVIEW_TICKET_QUERY_KEY,
  resolveDirectLanPreviewUrl,
  shouldRefreshPreviewAuthCookie,
  signPreviewAuthCookie,
  verifyPreviewAuthCookie,
} from "./proxy-session";
import {
  isCrossOriginPreviewMutation,
  normalizeUpstreamLocation,
  normalizeUpstreamSetCookie,
} from "./wildcard-proxy-server";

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

    expect(created.session.token).toMatch(/^pv-[a-f0-9]{12}$/);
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

    // 子域 Cookie HMAC 签名、防跨子域盗用与滑动续期校验
    const now = Date.now();
    const cookieVal = signPreviewAuthCookie(created.session.token, now);
    expect(verifyPreviewAuthCookie(cookieVal, created.session.token, now + 1000)).toBe(true);
    expect(verifyPreviewAuthCookie(cookieVal, "pv-ffffffffffff", now + 1000)).toBe(false);
    expect(shouldRefreshPreviewAuthCookie(cookieVal, now + 1000)).toBe(false);
    expect(
      shouldRefreshPreviewAuthCookie(cookieVal, now + Math.floor(PREVIEW_AUTH_COOKIE_TTL_MS * 0.6)),
    ).toBe(true);
    expect(
      verifyPreviewAuthCookie(
        cookieVal,
        created.session.token,
        now + PREVIEW_AUTH_COOKIE_TTL_MS + 1000,
      ),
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
});

describe("preview / 跨源写操作守卫", () => {
  it("同源预览应用的写操作放行", () => {
    expect(
      isCrossOriginPreviewMutation("POST", "pv-a1b2c3.geek213.cn", "https://pv-a1b2c3.geek213.cn"),
    ).toBe(false);
  });

  it("其他站点发起的写操作判定为跨源", () => {
    expect(
      isCrossOriginPreviewMutation("POST", "pv-a1b2c3.geek213.cn", "https://evil.example.com"),
    ).toBe(true);
    expect(
      isCrossOriginPreviewMutation(
        "DELETE",
        "pv-a1b2c3.geek213.cn:3001",
        "https://evil.example.com",
      ),
    ).toBe(true);
  });

  it("只比主机名不比端口，避免同子域不同端口误判", () => {
    expect(
      isCrossOriginPreviewMutation(
        "PUT",
        "pv-a1b2c3.geek213.cn:3001",
        "https://pv-a1b2c3.geek213.cn",
      ),
    ).toBe(false);
  });

  it("安全方法与无 Origin 的顶层导航不强判", () => {
    expect(
      isCrossOriginPreviewMutation("GET", "pv-a1b2c3.geek213.cn", "https://evil.example.com"),
    ).toBe(false);
    expect(isCrossOriginPreviewMutation("POST", "pv-a1b2c3.geek213.cn", undefined)).toBe(false);
    expect(isCrossOriginPreviewMutation("POST", "pv-a1b2c3.geek213.cn", "")).toBe(false);
  });

  it("IPv6 字面量子域同样可比对", () => {
    expect(isCrossOriginPreviewMutation("POST", "[::1]:3001", "http://[::1]:3001")).toBe(false);
    expect(isCrossOriginPreviewMutation("POST", "[::1]:3001", "http://[::2]:3001")).toBe(true);
  });
});
