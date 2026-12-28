import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  AUTH_COOKIE_NAME,
  SESSION_DURATION_SECONDS,
  createSessionToken,
  verifySessionToken,
  type SessionPayload,
  type SessionScope,
} from "./auth";

/**
 * 判断当前请求 Cookie 是否应启用 Secure 标志。
 * 家庭网络自托管/Docker 局域网访问常通过 HTTP (如 http://192.168.x.x:3000) 访问，
 * 默认在生产环境强制 secure 会导致局域网 HTTP 浏览器拒绝写入 Cookie；
 * 可通过 AUTH_COOKIE_SECURE=true 在配置了 HTTPS 反代时显式开启。
 */
function shouldUseSecureCookie(): boolean {
  if (process.env.AUTH_COOKIE_SECURE === "true") {
    return true;
  }
  if (process.env.AUTH_COOKIE_SECURE === "false") {
    return false;
  }
  return false;
}

export async function getServerSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
  return verifySessionToken(token);
}

export async function requireServerSession(): Promise<SessionPayload> {
  const session = await getServerSession();
  if (!session) {
    redirect("/login");
  }
  return session;
}

/**
 * API 路由专用的会话读取：与 getServerSession 相同，但绝不调用 redirect()。
 * route handler 需要自行返回 401 JSON，而不是被重定向到 /login 页面。
 */
export async function getApiSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
  return verifySessionToken(token);
}

export async function setServerSessionCookie(scope: SessionScope = "full"): Promise<void> {
  const token = createSessionToken(undefined, scope);
  const cookieStore = await cookies();
  cookieStore.set(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(),
    path: "/",
    maxAge: SESSION_DURATION_SECONDS,
  });
}

export async function clearServerSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(AUTH_COOKIE_NAME);
}
