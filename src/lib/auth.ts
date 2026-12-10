import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const AUTH_COOKIE_NAME = "hnc_session";
/** 默认会话有效期：7 天（秒） */
export const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 7;

export type SessionPayload = {
  role: "admin";
  iat: number;
  exp: number;
  nonce: string;
};

/**
 * 在请求运行时读取初始管理员密码环境变量。
 * 不加 NEXT_PUBLIC_ 前缀，确保密码仅在服务端可读，且支持同一 Docker 镜像在运行时注入不同密码。
 */
export function getAdminPassword(): string | null {
  const password = process.env.ADMIN_PASSWORD;
  if (!password || password.trim().length === 0) {
    return null;
  }
  return password;
}

/**
 * 生成用于会话 Token 签名的 HMAC 密钥。
 * 绑定 ADMIN_PASSWORD（以及可选的 AUTH_SECRET），一旦环境变量中的管理员密码变更，旧会话将立即失效。
 */
function getSigningKey(adminPassword: string): Buffer {
  const extraSecret = process.env.AUTH_SECRET ?? "";
  return createHash("sha256")
    .update(`home-network-configuration:v1:${adminPassword}:${extraSecret}`)
    .digest();
}

/**
 * 常量时间密码比对，防止计时侧信道攻击。
 */
export function verifyAdminPassword(inputPassword: string): boolean {
  const adminPassword = getAdminPassword();
  if (!adminPassword) {
    return false;
  }

  const inputHash = createHash("sha256").update(inputPassword).digest();
  const expectedHash = createHash("sha256").update(adminPassword).digest();
  return timingSafeEqual(inputHash, expectedHash);
}

/**
 * 签发无状态管理员会话 Token。
 */
export function createSessionToken(nowMs: number = Date.now()): string {
  const adminPassword = getAdminPassword();
  if (!adminPassword) {
    throw new Error("ADMIN_PASSWORD environment variable is not configured.");
  }

  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    role: "admin",
    iat,
    exp: iat + SESSION_DURATION_SECONDS,
    nonce: randomBytes(12).toString("base64url"),
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", getSigningKey(adminPassword))
    .update(encodedPayload)
    .digest("base64url");

  return `${encodedPayload}.${signature}`;
}

/**
 * 校验无状态会话 Token 的签名与有效期。
 */
export function verifySessionToken(
  token: string | undefined | null,
  nowMs?: number,
): SessionPayload | null {
  if (!token) {
    return null;
  }

  const adminPassword = getAdminPassword();
  if (!adminPassword) {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return null;
  }

  const expectedSignature = createHmac("sha256", getSigningKey(adminPassword))
    .update(encodedPayload)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSignature, "utf8");
  const expectedBuf = Buffer.from(expectedSignature, "utf8");
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const raw = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as Partial<SessionPayload>;
    const nowSec = Math.floor((nowMs ?? Date.now()) / 1000);

    if (
      parsed.role !== "admin" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number" ||
      typeof parsed.nonce !== "string" ||
      parsed.exp <= nowSec
    ) {
      return null;
    }

    return parsed as SessionPayload;
  } catch {
    return null;
  }
}

/**
 * 清洗并校验登录后回跳路径，防止开放重定向漏洞。
 */
export function sanitizeRedirectPath(nextPath: string | null | undefined): string {
  if (!nextPath || !nextPath.startsWith("/") || nextPath.startsWith("//")) {
    return "/dashboard";
  }
  if (nextPath === "/" || nextPath.startsWith("/login")) {
    return "/dashboard";
  }
  return nextPath;
}
