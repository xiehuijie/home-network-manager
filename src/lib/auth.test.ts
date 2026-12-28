import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  AuthError,
  createSessionToken,
  getActiveSigningKey,
  getAuthPasswordStatus,
  getRecoveryHmacKey,
  isAdminPasswordConfigured,
  rotateSessionVersion,
  sanitizeRedirectPath,
  updateAdminPassword,
  verifyAdminPassword,
  verifySessionToken,
  verifyStoredMfaCode,
} from "./auth";
import { generateRecoveryCodes, hashRecoveryCode, matchRecoveryCode } from "./security/totp";

describe("auth utilities", () => {
  const originalEnv = {
    INITIAL_ADMIN_PASSWORD: process.env.INITIAL_ADMIN_PASSWORD,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
    AUTH_SECRET: process.env.AUTH_SECRET,
    DATA_DIR: process.env.DATA_DIR,
    ALLOW_WEAK_INITIAL_PASSWORD: process.env.ALLOW_WEAK_INITIAL_PASSWORD,
    ALLOW_FORCED_CHANGE_SKIP: process.env.ALLOW_FORCED_CHANGE_SKIP,
  };
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-auth-test-"));
    process.env.DATA_DIR = tempDir;
    process.env.INITIAL_ADMIN_PASSWORD = "test-master-password-2026";
    delete process.env.ADMIN_PASSWORD;
    delete process.env.AUTH_SECRET;
    delete process.env.ALLOW_WEAK_INITIAL_PASSWORD;
    delete process.env.ALLOW_FORCED_CHANGE_SKIP;
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  function signLegacyToken(payload: unknown): string {
    const key = getActiveSigningKey();
    if (!key) {
      throw new Error("missing signing key");
    }
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    return `${encoded}.${createHmac("sha256", key).update(encoded).digest("base64url")}`;
  }

  it("verifies the initial password asynchronously and supports legacy ADMIN_PASSWORD", async () => {
    expect(isAdminPasswordConfigured()).toBe(true);
    expect(await verifyAdminPassword("test-master-password-2026")).toBe(true);
    expect(await verifyAdminPassword("wrong-password")).toBe(false);
    expect(await verifyAdminPassword("")).toBe(false);
    expect(await verifyAdminPassword("x".repeat(2000))).toBe(false);

    delete process.env.INITIAL_ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD = "legacy-password-2026";
    expect(await verifyAdminPassword("legacy-password-2026")).toBe(true);
    expect(await verifyAdminPassword("test-master-password-2026")).toBe(false);
  });

  it("reuses the derived env-password verifier instead of a fast hash compare", async () => {
    const first = Date.now();
    await verifyAdminPassword("test-master-password-2026");
    const firstCost = Date.now() - first;

    const second = Date.now();
    await verifyAdminPassword("test-master-password-2026");
    expect(Date.now() - second).toBeLessThanOrEqual(firstCost + 60);
  });

  it("dedupes concurrent first-time env password derivation", async () => {
    const results = await Promise.all([
      verifyAdminPassword("test-master-password-2026"),
      verifyAdminPassword("test-master-password-2026"),
      verifyAdminPassword("nope"),
      verifyAdminPassword("nope"),
    ]);
    expect(results).toEqual([true, true, false, false]);
  });

  it("rejects verification when neither INITIAL_ADMIN_PASSWORD nor custom password exists", async () => {
    delete process.env.INITIAL_ADMIN_PASSWORD;
    delete process.env.ADMIN_PASSWORD;
    expect(isAdminPasswordConfigured()).toBe(false);
    expect(getAuthPasswordStatus().source).toBe("unconfigured");
    expect(await verifyAdminPassword("any")).toBe(false);
  });

  it("reports forced change and weak-password refusal while only the initial password exists", () => {
    expect(getAuthPasswordStatus()).toEqual({
      source: "initial",
      updatedAt: null,
      mustChangePassword: true,
      weakPasswordRejected: false,
    });

    process.env.INITIAL_ADMIN_PASSWORD = "change-me-in-production";
    expect(getAuthPasswordStatus().mustChangePassword).toBe(true);
    expect(getAuthPasswordStatus().weakPasswordRejected).toBe(true);

    process.env.ALLOW_WEAK_INITIAL_PASSWORD = "true";
    expect(getAuthPasswordStatus().weakPasswordRejected).toBe(false);

    process.env.ALLOW_FORCED_CHANGE_SKIP = "true";
    expect(getAuthPasswordStatus().mustChangePassword).toBe(false);
  });

  it("does not treat a persisted custom password as needing forced change", async () => {
    await updateAdminPassword("test-master-password-2026", "new-strong-pass-2026");
    expect(getAuthPasswordStatus()).toMatchObject({
      source: "custom",
      mustChangePassword: false,
      weakPasswordRejected: false,
    });
  });

  it("creates and verifies stateless signed session tokens with scope back-compat", () => {
    const now = 1_700_000_000_000;
    const payload = verifySessionToken(createSessionToken(now), now + 5_000);
    expect(payload?.role).toBe("admin");
    expect(payload?.scope).toBe("full");

    const legacy = signLegacyToken({
      role: "admin",
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 60,
      nonce: "abc",
    });
    expect(verifySessionToken(legacy, now)?.scope).toBeUndefined();
  });

  it("rejects an MFA challenge payload pretending to be a session token", () => {
    const forged = signLegacyToken({
      t: "mfa",
      nonce: "n",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    expect(verifySessionToken(forged)).toBeNull();
  });

  it("issues setup-scope tokens for the forced-change flow", () => {
    const token = createSessionToken(Date.now(), "setup");
    expect(verifySessionToken(token)?.scope).toBe("setup");
  });

  it("invalidates existing tokens when the initial password changes before any custom password is set", () => {
    const token = createSessionToken();
    expect(verifySessionToken(token)).not.toBeNull();

    process.env.INITIAL_ADMIN_PASSWORD = "rotated-password-2026";
    expect(verifySessionToken(token)).toBeNull();
  });

  it("persists a custom password, invalidates the initial one and old sessions, then falls back when auth.json is deleted", async () => {
    const oldToken = createSessionToken();
    expect(verifySessionToken(oldToken)).not.toBeNull();

    await expect(updateAdminPassword("wrong-old", "new-strong-pass-123")).rejects.toBeInstanceOf(
      AuthError,
    );
    await expect(updateAdminPassword("test-master-password-2026", "short")).rejects.toThrow(
      "至少需要 8 位",
    );

    const updated = await updateAdminPassword("test-master-password-2026", "new-strong-pass-2026");
    expect(updated).toMatchObject({ source: "custom", mustChangePassword: false });
    expect(updated.updatedAt).toBeTruthy();

    expect(await verifyAdminPassword("test-master-password-2026")).toBe(false);
    expect(await verifyAdminPassword("new-strong-pass-2026")).toBe(true);

    delete process.env.INITIAL_ADMIN_PASSWORD;
    expect(isAdminPasswordConfigured()).toBe(true);
    expect(await verifyAdminPassword("new-strong-pass-2026")).toBe(true);

    expect(verifySessionToken(oldToken)).toBeNull();
    expect(verifySessionToken(createSessionToken())).not.toBeNull();

    process.env.INITIAL_ADMIN_PASSWORD = "fallback-initial-pass-2026";
    unlinkSync(join(tempDir, "auth.json"));
    expect(getAuthPasswordStatus().source).toBe("initial");
    expect(await verifyAdminPassword("fallback-initial-pass-2026")).toBe(true);
    expect(verifySessionToken(oldToken)).toBeNull();
  });

  it("refuses a new password that is itself a known weak value", async () => {
    await expect(
      updateAdminPassword("test-master-password-2026", "change-me-in-production"),
    ).rejects.toThrow("过于常见");
  });

  it("still verifies a historical scrypt$ record hashed with Node default params", async () => {
    // 固定样本：证明 scryptSync 转异步、参数显式固定之后，存量 auth.json 依然可用
    writeFileSync(
      join(tempDir, "auth.json"),
      JSON.stringify({
        version: 1,
        passwordHash:
          "scrypt$0123456789abcdef0123456789abcdef$e697d241fdfe325596e3feff17c3a8b335f6fc9b1a3484fef60b6177196cffe827669dac0a3da80f4feb4dc539cdb8906afbcd45f1d5e5dbb535dd70d4e9d828",
        sessionVersion: "00000000000000000000000000000000",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "utf8",
    );

    expect(await verifyAdminPassword("golden-oldie-2026")).toBe(true);
    expect(await verifyAdminPassword("golden-oldie-2025")).toBe(false);
  });

  it("keeps recovery-code hashes valid across a sessionVersion rotation", async () => {
    await updateAdminPassword("test-master-password-2026", "new-strong-pass-2026");

    const keyBefore = getRecoveryHmacKey();
    expect(keyBefore).toBeInstanceOf(Buffer);
    const codes = generateRecoveryCodes(3);
    const digests = codes
      .map((code) => hashRecoveryCode(code, keyBefore!))
      .filter((entry): entry is string => entry !== null)
      .map((hmac) => ({ hmac, usedAt: null }));
    expect(digests).toHaveLength(3);

    expect(await rotateSessionVersion()).toBe(true);
    expect(verifySessionToken(createSessionToken())).not.toBeNull();

    // 轮换会话版本不得改变恢复码密钥，否则改密 / 开关 2FA 会静默作废全部恢复码
    const keyAfter = getRecoveryHmacKey();
    expect(keyAfter?.equals(keyBefore!)).toBe(true);
    expect(matchRecoveryCode(codes[0], digests, keyAfter!)).toBe(0);
    expect(matchRecoveryCode("deadbeefdeadbeefdeadbe", digests, keyAfter!)).toBe(-1);
    expect(matchRecoveryCode("12345", digests, keyAfter!)).toBe(-1);
  });

  it("consumes a recovery code exactly once", async () => {
    await updateAdminPassword("test-master-password-2026", "new-strong-pass-2026");

    const key = getRecoveryHmacKey();
    expect(key).toBeInstanceOf(Buffer);
    const code = "aaaaa-bbbbb-ccccc-ddddd";
    const hmac = hashRecoveryCode(code, key!);
    expect(typeof hmac).toBe("string");

    // 装一个已启用 2FA 的记录：动态码故意给错，只走恢复码分支
    const record = JSON.parse(readFileSync(join(tempDir, "auth.json"), "utf8"));
    record.totp = {
      secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      enabledAt: new Date().toISOString(),
    };
    record.recoveryCodes = [
      { hmac, usedAt: null },
      { hmac: hashRecoveryCode("fffff-fffff-fffff-fffff", key!), usedAt: null },
    ];
    writeFileSync(join(tempDir, "auth.json"), JSON.stringify(record), "utf8");

    const first = await verifyStoredMfaCode({ code: "000000", recoveryCode: code });
    expect(first).toMatchObject({ ok: true, via: "recovery", recoveryRemaining: 1 });

    // 回归：曾几何时匹配不区分 usedAt，导致恢复码用一次之后仍可无限重放
    const replay = await verifyStoredMfaCode({ code: "000000", recoveryCode: code });
    expect(replay.ok).toBe(false);
  });

  it("does not let two concurrent requests spend the same recovery code", async () => {
    await updateAdminPassword("test-master-password-2026", "new-strong-pass-2026");
    const key = getRecoveryHmacKey();
    const code = "11111-22222-33333-44444";
    const record = JSON.parse(readFileSync(join(tempDir, "auth.json"), "utf8"));
    record.totp = {
      secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      enabledAt: new Date().toISOString(),
    };
    record.recoveryCodes = [{ hmac: hashRecoveryCode(code, key!), usedAt: null }];
    writeFileSync(join(tempDir, "auth.json"), JSON.stringify(record), "utf8");

    const results = await Promise.all([
      verifyStoredMfaCode({ code: "000000", recoveryCode: code }),
      verifyStoredMfaCode({ code: "000000", recoveryCode: code }),
      verifyStoredMfaCode({ code: "000000", recoveryCode: code }),
    ]);

    // 校验必须在锁内完成，否则三个并发请求会同时通过「未消耗」判定造成双花
    expect(results.filter((entry) => entry.ok)).toHaveLength(1);
    const after = JSON.parse(readFileSync(join(tempDir, "auth.json"), "utf8"));
    expect(
      after.recoveryCodes.filter((entry: { usedAt: string | null }) => entry.usedAt).length,
    ).toBe(1);
  });

  it("rejects expired or tampered tokens", () => {
    const now = 1_700_000_000_000;
    const token = createSessionToken(now);

    expect(verifySessionToken(token, now + 8 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(verifySessionToken(`${token}tamper`, now)).toBeNull();
    expect(verifySessionToken(null)).toBeNull();
  });

  it("sanitizes redirect paths to prevent open redirects", () => {
    expect(sanitizeRedirectPath(null)).toBe("/dashboard");
    expect(sanitizeRedirectPath("https://evil.example.com")).toBe("/dashboard");
    expect(sanitizeRedirectPath("//evil.example.com")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/login")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/dashboard/nodes?tab=ssh")).toBe("/dashboard/nodes?tab=ssh");
  });
});
