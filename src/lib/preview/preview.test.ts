import { describe, expect, it } from "vite-plus/test";

import {
  rewriteCssForPreview,
  rewriteHtmlForPreview,
  rewriteLocationHeader,
  rewriteSetCookieHeader,
} from "./proxy-handler";
import {
  createOrReusePreviewSession,
  deletePreviewSession,
  getPreviewSession,
} from "./proxy-session";

describe("preview / proxy-session", () => {
  it("creates, reuses, retrieves and deletes preview proxy sessions", () => {
    const first = createOrReusePreviewSession({
      title: "DDNS-Go · 长兴",
      mode: "ssh",
      hostId: "host-cx",
      targetHost: "127.0.0.1",
      targetPort: 9876,
    });
    expect(first.session.token).toMatch(/^pv_[a-f0-9]+$/);
    expect(first.previewUrl).toBe(`/api/preview/${first.session.token}/`);

    // 相同目标应复用会话 token（保留 Cookie 登录态）
    const second = createOrReusePreviewSession({
      title: "DDNS-Go · 长兴",
      mode: "ssh",
      hostId: "host-cx",
      targetHost: "127.0.0.1",
      targetPort: 9876,
    });
    expect(second.session.token).toBe(first.session.token);

    expect(getPreviewSession(first.session.token)?.targetPort).toBe(9876);
    deletePreviewSession(first.session.token);
    expect(getPreviewSession(first.session.token)).toBeNull();
  });

  it("rejects invalid ports or missing hostId in ssh mode", () => {
    expect(() =>
      createOrReusePreviewSession({
        title: "Invalid",
        mode: "ssh",
        targetPort: 9876,
      }),
    ).toThrow("缺少目标主机 ID");

    expect(() =>
      createOrReusePreviewSession({
        title: "Invalid Port",
        mode: "direct",
        targetHost: "192.168.10.20",
        targetPort: 70000,
      }),
    ).toThrow("目标服务端口无效");
  });
});

describe("preview / proxy-handler rewriters", () => {
  const prefix = "/api/preview/pv_abc123";

  it("rewrites Location headers for relative and upstream absolute URLs", () => {
    expect(rewriteLocationHeader("/login", prefix, "http://127.0.0.1:9876")).toBe(
      `${prefix}/login`,
    );
    expect(
      rewriteLocationHeader(
        "http://127.0.0.1:9876/dashboard?tab=1",
        prefix,
        "http://127.0.0.1:9876",
      ),
    ).toBe(`${prefix}/dashboard?tab=1`);
    expect(rewriteLocationHeader(`${prefix}/login`, prefix, "http://127.0.0.1:9876")).toBe(
      `${prefix}/login`,
    );
    expect(
      rewriteLocationHeader("https://github.com/jeessy2/ddns-go", prefix, "http://127.0.0.1:9876"),
    ).toBe("https://github.com/jeessy2/ddns-go");
  });

  it("rewrites Set-Cookie Path and strips Domain/Secure", () => {
    const cookie = "token=xyz; Path=/; Domain=127.0.0.1; HttpOnly; Secure; SameSite=None";
    const out = rewriteSetCookieHeader(cookie, prefix);
    expect(out).toContain(`Path=${prefix}/`);
    expect(out).not.toMatch(/Domain=/i);
    expect(out).not.toMatch(/;\s*Secure\b/i);
    expect(out).toContain("SameSite=Lax");
  });

  it("rewrites HTML root-relative links and injects base + fetch/XHR shim", () => {
    const html = `<!doctype html><html><head><link rel="stylesheet" href="/static/app.css"></head><body><form action="/login"><img src="/static/logo.png"><script src="//cdn.example.com/a.js"></script></form></body></html>`;
    const out = rewriteHtmlForPreview(html, prefix);
    expect(out).toContain(`<base href="${prefix}/">`);
    expect(out).toContain('data-hnc-preview-shim="1"');
    expect(out).toContain(`href="${prefix}/static/app.css"`);
    expect(out).toContain(`action="${prefix}/login"`);
    expect(out).toContain(`src="${prefix}/static/logo.png"`);
    // 协议相对路径 //cdn... 保持不变
    expect(out).toContain('src="//cdn.example.com/a.js"');
  });

  it("rewrites CSS root-relative url() references", () => {
    const css = `body { background: url(/static/bg.png); } @font-face { src: url('/fonts/a.woff2'); } .ext { background: url(//cdn.example.com/x.png); }`;
    const out = rewriteCssForPreview(css, prefix);
    expect(out).toContain(`url(${prefix}/static/bg.png)`);
    expect(out).toContain(`url('${prefix}/fonts/a.woff2')`);
    expect(out).toContain("url(//cdn.example.com/x.png)");
  });
});
