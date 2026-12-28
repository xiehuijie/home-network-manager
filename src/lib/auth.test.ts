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
  getMfaStatus,
  getRecoveryHmacKey,
  isAdminPasswordConfigured,
  rotateSessionVersion,
  sanitizeRedirectPath,
  setupAdminPassword,
  updateAdminPassword,
  verifyAdminPassword,
  verifySessionToken,
  verifyStoredMfaCode,
} from "./auth";
import { generateRecoveryCodes, hashRecoveryCode, matchRecoveryCode } from "./security/totp";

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

  function authFilePath() {
    return join(tempDir, "auth.json");
  }

  function signLegacyToken(payload: unknown): string {
    const key = getActiveSigningKey();
    if (!key) {
      throw new Error("missing signing key");
    }
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    return `${encoded}.${createHmac("sha256", key).update(encoded).digest("base64url")}`;
  }

  /** 直接写入一条已启用 2FA 的记录，避免为了测试去伪造合法动态码 */
  function seedMfaRecord(recoveryCodes: string[]) {
    const recoveryKey = "9f".repeat(32);
    const key = Buffer.from(recoveryKey, "hex");
    const record = JSON.parse(readFileSync(authFilePath(), "utf8"));
    record.totp = {
      secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      enabledAt: new Date().toISOString(),
      recoveryKey,
    };
    record.recoveryCodes = recoveryCodes.map((code) => ({
      hmac: hashRecoveryCode(code, key),
      usedAt: null,
    }));
    writeFileSync(authFilePath(), JSON.stringify(record), "utf8");
    return key;
  }

  it("starts unconfigured, rejects verification & token creation until setupAdminPassword succeeds", async () => {
    expect(isAdminPasswordConfigured()).toBe(false);
    expect(getAuthPasswordStatus()).toEqual({ configured: false, updatedAt: null });
    expect(await verifyAdminPassword("any-password")).toBe(false);
    expect(() => createSessionToken()).toThrow(AuthError);

    await expect(setupAdminPassword("   ")).rejects.toThrow("不能为空");
    await expect(setupAdminPassword("short")).rejects.toThrow("至少需要 8 位");

    const status = await setupAdminPassword("test-master-password-2026");
    expect(status.configured).toBe(true);
    expect(status.updatedAt).toBeTruthy();

    expect(isAdminPasswordConfigured()).toBe(true);
    expect(await verifyAdminPassword("test-master-password-2026")).toBe(true);
    expect(await verifyAdminPassword("wrong-password")).toBe(false);
    expect(await verifyAdminPassword("")).toBe(false);
    // 超长口令在进 scrypt 之前就被拒，避免把哈希成本变成 DoS 放大器
    expect(await verifyAdminPassword("x".repeat(2000))).toBe(false);

    await expect(setupAdminPassword("another-password-2026")).rejects.toThrow("已完成配置");
  });

  it("refuses known-weak passwords at both setup and change", async () => {
    await expect(setupAdminPassword("change-me-in-production")).rejects.toThrow("过于常见");

    await setupAdminPassword("test-master-password-2026");
    await expect(updateAdminPassword("test-master-password-2026", "admin123")).rejects.toThrow(
      "过于常见",
    );
    expect(isAdminPasswordConfigured()).toBe(true);
  });

  it("persists the setup hash in the legacy scrypt$ format and verifies stored vectors", async () => {
    await setupAdminPassword("test-master-password-2026");
    const record = JSON.parse(readFileSync(authFilePath(), "utf8"));
    expect(record.passwordHash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(record.version).toBe(1);

    // 固定样本：证明 scryptSync 转异步、参数显式固定之后，存量 auth.json 依然可用
    writeFileSync(
      authFilePath(),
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

  it("updates password, invalidates old sessions, and resets to unconfigured when auth.json is deleted", async () => {
    await setupAdminPassword("initial-setup-password-2026");
    const oldToken = createSessionToken();
    expect(verifySessionToken(oldToken)).not.toBeNull();

    await expect(updateAdminPassword("wrong-old", "new-strong-pass-123")).rejects.toBeInstanceOf(
      AuthError,
    );
    await expect(updateAdminPassword("initial-setup-password-2026", "short")).rejects.toThrow(
      "至少需要 8 位",
    );
    await expect(
      updateAdminPassword("initial-setup-password-2026", "initial-setup-password-2026"),
    ).rejects.toThrow("不能与当前密码相同");

    const updated = await updateAdminPassword(
      "initial-setup-password-2026",
      "new-strong-pass-2026",
    );
    expect(updated.configured).toBe(true);
    expect(updated.updatedAt).toBeTruthy();
    expect(getAuthPasswordStatus().configured).toBe(true);

    expect(await verifyAdminPassword("initial-setup-password-2026")).toBe(false);
    expect(await verifyAdminPassword("new-strong-pass-2026")).toBe(true);

    expect(verifySessionToken(oldToken)).toBeNull();
    expect(verifySessionToken(createSessionToken())).not.toBeNull();

    unlinkSync(authFilePath());
    expect(isAdminPasswordConfigured()).toBe(false);
    expect(getAuthPasswordStatus()).toEqual({ configured: false, updatedAt: null });
    expect(verifySessionToken(oldToken)).toBeNull();
    expect(() => createSessionToken()).toThrow("管理员密码尚未配置");
  });

  it("keeps registered 2FA and recovery codes across a password change", async () => {
    await setupAdminPassword("test-master-password-2026");
    const codes = generateRecoveryCodes(3);
    seedMfaRecord(codes);
    expect(getMfaStatus()).toMatchObject({ enabled: true, recoveryTotal: 3 });

    await updateAdminPassword("test-master-password-2026", "new-strong-pass-2026");

    const after = JSON.parse(readFileSync(authFilePath(), "utf8"));
    expect(after.totp?.secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(after.recoveryCodes).toHaveLength(3);
    // 恢复码密钥随 2FA 记录持久化：改密与轮换会话版本都不得静默作废已发出的恢复码
    expect(after.totp?.recoveryKey).toBeTruthy();
    expect(getRecoveryHmacKey()).toEqual(Buffer.from(after.totp.recoveryKey, "hex"));
    expect(await rotateSessionVersion()).toBe(true);
    expect(
      await verifyStoredMfaCode({ code: "000000", recoveryCode: codes[0], consumeRecovery: false }),
    ).toMatchObject({ ok: true, via: "recovery" });
    expect(await verifyStoredMfaCode({ code: "000000", recoveryCode: codes[1] })).toMatchObject({
      ok: true,
      via: "recovery",
      recoveryRemaining: 2,
    });
  });

  it("creates and verifies stateless signed session tokens", async () => {
    await setupAdminPassword("test-master-password-2026");
    const now = 1_700_000_000_000;
    const token = createSessionToken(now);
    const payload = verifySessionToken(token, now + 5_000);

    expect(payload).not.toBeNull();
    expect(payload?.role).toBe("admin");
  });

  it("rejects an MFA challenge payload pretending to be a session token", async () => {
    await setupAdminPassword("test-master-password-2026");
    const forged = signLegacyToken({
      t: "mfa",
      nonce: "n",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    expect(verifySessionToken(forged)).toBeNull();
  });

  it("accepts legacy full-scope tokens but rejects retired setup-scope tokens", async () => {
    await setupAdminPassword("test-master-password-2026");
    const body = {
      role: "admin",
      scope: "full",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce: "abc",
    };
    expect(verifySessionToken(signLegacyToken(body))).not.toBeNull();

    expect(verifySessionToken(signLegacyToken({ ...body, scope: "setup" }))).toBeNull();
  });

  it("invalidates existing tokens when the password is reconfigured from scratch", async () => {
    await setupAdminPassword("test-master-password-2026");
    const token = createSessionToken();
    expect(verifySessionToken(token)).not.toBeNull();

    unlinkSync(authFilePath());
    expect(verifySessionToken(token)).toBeNull();

    await setupAdminPassword("rotated-password-2026");
    expect(verifySessionToken(token)).toBeNull();
    expect(verifySessionToken(createSessionToken())).not.toBeNull();
  });

  it("keeps recovery-code hashes valid across a sessionVersion rotation", async () => {
    await setupAdminPassword("test-master-password-2026");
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
    await setupAdminPassword("test-master-password-2026");
    const code = "aaaaa-bbbbb-ccccc-ddddd";
    seedMfaRecord([code, "fffff-fffff-fffff-fffff"]);

    const first = await verifyStoredMfaCode({ code: "000000", recoveryCode: code });
    expect(first).toMatchObject({ ok: true, via: "recovery", recoveryRemaining: 1 });

    // 回归：曾几何时匹配不区分 usedAt，导致恢复码用一次之后仍可无限重放
    const replay = await verifyStoredMfaCode({ code: "000000", recoveryCode: code });
    expect(replay.ok).toBe(false);
  });

  it("does not let two concurrent requests spend the same recovery code", async () => {
    await setupAdminPassword("test-master-password-2026");
    seedMfaRecord(["11111-22222-33333-44444"]);

    const results = await Promise.all([
      verifyStoredMfaCode({ code: "000000", recoveryCode: "11111-22222-33333-44444" }),
      verifyStoredMfaCode({ code: "000000", recoveryCode: "11111-22222-33333-44444" }),
      verifyStoredMfaCode({ code: "000000", recoveryCode: "11111-22222-33333-44444" }),
    ]);

    // 校验必须在锁内完成，否则三个并发请求会同时通过「未消耗」判定造成双花
    expect(results.filter((entry) => entry.ok)).toHaveLength(1);
    const after = JSON.parse(readFileSync(authFilePath(), "utf8"));
    expect(
      after.recoveryCodes.filter((entry: { usedAt: string | null }) => entry.usedAt).length,
    ).toBe(1);
  });

  it("drops malformed recovery-code entries without voiding the whole record", async () => {
    await setupAdminPassword("test-master-password-2026");
    const codes = generateRecoveryCodes(2);
    seedMfaRecord(codes);
    const record = JSON.parse(readFileSync(authFilePath(), "utf8"));
    record.recoveryCodes.push({ hmac: "not-an-hmac", usedAt: null });
    writeFileSync(authFilePath(), JSON.stringify(record), "utf8");

    // 脏条目只丢弃自身，不得连带作废密码与其余恢复码
    expect(getMfaStatus()).toMatchObject({
      enabled: true,
      recoveryTotal: 2,
      recoveryRemaining: 2,
    });
    expect(await verifyStoredMfaCode({ code: "000000", recoveryCode: codes[0] })).toMatchObject({
      ok: true,
      via: "recovery",
      recoveryRemaining: 1,
    });
  });

  it("rejects expired or tampered tokens", async () => {
    await setupAdminPassword("test-master-password-2026");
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
