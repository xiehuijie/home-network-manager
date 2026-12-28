import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  __resetPreviewSecretCacheForTests,
  createSubdomainPreviewSession,
  evaluatePreviewTargetHost,
  extractTokenFromHost,
  listPreviewSessions,
  matchesPreviewHost,
  parsePreviewTargetExtraHosts,
  resolveDirectLanPreviewUrl,
  resolvePreviewHmacSecret,
  signPreviewAuthCookie,
  validatePreviewOrigin,
  verifyPreviewAuthCookie,
} from "./proxy-session";

const originalEnv = {
  DATA_DIR: process.env.DATA_DIR,
  AUTH_SECRET: process.env.AUTH_SECRET,
  INITIAL_ADMIN_PASSWORD: process.env.INITIAL_ADMIN_PASSWORD,
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  PREVIEW_TARGET_HOSTS_EXTRA: process.env.PREVIEW_TARGET_HOSTS_EXTRA,
  PREVIEW_ALLOW_PUBLIC_TARGETS: process.env.PREVIEW_ALLOW_PUBLIC_TARGETS,
};
let tempDir: string;

function useStrongSecretEnv() {
  process.env.AUTH_SECRET = "unit-test-auth-secret";
  delete process.env.INITIAL_ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hnc-proxy-session-test-"));
  process.env.DATA_DIR = tempDir;
  useStrongSecretEnv();
  delete process.env.PREVIEW_TARGET_HOSTS_EXTRA;
  delete process.env.PREVIEW_ALLOW_PUBLIC_TARGETS;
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

describe("preview session / token entropy transition", () => {
  it("新签发 token 为 pv- + 24 位 hex（96bit），提取正则过渡期兼容存量 12 位 hex", () => {
    const created = createSubdomainPreviewSession({
      mode: "direct",
      targetHost: "192.168.10.20",
      targetPort: 8080,
      parentDomain: "home-net.example.cn",
    });
    expect(created.session.token).toMatch(/^pv-[a-f0-9]{24}$/);
    expect(extractTokenFromHost(`${created.session.token}.home-net.example.cn:3001`)).toBe(
      created.session.token,
    );

    // 存量 48bit（12 hex）会话在 4h TTL 内仍可解析
    expect(extractTokenFromHost("pv-0123456789ab.home-net.example.cn")).toBe("pv-0123456789ab");

    // 长度或字符集不合法一律拒绝（过渡期 {12,24} 区间内保持宽容，真实绑定由
    // matchesPreviewHost 对完整会话 token 做精确相等比较兜底）
    expect(extractTokenFromHost("pv-0123456789a.home-net.example.cn")).toBeNull();
    expect(extractTokenFromHost("pv-0123456789abg.home-net.example.cn")).toBeNull();
    expect(extractTokenFromHost("pv-0123456789abcdef0123456789ab.home-net.example.cn")).toBeNull();
  });
});

describe("preview session / strict host binding", () => {
  const session = { token: "pv-0123456789abcdef01234567", parentDomain: "home-net.example.cn" };

  it("完整 Host（去端口、忽略大小写）必须精确等于 token.parentDomain", () => {
    expect(
      matchesPreviewHost("pv-0123456789abcdef01234567.home-net.example.cn:3001", session),
    ).toBe(true);
    expect(matchesPreviewHost("PV-0123456789ABCDEF01234567.Home-Net.Example.CN", session)).toBe(
      true,
    );

    // 旧行为只看首段：后缀拼接 / 换父域 / 多套一层子域现在都必须被拒
    expect(
      matchesPreviewHost("pv-0123456789abcdef01234567.home-net.example.cn.evil.test", session),
    ).toBe(false);
    expect(matchesPreviewHost("pv-0123456789abcdef01234567.evil.test", session)).toBe(false);
    expect(matchesPreviewHost("x.pv-0123456789abcdef01234567.home-net.example.cn", session)).toBe(
      false,
    );
    expect(matchesPreviewHost("home-net.example.cn", session)).toBe(false);
    expect(matchesPreviewHost(undefined, session)).toBe(false);
    expect(matchesPreviewHost("pv-0123456789abcdef01234567.local", { token: session.token })).toBe(
      false,
    );
  });
});

describe("preview session / origin validation", () => {
  const session = { token: "pv-0123456789abcdef01234567", parentDomain: "home-net.example.cn" };
  const pvHost = "pv-0123456789abcdef01234567.home-net.example.cn:3001";

  it("无 Origin 放行；hostname 相等放行；父域回退仅限只读导航；其余拒绝", () => {
    expect(validatePreviewOrigin(undefined, pvHost, session)).toBe(true);
    expect(validatePreviewOrigin("", pvHost, session)).toBe(true);
    expect(
      validatePreviewOrigin(
        "https://pv-0123456789abcdef01234567.home-net.example.cn",
        pvHost,
        session,
      ),
    ).toBe(true);
    // 忽略端口：Origin :443 vs Host :3001 仍同源
    expect(
      validatePreviewOrigin(
        "https://pv-0123456789abcdef01234567.home-net.example.cn:9999",
        pvHost,
        session,
      ),
    ).toBe(true);
    // 父域顶点的 Origin：仅当调用方声明这是普通 HTTP 的 GET/HEAD 才放行
    expect(validatePreviewOrigin("https://home-net.example.cn", pvHost, session, true)).toBe(true);
    expect(validatePreviewOrigin("https://home-net.example.cn", pvHost, session, false)).toBe(
      false,
    );
    // 默认（未显式允许回退）必须拒绝，mutating 方法与 upgrade 走的就是这条
    expect(validatePreviewOrigin("https://home-net.example.cn", pvHost, session)).toBe(false);
    expect(validatePreviewOrigin("https://evil.example.com", pvHost, session, true)).toBe(false);
    expect(validatePreviewOrigin("null", pvHost, session, true)).toBe(false);
    expect(validatePreviewOrigin("not-a-url", pvHost, session, true)).toBe(false);
    // 非本会话父域不给例外
    expect(
      validatePreviewOrigin("https://other.example.cn", pvHost, { parentDomain: undefined }, true),
    ).toBe(false);
  });
});

describe("preview session / upstream target allowlist", () => {
  it("loopback / RFC1918 / ULA / link-local 放行，公网与未归类域名拒绝", () => {
    const allow = (host: string) =>
      expect(evaluatePreviewTargetHost({ targetHost: host }).allowed, host).toBe(true);
    const deny = (host: string) =>
      expect(evaluatePreviewTargetHost({ targetHost: host }).allowed, host).toBe(false);

    allow("127.0.0.1");
    allow("127.5.5.5");
    allow("localhost");
    allow("nas.localhost");
    allow("10.1.2.3");
    allow("172.16.5.5");
    allow("172.31.255.255");
    allow("192.168.0.1");
    allow("[::1]");
    allow("::1");
    allow("fd12:3456::7");
    allow("fe80::1");
    allow("febf::1");

    deny("8.8.8.8");
    deny("172.15.0.1"); // 172.16/12 之外的相邻段
    deny("172.32.0.1");
    deny("11.0.0.1");
    deny("192.169.1.1");
    deny("fec0::1"); // 旧 site-local，不在 fc00::/7 也不在 fe80::/10
    deny("2001:db8::1");
    deny("nas.home.lan"); // 普通域名无法即时归类 → fail-closed
    deny("");
  });

  it("extra 主机名白名单、SSH 主机库豁免与公网开关", () => {
    expect(
      evaluatePreviewTargetHost({ targetHost: "printer.local", extraHosts: ["printer.local"] })
        .allowed,
    ).toBe(true);
    expect(
      evaluatePreviewTargetHost({ targetHost: "other.local", extraHosts: ["printer.local"] })
        .allowed,
    ).toBe(false);

    expect(
      evaluatePreviewTargetHost({
        targetHost: "203.0.113.7",
        sshStoreHostnames: ["203.0.113.7"],
      }).allowed,
    ).toBe(true);
    expect(
      evaluatePreviewTargetHost({ targetHost: "203.0.113.9", fromSshHostStore: true }).allowed,
    ).toBe(true);

    expect(evaluatePreviewTargetHost({ targetHost: "8.8.8.8" }).allowed).toBe(false);
    expect(evaluatePreviewTargetHost({ targetHost: "8.8.8.8", allowPublic: true }).allowed).toBe(
      true,
    );
  });

  it("parsePreviewTargetExtraHosts 去空、去重并统一小写", () => {
    expect(parsePreviewTargetExtraHosts("Printer.local, b.local,, A.local :8080")).toEqual([
      "printer.local",
      "b.local",
      "a.local",
    ]);
    expect(parsePreviewTargetExtraHosts(undefined)).toEqual([]);
    expect(parsePreviewTargetExtraHosts("  ")).toEqual([]);
  });

  it("createSubdomainPreviewSession 与 resolveDirectLanPreviewUrl 按 env 强制白名单", () => {
    const before = listPreviewSessions().length;
    expect(() =>
      createSubdomainPreviewSession({
        mode: "direct",
        targetHost: "8.8.8.8",
        targetPort: 443,
        parentDomain: "home-net.example.cn",
      }),
    ).toThrow(/拒绝/);
    expect(listPreviewSessions().length).toBe(before);

    expect(() =>
      resolveDirectLanPreviewUrl({ mode: "direct", targetHost: "203.0.113.5", targetPort: 80 }),
    ).toThrow(/PREVIEW_ALLOW_PUBLIC_TARGETS/);

    process.env.PREVIEW_TARGET_HOSTS_EXTRA = "nas.home.lan";
    expect(() =>
      createSubdomainPreviewSession({
        mode: "direct",
        targetHost: "nas.home.lan",
        targetPort: 8080,
        parentDomain: "home-net.example.cn",
      }),
    ).not.toThrow();

    process.env.PREVIEW_ALLOW_PUBLIC_TARGETS = "true";
    expect(() =>
      resolveDirectLanPreviewUrl({ mode: "direct", targetHost: "203.0.113.5", targetPort: 80 }),
    ).not.toThrow();
  });
});

describe("preview session / HMAC secret precedence", () => {
  it("(a) AUTH_SECRET 优先：改值即令旧 Cookie 失效", () => {
    const token = "pv-0123456789abcdef01234567";
    const now = Date.now();
    const cookie = signPreviewAuthCookie(token, now);
    expect(verifyPreviewAuthCookie(cookie, token, now + 1000)).toBe(true);

    process.env.AUTH_SECRET = "unit-test-auth-secret-rotated";
    __resetPreviewSecretCacheForTests();
    expect(verifyPreviewAuthCookie(cookie, token, now + 1000)).toBe(false);
  });

  it("(b) 无 AUTH_SECRET 时退回 getActiveSigningKey() 派生（管理员凭据可用即可签发）", () => {
    delete process.env.AUTH_SECRET;
    process.env.INITIAL_ADMIN_PASSWORD = "signing-key-derived-secret-2026";
    __resetPreviewSecretCacheForTests();

    expect(resolvePreviewHmacSecret()).not.toBeNull();
    const token = "pv-0123456789abcdef01234567";
    const now = Date.now();
    const cookie = signPreviewAuthCookie(token, now);
    expect(verifyPreviewAuthCookie(cookie, token, now + 1000)).toBe(true);

    // 凭据彻底消失（且无 AUTH_SECRET）→ 校验退回随机密钥，旧 Cookie 一律失效
    delete process.env.INITIAL_ADMIN_PASSWORD;
    __resetPreviewSecretCacheForTests();
    expect(resolvePreviewHmacSecret()).toBeNull();
    expect(verifyPreviewAuthCookie(cookie, token, now + 1000)).toBe(false);
  });

  it("(c) 两者皆无：签发 fail-closed，会话创建被拒且服务不崩", () => {
    delete process.env.AUTH_SECRET;
    delete process.env.INITIAL_ADMIN_PASSWORD;
    delete process.env.ADMIN_PASSWORD;
    __resetPreviewSecretCacheForTests();

    expect(resolvePreviewHmacSecret()).toBeNull();
    expect(() => signPreviewAuthCookie("pv-0123456789abcdef01234567")).toThrow(/AUTH_SECRET/);

    const before = listPreviewSessions().length;
    expect(() =>
      createSubdomainPreviewSession({
        mode: "direct",
        targetHost: "127.0.0.1",
        targetPort: 8080,
        parentDomain: "home-net.example.cn",
      }),
    ).toThrow(/AUTH_SECRET/);
    expect(listPreviewSessions().length).toBe(before);

    // 校验路径不抛异常，只会验不过
    expect(verifyPreviewAuthCookie("pv-x.1.2", "pv-x")).toBe(false);
  });
});
