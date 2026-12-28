/**
 * 进程内双桶限流器（安全加固计划 Step 3）。
 *
 * 定位：限流不是防爆破手段，只是抗骚扰与抗 DoS；真正的防线是异步 scrypt + 密码策略 + TOTP。
 * 因此所有桶都是 best-effort，且**双桶兜底必须有全局上限**：
 * 伪造转发头能不断造出新 `ipKey`，但造不出新的 `sharedKey`，
 * 所以每次登录失败同时计入 loginIp / loginShared / loginGlobal 三桶，任一触发即拒绝。
 *
 * 冷却为**固定时长**（非指数）。形状沿用 src/lib/ssh/session-manager.ts 已验证的模式：
 * class + Map + 60s `setInterval` 清扫（`.unref()`）+ `globalThis.__hncXxx` 版本键单例。
 *
 * 已知取舍：进程内存，容器重启即清空；单容器成立（output: "standalone"），多副本会失效。
 */

export type LimiterBucket =
  | "loginIp"
  | "loginShared"
  | "loginGlobal"
  | "securityIp"
  | "securityShared"
  | "mfaChallenge"
  | "mfaShared"
  | "previewIp";

export type Verdict =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; bucket: string };

export type AuthAttemptKeys = { ipKey: string | null; sharedKey: string };

export interface RateLimiter {
  /** ipKey、sharedKey 或全局桶任一处于冷却即拒绝。 */
  checkAuthAttempt(keys: AuthAttemptKeys): Verdict;
  /** 登录失败同时计入三桶。 */
  consumeAuthFailure(keys: AuthAttemptKeys): void;
  /** 登录成功只清 ip 桶；shared/global 保留为攻击痕迹。 */
  clearAuthFailure(keys: AuthAttemptKeys): void;
  check(bucket: LimiterBucket, key: string): Verdict;
  recordFailure(bucket: LimiterBucket, key: string): void;
  clearSuccess(bucket: LimiterBucket, key: string): void;
  reset(): void;
  /** 供测试观察内存压力行为。 */
  snapshot(): { keys: number };
}

export type LimitSpec = {
  max: number;
  windowMs: number;
  cooldownMs: number;
};

/** 阈值常量表（刻意不 env 化，见计划「建议本迭代不做」），供路由层直接复用。 */
export const LIMITS: Record<LimiterBucket, LimitSpec> = {
  loginIp: { max: 10, windowMs: 900_000, cooldownMs: 900_000 },
  loginShared: { max: 60, windowMs: 900_000, cooldownMs: 900_000 },
  loginGlobal: { max: 300, windowMs: 900_000, cooldownMs: 300_000 },
  securityIp: { max: 5, windowMs: 900_000, cooldownMs: 900_000 },
  securityShared: { max: 20, windowMs: 900_000, cooldownMs: 900_000 },
  mfaChallenge: { max: 5, windowMs: 600_000, cooldownMs: 600_000 },
  mfaShared: { max: 30, windowMs: 600_000, cooldownMs: 600_000 },
  // 预览端口被代理的应用自身就会产生静态资源与轮询突发，阈值取「明显高于正常使用、
  // 远低于凭据爆破需要」的量级，避免把 Grafana 一类面板误伤成 429。
  previewIp: { max: 300, windowMs: 60_000, cooldownMs: 60_000 },
};

/** 全局登录桶的固定键名。 */
const GLOBAL_LOGIN_KEY = "global:login";

/** 内存 DoS 上限：伪造头撑爆 Map 时按最旧触碰淘汰，且压力下不再新建 ip 桶。 */
export const MAX_TRACKED_KEYS = 20_000;

type BucketEntry = {
  count: number;
  windowStart: number;
  blockedUntil: number;
  lastTouched: number;
};

class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;
  private clock: () => number = Date.now;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      this.sweep();
    }, 60_000);
    this.cleanupTimer.unref?.();
  }

  setClock(now: () => number): void {
    this.clock = now;
  }

  private static id(bucket: LimiterBucket, key: string): string {
    return `${bucket}|${key}`;
  }

  private enabled(): boolean {
    // 惰性读取，测试可随时翻转。
    return process.env.LOGIN_RATE_LIMIT_ENABLED?.trim() !== "false";
  }

  private sweep(): void {
    const now = this.clock();
    for (const [id, entry] of Array.from(this.buckets.entries())) {
      const bucket = id.slice(0, id.indexOf("|")) as LimiterBucket;
      const spec = LIMITS[bucket];
      if (spec && now - entry.lastTouched > 2 * spec.windowMs) {
        this.buckets.delete(id);
      }
    }
  }

  private evictOldestTouched(): void {
    let oldestId: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [id, entry] of this.buckets) {
      if (entry.lastTouched < oldestAt) {
        oldestAt = entry.lastTouched;
        oldestId = id;
      }
    }
    if (oldestId !== null) {
      this.buckets.delete(oldestId);
    }
  }

  /**
   * 记一次失败。是否允许为该键新建桶由调用方决定（见 consumeAuthFailure 的背压策略）。
   */
  private charge(bucket: LimiterBucket, key: string): void {
    const spec = LIMITS[bucket];
    const now = this.clock();
    const id = InMemoryRateLimiter.id(bucket, key);
    const entry = this.buckets.get(id);

    if (entry) {
      entry.lastTouched = now;
      if (entry.blockedUntil > now) {
        // 冷却期内的失败不延长惩罚（固定冷却，非指数）。
        return;
      }
      entry.blockedUntil = 0;
      if (now - entry.windowStart > spec.windowMs) {
        entry.windowStart = now;
        entry.count = 1;
      } else {
        entry.count += 1;
      }
      if (entry.count >= spec.max) {
        entry.blockedUntil = now + spec.cooldownMs;
      }
      return;
    }

    if (this.buckets.size >= MAX_TRACKED_KEYS) {
      this.evictOldestTouched();
    }
    const created: BucketEntry = {
      count: 1,
      windowStart: now,
      blockedUntil: spec.max <= 1 ? now + spec.cooldownMs : 0,
      lastTouched: now,
    };
    this.buckets.set(id, created);
  }

  private verdictFor(
    bucket: LimiterBucket,
    key: string,
    now: number,
  ): { allowed: false; retryAfterSeconds: number; bucket: string } | null {
    const entry = this.buckets.get(InMemoryRateLimiter.id(bucket, key));
    if (entry && entry.blockedUntil > now) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)),
        bucket,
      };
    }
    return null;
  }

  checkAuthAttempt(keys: AuthAttemptKeys): Verdict {
    if (!this.enabled()) {
      return { allowed: true };
    }
    const now = this.clock();
    let worst: { allowed: false; retryAfterSeconds: number; bucket: string } | null = null;
    const candidates: Array<[LimiterBucket, string]> = [];
    if (keys.ipKey) {
      candidates.push(["loginIp", keys.ipKey]);
    }
    candidates.push(["loginShared", keys.sharedKey], ["loginGlobal", GLOBAL_LOGIN_KEY]);
    for (const [bucket, key] of candidates) {
      const denial = this.verdictFor(bucket, key, now);
      if (denial && (!worst || denial.retryAfterSeconds > worst.retryAfterSeconds)) {
        worst = denial;
      }
    }
    return worst ?? { allowed: true };
  }

  consumeAuthFailure(keys: AuthAttemptKeys): void {
    if (!this.enabled()) {
      return;
    }
    // 内存压力下：只为“已存在”的 ip 桶继续计数，新伪造 ipKey 不再建桶，
    // 但 shared/global 照常计入 —— 这正是「伪造无限桶也绕不过限流」的机制。
    const underPressure = this.buckets.size >= MAX_TRACKED_KEYS;
    const ipExists =
      keys.ipKey !== null && this.buckets.has(InMemoryRateLimiter.id("loginIp", keys.ipKey));
    if (keys.ipKey && (!underPressure || ipExists)) {
      this.charge("loginIp", keys.ipKey);
    }
    this.charge("loginShared", keys.sharedKey);
    this.charge("loginGlobal", GLOBAL_LOGIN_KEY);
  }

  clearAuthFailure(keys: AuthAttemptKeys): void {
    if (keys.ipKey) {
      this.buckets.delete(InMemoryRateLimiter.id("loginIp", keys.ipKey));
    }
  }

  check(bucket: LimiterBucket, key: string): Verdict {
    if (!this.enabled()) {
      return { allowed: true };
    }
    return this.verdictFor(bucket, key, this.clock()) ?? { allowed: true };
  }

  recordFailure(bucket: LimiterBucket, key: string): void {
    if (!this.enabled()) {
      return;
    }
    this.charge(bucket, key);
  }

  clearSuccess(bucket: LimiterBucket, key: string): void {
    this.buckets.delete(InMemoryRateLimiter.id(bucket, key));
  }

  reset(): void {
    this.buckets.clear();
  }

  snapshot(): { keys: number } {
    return { keys: this.buckets.size };
  }
}

const RATE_LIMITER_VERSION = 1;

declare global {
  var __hncRateLimiter: InMemoryRateLimiter | undefined;
  var __hncRateLimiterVersion: number | undefined;
  var __hncRateLimiterClock: (() => number) | undefined;
}

function resolveRateLimiter(): InMemoryRateLimiter {
  if (globalThis.__hncRateLimiter && globalThis.__hncRateLimiterVersion === RATE_LIMITER_VERSION) {
    return globalThis.__hncRateLimiter;
  }
  const fresh = new InMemoryRateLimiter();
  if (globalThis.__hncRateLimiterClock) {
    fresh.setClock(globalThis.__hncRateLimiterClock);
  }
  globalThis.__hncRateLimiter = fresh;
  globalThis.__hncRateLimiterVersion = RATE_LIMITER_VERSION;
  return fresh;
}

export function getRateLimiter(): RateLimiter {
  return resolveRateLimiter();
}

/** 测试注入时间源（无需 fake timers）。 */
export function setRateLimiterClock(now: () => number): void {
  globalThis.__hncRateLimiterClock = now;
  if (globalThis.__hncRateLimiter) {
    globalThis.__hncRateLimiter.setClock(now);
  }
}

export function resetRateLimiter(): void {
  globalThis.__hncRateLimiter = undefined;
  globalThis.__hncRateLimiterVersion = undefined;
  globalThis.__hncRateLimiterClock = undefined;
}
