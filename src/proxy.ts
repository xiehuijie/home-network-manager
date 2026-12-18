import { NextResponse, type NextRequest } from "next/server";

import { AUTH_COOKIE_NAME, isAdminPasswordConfigured, verifySessionToken } from "@/lib/auth";

const PUBLIC_PATHS = new Set(["/login"]);
const PUBLIC_API_PATHS = new Set(["/api/auth/login", "/api/auth/logout"]);
/** 仅在系统尚未初始化管理员密码时放行的首次备份恢复接口 */
const INITIAL_SETUP_BACKUP_API_PATHS = new Set([
  "/api/settings/backup/inspect",
  "/api/settings/backup/import",
]);

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const session = verifySessionToken(token);
  const isAuthenticated = session !== null;

  // 放行登录/登出公开接口
  if (PUBLIC_API_PATHS.has(pathname)) {
    return NextResponse.next();
  }

  // 未初始化密码的新空实例：允许通过备份恢复接口执行预检与导入初始化
  if (INITIAL_SETUP_BACKUP_API_PATHS.has(pathname) && !isAdminPasswordConfigured()) {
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
    return NextResponse.next();
  }

  // 登录页：已登录用户访问 /login 自动进入 /dashboard
  if (PUBLIC_PATHS.has(pathname)) {
    if (isAuthenticated) {
      return NextResponse.redirect(new URL("/dashboard", request.url));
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
     * 拦截除 Next.js 静态资源、本地 Monaco 静态资源与公共静态图标外的所有页面及 API 请求
     */
    "/((?!_next/static|_next/image|monaco/|favicon.ico|sitemap.xml|robots.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
