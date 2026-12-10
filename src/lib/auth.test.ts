import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createSessionToken,
  sanitizeRedirectPath,
  verifyAdminPassword,
  verifySessionToken,
} from "./auth";

describe("auth utilities", () => {
  const originalEnv = process.env.ADMIN_PASSWORD;
  const originalSecret = process.env.AUTH_SECRET;

  beforeEach(() => {
    process.env.ADMIN_PASSWORD = "test-master-password-2026";
    delete process.env.AUTH_SECRET;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.ADMIN_PASSWORD;
    } else {
      process.env.ADMIN_PASSWORD = originalEnv;
    }
    if (originalSecret === undefined) {
      delete process.env.AUTH_SECRET;
    } else {
      process.env.AUTH_SECRET = originalSecret;
    }
  });

  it("verifies admin password in constant time", () => {
    expect(verifyAdminPassword("test-master-password-2026")).toBe(true);
    expect(verifyAdminPassword("wrong-password")).toBe(false);
    expect(verifyAdminPassword("")).toBe(false);
  });

  it("rejects verification when ADMIN_PASSWORD is missing", () => {
    delete process.env.ADMIN_PASSWORD;
    expect(verifyAdminPassword("any")).toBe(false);
  });

  it("creates and verifies stateless signed session tokens", () => {
    const now = 1_700_000_000_000;
    const token = createSessionToken(now);
    const payload = verifySessionToken(token, now + 5_000);

    expect(payload).not.toBeNull();
    expect(payload?.role).toBe("admin");
  });

  it("invalidates existing tokens when ADMIN_PASSWORD changes", () => {
    const token = createSessionToken();
    expect(verifySessionToken(token)).not.toBeNull();

    process.env.ADMIN_PASSWORD = "rotated-password";
    expect(verifySessionToken(token)).toBeNull();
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
