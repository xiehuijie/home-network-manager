import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createSessionToken,
  getAuthPasswordStatus,
  isAdminPasswordConfigured,
  sanitizeRedirectPath,
  setupAdminPassword,
  updateAdminPassword,
  verifyAdminPassword,
  verifySessionToken,
} from "./auth";

describe("auth utilities", () => {
  const originalSecret = process.env.AUTH_SECRET;
  const originalDataDir = process.env.DATA_DIR;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-auth-test-"));
    process.env.DATA_DIR = tempDir;
    delete process.env.AUTH_SECRET;
  });

  afterEach(() => {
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

  it("starts unconfigured, rejects verification & token creation until setupAdminPassword succeeds", () => {
    expect(isAdminPasswordConfigured()).toBe(false);
    expect(getAuthPasswordStatus()).toEqual({ configured: false, updatedAt: null });
    expect(verifyAdminPassword("any-password")).toBe(false);
    expect(() => createSessionToken()).toThrow("not been configured");

    // 校验过短密码与纯空白密码被拒绝
    expect(() => setupAdminPassword("   ")).toThrow("不能为空");
    expect(() => setupAdminPassword("short")).toThrow("至少需要 8 位");

    const status = setupAdminPassword("test-master-password-2026");
    expect(status.configured).toBe(true);
    expect(status.updatedAt).toBeTruthy();

    expect(isAdminPasswordConfigured()).toBe(true);
    expect(verifyAdminPassword("test-master-password-2026")).toBe(true);
    expect(verifyAdminPassword("wrong-password")).toBe(false);
    expect(verifyAdminPassword("")).toBe(false);

    // 已配置后禁止再次通过 setupAdminPassword 覆盖
    expect(() => setupAdminPassword("another-password-2026")).toThrow("已完成配置");
  });

  it("creates and verifies stateless signed session tokens", () => {
    setupAdminPassword("test-master-password-2026");
    const now = 1_700_000_000_000;
    const token = createSessionToken(now);
    const payload = verifySessionToken(token, now + 5_000);

    expect(payload).not.toBeNull();
    expect(payload?.role).toBe("admin");
  });

  it("updates password, invalidates old sessions, and resets to unconfigured when auth.json is deleted", () => {
    setupAdminPassword("initial-setup-password-2026");
    const oldToken = createSessionToken();
    expect(verifySessionToken(oldToken)).not.toBeNull();

    // 校验错误当前密码、过短新密码与相同新密码会被拒绝
    expect(() => updateAdminPassword("wrong-old", "new-strong-pass-123")).toThrow("当前密码不正确");
    expect(() => updateAdminPassword("initial-setup-password-2026", "short")).toThrow(
      "至少需要 8 位",
    );
    expect(() =>
      updateAdminPassword("initial-setup-password-2026", "initial-setup-password-2026"),
    ).toThrow("不能与当前密码相同");

    const updated = updateAdminPassword("initial-setup-password-2026", "new-strong-pass-2026");
    expect(updated.configured).toBe(true);
    expect(updated.updatedAt).toBeTruthy();
    expect(getAuthPasswordStatus().configured).toBe(true);

    // 旧密码立即失效，新密码生效
    expect(verifyAdminPassword("initial-setup-password-2026")).toBe(false);
    expect(verifyAdminPassword("new-strong-pass-2026")).toBe(true);

    // 旧会话立即失效，新签发会话正常通过
    expect(verifySessionToken(oldToken)).toBeNull();
    const newToken = createSessionToken();
    expect(verifySessionToken(newToken)).not.toBeNull();

    // 删除 auth.json 后立即回到未配置状态，旧会话同步失效
    unlinkSync(join(tempDir, "auth.json"));
    expect(isAdminPasswordConfigured()).toBe(false);
    expect(getAuthPasswordStatus()).toEqual({ configured: false, updatedAt: null });
    expect(verifySessionToken(newToken)).toBeNull();
  });

  it("rejects expired or tampered tokens", () => {
    setupAdminPassword("test-master-password-2026");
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
