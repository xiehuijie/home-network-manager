import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createSessionToken,
  getAuthPasswordStatus,
  isAdminPasswordConfigured,
  sanitizeRedirectPath,
  updateAdminPassword,
  verifyAdminPassword,
  verifySessionToken,
} from "./auth";

describe("auth utilities", () => {
  const originalInitial = process.env.INITIAL_ADMIN_PASSWORD;
  const originalLegacy = process.env.ADMIN_PASSWORD;
  const originalSecret = process.env.AUTH_SECRET;
  const originalDataDir = process.env.DATA_DIR;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-auth-test-"));
    process.env.DATA_DIR = tempDir;
    process.env.INITIAL_ADMIN_PASSWORD = "test-master-password-2026";
    delete process.env.ADMIN_PASSWORD;
    delete process.env.AUTH_SECRET;
  });

  afterEach(() => {
    if (originalInitial === undefined) {
      delete process.env.INITIAL_ADMIN_PASSWORD;
    } else {
      process.env.INITIAL_ADMIN_PASSWORD = originalInitial;
    }
    if (originalLegacy === undefined) {
      delete process.env.ADMIN_PASSWORD;
    } else {
      process.env.ADMIN_PASSWORD = originalLegacy;
    }
    if (originalSecret === undefined) {
      delete process.env.AUTH_SECRET;
    } else {
      process.env.AUTH_SECRET = originalSecret;
    }
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("verifies initial admin password in constant time and supports legacy ADMIN_PASSWORD", () => {
    expect(isAdminPasswordConfigured()).toBe(true);
    expect(getAuthPasswordStatus()).toEqual({ source: "initial", updatedAt: null });
    expect(verifyAdminPassword("test-master-password-2026")).toBe(true);
    expect(verifyAdminPassword("wrong-password")).toBe(false);
    expect(verifyAdminPassword("")).toBe(false);

    delete process.env.INITIAL_ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD = "legacy-password-2026";
    expect(verifyAdminPassword("legacy-password-2026")).toBe(true);
    expect(verifyAdminPassword("test-master-password-2026")).toBe(false);
  });

  it("rejects verification when neither INITIAL_ADMIN_PASSWORD nor custom password exists", () => {
    delete process.env.INITIAL_ADMIN_PASSWORD;
    delete process.env.ADMIN_PASSWORD;
    expect(isAdminPasswordConfigured()).toBe(false);
    expect(getAuthPasswordStatus()).toEqual({ source: "unconfigured", updatedAt: null });
    expect(verifyAdminPassword("any")).toBe(false);
  });

  it("creates and verifies stateless signed session tokens", () => {
    const now = 1_700_000_000_000;
    const token = createSessionToken(now);
    const payload = verifySessionToken(token, now + 5_000);

    expect(payload).not.toBeNull();
    expect(payload?.role).toBe("admin");
  });

  it("invalidates existing tokens when initial password changes before custom password is set", () => {
    const token = createSessionToken();
    expect(verifySessionToken(token)).not.toBeNull();

    process.env.INITIAL_ADMIN_PASSWORD = "rotated-password";
    expect(verifySessionToken(token)).toBeNull();
  });

  it("persists custom password in data/auth.json, invalidates initial password and old sessions, and falls back when auth.json is deleted", async () => {
    const oldToken = createSessionToken();
    expect(verifySessionToken(oldToken)).not.toBeNull();

    // 校验错误当前密码与过短新密码会被拒绝
    expect(() => updateAdminPassword("wrong-old", "new-strong-pass-123")).toThrow("当前密码不正确");
    expect(() => updateAdminPassword("test-master-password-2026", "short")).toThrow(
      "至少需要 8 位",
    );

    const updated = await updateAdminPassword("test-master-password-2026", "new-strong-pass-2026");
    expect(updated.source).toBe("custom");
    expect(updated.updatedAt).toBeTruthy();
    expect(getAuthPasswordStatus().source).toBe("custom");

    // 初始密码立即失效，新密码生效
    expect(verifyAdminPassword("test-master-password-2026")).toBe(false);
    expect(verifyAdminPassword("new-strong-pass-2026")).toBe(true);

    // 即使删除环境变量，已持久化的自定义密码依然可登录
    delete process.env.INITIAL_ADMIN_PASSWORD;
    expect(isAdminPasswordConfigured()).toBe(true);
    expect(verifyAdminPassword("new-strong-pass-2026")).toBe(true);

    // 旧会话立即失效，新签发会话正常通过
    expect(verifySessionToken(oldToken)).toBeNull();
    const newToken = createSessionToken();
    expect(verifySessionToken(newToken)).not.toBeNull();

    // 删除 auth.json 后自动回退为环境变量初始密码
    process.env.INITIAL_ADMIN_PASSWORD = "fallback-initial-pass";
    unlinkSync(join(tempDir, "auth.json"));
    expect(getAuthPasswordStatus()).toEqual({ source: "initial", updatedAt: null });
    expect(verifyAdminPassword("fallback-initial-pass")).toBe(true);
    expect(verifySessionToken(newToken)).toBeNull();
  });

  it("rejects expired or tampered tokens", () => {
    const now = 1_700_000_000_000;
    const token = createSessionToken(now);

    expect(verifySessionToken(token, now + 8 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(verifySessionToken(`${token}tamper`, now)).toBeNull();
  });

  it("sanitizes redirect paths to prevent open redirects", () => {
    expect(sanitizeRedirectPath(null)).toBe("/dashboard");
    expect(sanitizeRedirectPath("https://evil.example.com")).toBe("/dashboard");
    expect(sanitizeRedirectPath("//evil.example.com")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/login")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/dashboard/nodes?tab=ssh")).toBe("/dashboard/nodes?tab=ssh");
  });
});
