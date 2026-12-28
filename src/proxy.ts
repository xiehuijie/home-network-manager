import { NextResponse, type NextRequest } from "next/server";

import { AUTH_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import {
  csrfProtectionEnabled,
  evaluateCrossOriginGuard,
  isGuarded,
} from "@/lib/security/request-guard";

const PUBLIC_PATHS = new Set(["/login"]);
// /api/auth/mfa 是登录第二因素的公开交换端点：此时环境凭据（会话 Cookie）尚不存在
const PUBLIC_API_PATHS = new Set(["/api/auth/login", "/api/auth/logout", "/api/auth/mfa"]);
// setup 作用域（首登强制改密）会话唯一可访问的 API；/api/settings/totp 要求 full，故不在列
const SETUP_API_PATHS = new Set(["/api/settings/security", "/api/auth/logout"]);
const SETUP_PAGE_PATH = "/setup/password-change";

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const session = verifySessionToken(token);
  const isAuthenticated = session !== null;

  // 跨源守卫放在最前：先拒绝带 Cookie 的跨站伪造请求，再谈会话与作用域。
  // 纯同步、无 fs/crypto，符合 proxy「廉价粗粒度检查」的定位。
  if (csrfProtectionEnabled() && isGuarded(pathname, request.method)) {
    const guard = evaluateCrossOriginGuard({
      method: request.method,
      pathname,
      host: request.headers.get("host"),
      origin: request.headers.get("origin"),
      secFetchSite: request.headers.get("sec-fetch-site"),
    });
    if (!guard.allowed) {
      return NextResponse.json(
        { ok: false, error: "跨站请求已被拒绝。", code: "cross_origin" },
        { status: 403 },
      );
    }
  }

  // 放行登录/登出/两步验证公开接口
  if (PUBLIC_API_PATHS.has(pathname)) {
    return NextResponse.next();
  }

  // 拦截其余所有 API 接口：未登录直接返回 401 JSON
  if (pathname.startsWith("/api/")) {
    if (!isAuthenticated) {
      return NextResponse.json(
        { ok: false, error: "未授权访问，请先完成管理员登录。" },
        { status: 401 },
      );
    }
    // setup 作用域只允许完成强制改密流程本身
    if (session.scope === "setup" && !SETUP_API_PATHS.has(pathname)) {
      return NextResponse.json(
        { ok: false, code: "must_change_password", error: "请先完成管理员密码修改。" },
        { status: 403 },
      );
    }
    return NextResponse.next();
  }

  // setup 作用域访问其他页面时引导至改密页；绝不删除 Cookie——此刻会话是有效的，
  // 删掉会把用户锁在改密流程之外（:46 处的 delete 只适用于无效 token）
  if (session?.scope === "setup" && !PUBLIC_PATHS.has(pathname) && pathname !== SETUP_PAGE_PATH) {
    return NextResponse.redirect(new URL(SETUP_PAGE_PATH, request.url));
  }

  // 登录页：已登录用户访问 /login 自动进入 /dashboard（setup 作用域则去改密）
  if (PUBLIC_PATHS.has(pathname)) {
    if (isAuthenticated) {
      return NextResponse.redirect(
        new URL(session.scope === "setup" ? SETUP_PAGE_PATH : "/dashboard", request.url),
      );
    }
    return NextResponse.next();
  }

  // 所有业务页面：未登录一律重定向至 /login
  if (!isAuthenticated) {
    const loginUrl = new URL("/login", request.url);
    if (pathname !== "/" && pathname !== "/dashboard") {
      loginUrl.searchParams.set("next", `${pathname}${search}`);
    }
    const response = NextResponse.redirect(loginUrl);
    if (token) {
      response.cookies.delete(AUTH_COOKIE_NAME);
    }
    return response;
  }

  // 根路径统一跳转落地页 /dashboard
  if (pathname === "/") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * 拦截除 Next.js 静态资源与公共静态图标外的所有页面及 API 请求。
     * 第二条 "/api/:path*" 是刻意追加的并集条目：第一条为豁免 public 图片后缀
     * （svg/png 等，收窄会打断静态资源加载）用了否定匹配，导致 /api/x.png 这类
     * 「API 路径伪装成图片后缀」绕过守卫；追加条目保证任何 /api/* 必然进守卫。
     */
    "/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
    "/api/:path*",
  ],
};
