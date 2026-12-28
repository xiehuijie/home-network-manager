import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  LIMITS,
  MAX_TRACKED_KEYS,
  getRateLimiter,
  resetRateLimiter,
  setRateLimiterClock,
  type AuthAttemptKeys,
} from "./rate-limit";

describe("rate limiter (dual bucket, fixed cooldown)", () => {
  const originalDataDir = process.env.DATA_DIR;
  const originalEnabled = process.env.LOGIN_RATE_LIMIT_ENABLED;
  let tempDir: string;
  let now = 1_700_000_000_000;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-rate-limit-test-"));
    process.env.DATA_DIR = tempDir;
    delete process.env.LOGIN_RATE_LIMIT_ENABLED;
    now = 1_700_000_000_000;
    resetRateLimiter();
    setRateLimiterClock(() => now);
  });

  afterEach(() => {
    resetRateLimiter();
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalEnabled === undefined) {
      delete process.env.LOGIN_RATE_LIMIT_ENABLED;
    } else {
      process.env.LOGIN_RATE_LIMIT_ENABLED = originalEnabled;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  const keys = (ipKey: string | null, sharedKey = "shared:unknown:-"): AuthAttemptKeys => ({
    ipKey,
    sharedKey,
  });

  it("blocks the loginIp bucket exactly at max and unlocks exactly at the cooldown instant", () => {
    const limiter = getRateLimiter();
    const k = keys("203.0.113.1");

    for (let i = 0; i < LIMITS.loginIp.max - 1; i += 1) {
      expect(limiter.checkAuthAttempt(k)).toEqual({ allowed: true });
      limiter.consumeAuthFailure(k);
    }
    // 第 10 次失败触发登录 IP 冷却
    limiter.consumeAuthFailure(k);
    const blocked = limiter.checkAuthAttempt(k);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.bucket).toBe("loginIp");
      expect(blocked.retryAfterSeconds).toBe(900);
    }

    // 冷却结束前 1ms 仍然拒绝
    now += LIMITS.loginIp.cooldownMs - 1;
    expect(limiter.checkAuthAttempt(k).allowed).toBe(false);
    // 精确到解锁时刻即放行（固定冷却，不叠加）
    now += 1;
    expect(limiter.checkAuthAttempt(k)).toEqual({ allowed: true });
  });

  it("clearAuthFailure on login success resets only the ip bucket, never the shared bucket", () => {
    const limiter = getRateLimiter();
    const shared = "shared:cdn:panel.example.com";
    const k = keys("203.0.113.2", shared);

    for (let i = 0; i < LIMITS.loginIp.max; i += 1) {
      limiter.consumeAuthFailure(k);
    }
    expect(limiter.checkAuthAttempt(k).allowed).toBe(false);

    limiter.clearAuthFailure(k);
    expect(limiter.checkAuthAttempt(k)).toEqual({ allowed: true });

    // shared 桶里的 10 次失败痕迹仍在：再补 50 次（借不同 ipKey）即触发 loginShared
    for (let i = 0; i < LIMITS.loginShared.max - LIMITS.loginIp.max; i += 1) {
      limiter.consumeAuthFailure(keys(`203.0.114.${i}`, shared));
    }
    const verdict = limiter.checkAuthAttempt(keys("203.0.115.1", shared));
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.bucket).toBe("loginShared");
    }
  });

  it("THE core proof: 100 spoofed ipKeys against one sharedKey are blocked at loginShared.max", () => {
    const limiter = getRateLimiter();
    const shared = "shared:public-direct:203.0.113.99";
    let blockedAt = -1;

    for (let i = 0; i < 100; i += 1) {
      const k = keys(`198.51.100.${Math.floor(i / 256)}.${i % 256}`, shared);
      const verdict = limiter.checkAuthAttempt(k);
      if (!verdict.allowed) {
        blockedAt = i;
        expect(verdict.bucket).toBe("loginShared");
        break;
      }
      limiter.consumeAuthFailure(k);
    }

    // 每个 ipKey 至多 1 次失败，永远碰不到 loginIp(10)；第 60 次失败后第 61 次尝试被拒
    expect(blockedAt).toBe(LIMITS.loginShared.max);
    // 新造 ipKey 也进不来
    expect(limiter.checkAuthAttempt(keys("192.0.2.254", shared)).allowed).toBe(false);
  });

  it("global login cap trips for every key once total failures reach the max", () => {
    const limiter = getRateLimiter();
    for (let i = 0; i < LIMITS.loginGlobal.max; i += 1) {
      limiter.consumeAuthFailure(keys(null, `shared:unknown:host-${i}`));
    }
    const verdict = limiter.checkAuthAttempt(keys("192.0.2.1", "shared:unknown:fresh-host"));
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.bucket).toBe("loginGlobal");
      expect(verdict.retryAfterSeconds).toBeLessThanOrEqual(300);
    }
  });

  it("generic buckets enforce their own thresholds and clearSuccess releases them", () => {
    const limiter = getRateLimiter();
    for (let i = 0; i < LIMITS.securityIp.max; i += 1) {
      limiter.recordFailure("securityIp", "10.0.0.5");
    }
    const blocked = limiter.check("securityIp", "10.0.0.5");
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.bucket).toBe("securityIp");
    }
    expect(limiter.check("mfaChallenge", "10.0.0.5")).toEqual({ allowed: true });

    limiter.clearSuccess("securityIp", "10.0.0.5");
    expect(limiter.check("securityIp", "10.0.0.5")).toEqual({ allowed: true });
  });

  it("rolls the failure window: stale failures do not carry into a fresh window", () => {
    const limiter = getRateLimiter();
    for (let i = 0; i < LIMITS.securityIp.max - 1; i += 1) {
      limiter.recordFailure("securityIp", "10.0.0.9");
    }
    // 旧窗口内再失败 1 次即达上限
    limiter.recordFailure("securityIp", "10.0.0.9");
    expect(limiter.check("securityIp", "10.0.0.9").allowed).toBe(false);

    // 越过窗口后计数清零：一次失败不足以再次封禁
    now += LIMITS.securityIp.windowMs + 1;
    limiter.recordFailure("securityIp", "10.0.0.9");
    expect(limiter.check("securityIp", "10.0.0.9").allowed).toBe(true);
  });

  it("caps tracked keys at MAX_TRACKED_KEYS and refuses to mint new ip buckets under pressure", () => {
    const limiter = getRateLimiter();
    for (let i = 0; i < MAX_TRACKED_KEYS + 200; i += 1) {
      limiter.recordFailure("previewIp", `pv-${i}`);
    }
    expect(limiter.snapshot().keys).toBeLessThanOrEqual(MAX_TRACKED_KEYS);

    // 压力之下：全新的伪造 ipKey 不再建桶，但 shared 桶照常计费
    const sizeBefore = limiter.snapshot().keys;
    const shared = "shared:public-direct:203.0.113.123";
    for (let i = 0; i < LIMITS.loginShared.max; i += 1) {
      limiter.consumeAuthFailure(keys(`fresh-spoof-${i}`, shared));
    }
    expect(limiter.snapshot().keys).toBeLessThanOrEqual(MAX_TRACKED_KEYS);
    expect(limiter.snapshot().keys).toBeGreaterThanOrEqual(sizeBefore - 200);
    const verdict = limiter.checkAuthAttempt(keys("brand-new-ip", shared));
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.bucket).toBe("loginShared");
    }
  });

  it("LOGIN_RATE_LIMIT_ENABLED=false bypasses all checks (default enabled)", () => {
    const limiter = getRateLimiter();
    const k = keys("203.0.113.7");
    for (let i = 0; i < LIMITS.loginIp.max * 3; i += 1) {
      limiter.consumeAuthFailure(k);
    }
    expect(limiter.checkAuthAttempt(k).allowed).toBe(false);

    process.env.LOGIN_RATE_LIMIT_ENABLED = "false";
    expect(limiter.checkAuthAttempt(k)).toEqual({ allowed: true });
    expect(limiter.check("loginIp", "203.0.113.7")).toEqual({ allowed: true });

    process.env.LOGIN_RATE_LIMIT_ENABLED = "true";
    expect(limiter.checkAuthAttempt(k).allowed).toBe(false);
  });
});
