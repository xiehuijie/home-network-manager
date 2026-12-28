import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

// vite-plus/test 不解析 tsconfig paths 别名，这里改用相对路径（见报告偏差说明）
import { createSessionToken, verifySessionToken } from "../auth";
import {
  MFA_CHALLENGE_TTL_SECONDS,
  validateMfaChallenge,
  invalidateMfaChallenge,
  issueMfaChallenge,
  resetMfaChallenges,
} from "./mfa-challenge";

describe("mfa challenge tokens", () => {
  const originalDataDir = process.env.DATA_DIR;
  const originalInitial = process.env.INITIAL_ADMIN_PASSWORD;
  const originalLegacy = process.env.ADMIN_PASSWORD;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-mfa-challenge-test-"));
    process.env.DATA_DIR = tempDir;
    process.env.INITIAL_ADMIN_PASSWORD = "test-master-password-2026";
    delete process.env.ADMIN_PASSWORD;
    resetMfaChallenges();
  });

  afterEach(() => {
    resetMfaChallenges();
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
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
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("issues and consumes a challenge round trip, returning nonce and next", () => {
    const issued = issueMfaChallenge("/dashboard/nodes");
    expect(issued).not.toBeNull();
    if (!issued) {
      return;
    }
    expect(issued.expiresAtSec).toBeGreaterThanOrEqual(
      Math.floor(Date.now() / 1000) + MFA_CHALLENGE_TTL_SECONDS - 5,
    );

    const consumed = validateMfaChallenge(issued.token);
    expect(consumed).toEqual({ ok: true, nonce: issued.nonce, next: "/dashboard/nodes" });
  });

  it("carries next=null when no redirect target was given", () => {
    const issued = issueMfaChallenge(null);
    expect(issued).not.toBeNull();
    const consumed = issued ? validateMfaChallenge(issued.token) : null;
    expect(consumed).toEqual({ ok: true, nonce: issued?.nonce, next: null });
  });

  it("校验不消费：同一挑战可多次尝试，作废后才报 unknown", () => {
    const issued = issueMfaChallenge("/dashboard");
    expect(issued).not.toBeNull();
    if (!issued) {
      return;
    }
    // 输错动态码不应销毁挑战，否则「同一挑战 ≤5 次尝试」永远无法发生
    expect(validateMfaChallenge(issued.token).ok).toBe(true);
    expect(validateMfaChallenge(issued.token).ok).toBe(true);
    expect(validateMfaChallenge(issued.token).ok).toBe(true);

    invalidateMfaChallenge(issued.nonce);
    const replay = validateMfaChallenge(issued.token);
    expect(replay).toEqual({ ok: false, reason: "unknown" });
  });

  it("rejects expired challenges via the embedded exp claim", () => {
    const issued = issueMfaChallenge("/dashboard");
    expect(issued).not.toBeNull();
    if (!issued) {
      return;
    }
    const future = Date.now() + (MFA_CHALLENGE_TTL_SECONDS + 1) * 1000;
    expect(validateMfaChallenge(issued.token, future)).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects tampered signatures and malformed tokens as invalid", () => {
    const issued = issueMfaChallenge("/dashboard");
    expect(issued).not.toBeNull();
    if (!issued) {
      return;
    }
    const [payload, signature] = issued.token.split(".");
    const flipped = signature.slice(0, -1) + (signature.endsWith("A") ? "B" : "A");
    expect(validateMfaChallenge(`${payload}.${flipped}`)).toEqual({ ok: false, reason: "invalid" });
    // 换掉 payload 但保留旧签名同样无效
    const other = Buffer.from(
      JSON.stringify({ t: "mfa", nonce: "x", exp: 2 ** 31, next: null }),
    ).toString("base64url");
    expect(validateMfaChallenge(`${other}.${signature}`)).toEqual({ ok: false, reason: "invalid" });

    expect(validateMfaChallenge("")).toEqual({ ok: false, reason: "invalid" });
    expect(validateMfaChallenge("garbage")).toEqual({ ok: false, reason: "invalid" });
    expect(validateMfaChallenge("a.b.c")).toEqual({ ok: false, reason: "invalid" });
  });

  it("invalidateMfaChallenge kills a live nonce (validate then reports unknown)", () => {
    const issued = issueMfaChallenge("/dashboard");
    expect(issued).not.toBeNull();
    if (!issued) {
      return;
    }
    invalidateMfaChallenge(issued.nonce);
    expect(validateMfaChallenge(issued.token)).toEqual({ ok: false, reason: "unknown" });
  });

  it("domain separation: session tokens and MFA challenges are NOT interchangeable", () => {
    const sessionToken = createSessionToken();
    // 会话 token 绝不能当 MFA 挑战用（HMAC 输入带 purpose 前缀）
    expect(validateMfaChallenge(sessionToken)).toEqual({ ok: false, reason: "invalid" });

    const issued = issueMfaChallenge("/dashboard");
    expect(issued).not.toBeNull();
    if (!issued) {
      return;
    }
    // 挑战 token 也永远过不了会话校验（verifySessionToken 拒绝含字符串 t 的 payload）
    expect(verifySessionToken(issued.token)).toBeNull();
    // 而正常会话 token 是可用的，排除“测试环境没密钥”的假阳性
    expect(verifySessionToken(sessionToken)).not.toBeNull();
  });

  it("returns null when no signing key can be derived", () => {
    delete process.env.INITIAL_ADMIN_PASSWORD;
    delete process.env.ADMIN_PASSWORD;
    expect(issueMfaChallenge("/dashboard")).toBeNull();
    expect(validateMfaChallenge("whatever.sig")).toEqual({ ok: false, reason: "invalid" });
  });
});
