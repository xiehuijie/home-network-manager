"use client";

import {
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from "@home-network/liquid-glass";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useState, type ReactNode } from "react";

import { ConsoleFeedbackHost } from "./components/console-feedback";
import { RouteProgressBar } from "./route-progress-bar";
import {
  TerminalDesktopProvider,
  useTerminalDesktop,
  type DockWindowEntry,
} from "./terminal-desktop-context";

function DashboardIcon({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.8}
      className={`size-5 transition-colors ${
        active ? "text-sky-600 dark:text-sky-400" : "opacity-75"
      }`}
    >
      <rect x="3" y="3" width="7" height="9" rx="2" />
      <rect x="14" y="3" width="7" height="5" rx="2" />
      <rect x="14" y="12" width="7" height="9" rx="2" />
      <rect x="3" y="16" width="7" height="5" rx="2" />
    </svg>
  );
}

function TerminalNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-5 transition-colors ${
        active ? "text-sky-600 dark:text-sky-400" : "opacity-75"
      }`}
    >
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="m7 9 3 3-3 3" />
      <path d="M13 15h4" />
    </svg>
  );
}

function PackageNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-5 transition-colors ${
        active ? "text-sky-600 dark:text-sky-400" : "opacity-75"
      }`}
    >
      <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
      <path d="m4 7.5 8 4.5 8-4.5" />
      <path d="M12 12v9" />
    </svg>
  );
}

function SettingsNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-5 transition-colors ${
        active ? "text-sky-600 dark:text-sky-400" : "opacity-75"
      }`}
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}

function WindowDockIcon({ entry }: { entry: DockWindowEntry }) {
  const isFocused = entry.focused;
  const isTask = entry.kind === "task";
  const isTaskRunning = isTask && entry.status === "running";
  const isTaskSuccess = isTask && entry.status === "success";
  const isTaskError = isTask && entry.status === "error";

  return (
    <span className="relative inline-flex size-5 items-center justify-center">
      {isTask ? (
        isTaskRunning ? (
          /* 任务执行中：旋转加载态圆环 */
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            className={`size-4.5 animate-spin text-sky-500 dark:text-sky-400 ${
              entry.minimized ? "opacity-75" : ""
            }`}
          >
            <circle
              cx="12"
              cy="12"
              r="8.5"
              stroke="currentColor"
              strokeOpacity="0.22"
              strokeWidth="2.2"
            />
            <path
              d="M20.5 12a8.5 8.5 0 0 0-8.5-8.5"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
        ) : isTaskSuccess ? (
          /* 任务已完成：极简线性圆圈对勾图标（与导航栏图标同一描边风格） */
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={isFocused ? 2.1 : 1.85}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`size-4.5 text-emerald-600 transition-opacity dark:text-emerald-400 ${
              entry.minimized ? "opacity-65" : ""
            }`}
          >
            <circle cx="12" cy="12" r="9" />
            <path d="m8.5 12.2 2.4 2.4 4.8-5" />
          </svg>
        ) : isTaskError ? (
          /* 任务失败：极简线性圆圈叉号图标 */
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={isFocused ? 2.1 : 1.85}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`size-4.5 text-rose-600 transition-opacity dark:text-rose-400 ${
              entry.minimized ? "opacity-65" : ""
            }`}
          >
            <circle cx="12" cy="12" r="9" />
            <path d="m9.5 9.5 5 5M14.5 9.5l-5 5" />
          </svg>
        ) : (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={isFocused ? 2.1 : 1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`size-4.5 transition-opacity ${
              entry.minimized
                ? "opacity-60"
                : isFocused
                  ? "text-sky-600 dark:text-sky-400"
                  : "opacity-85"
            }`}
          >
            <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
            <path d="m4 7.5 8 4.5 8-4.5" />
            <path d="M12 12v9" />
          </svg>
        )
      ) : entry.kind === "ai-terminal" ? (
        /* AI 终端窗口图标（星芒终端） */
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={isFocused ? 2.1 : 1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`size-4.5 transition-opacity ${
            entry.minimized
              ? "text-violet-600/70 dark:text-violet-400/70"
              : isFocused
                ? "text-violet-600 dark:text-violet-400"
                : "text-indigo-600/85 dark:text-indigo-300/90"
          }`}
        >
          <path d="m12 3-1.7 4.8L5.5 9.5l4.8 1.7L12 16l1.7-4.8 4.8-1.7-4.8-1.7L12 3Z" />
          <path d="M5 17.5 7 19.5 5 21.5" />
          <path d="M9.5 21.5h5" />
        </svg>
      ) : entry.kind === "files" ? (
        /* 远端主机文件管理窗口图标 */
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={isFocused ? 2.1 : 1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`size-4.5 transition-opacity ${
            entry.minimized
              ? "text-amber-600/70 dark:text-amber-400/70"
              : isFocused
                ? "text-amber-600 dark:text-amber-400"
                : "text-amber-600/85 dark:text-amber-300/90"
          }`}
        >
          <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6a2 2 0 0 1 1.4.58l1.2 1.24a2 2 0 0 0 1.4.58h5.4A2.5 2.5 0 0 1 21 8.9v8.6a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z" />
        </svg>
      ) : entry.kind === "preview" ? (
        /* 内网服务 Web 转发预览窗口图标 */
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={isFocused ? 2.1 : 1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`size-4.5 transition-opacity ${
            entry.minimized
              ? "text-emerald-600/70 dark:text-emerald-400/70"
              : isFocused
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-teal-600/85 dark:text-teal-300/90"
          }`}
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M3.6 9h16.8M3.6 15h16.8" />
          <path d="M12 3a13.5 13.5 0 0 0 0 18M12 3a13.5 13.5 0 0 1 0 18" />
        </svg>
      ) : (
        /* 终端窗口图标 */
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={isFocused ? 2.1 : 1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`size-4.5 transition-opacity ${
            entry.minimized
              ? "opacity-60"
              : isFocused
                ? "text-sky-600 dark:text-sky-400"
                : "opacity-85"
          }`}
        >
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="m7 10 2.5 2.5L7 15" />
          <path d="M12.5 15H16" />
        </svg>
      )}

      {/* 终端未读新输出提示点（仅当终端有新输出或异常时显示） */}
      {!isTask && (entry.hasUnreadOutput || entry.status === "error") ? (
        <span
          aria-hidden="true"
          className={`absolute -top-0.5 -right-0.5 size-2 rounded-full ring-1 ring-white/90 dark:ring-neutral-900 ${
            entry.status === "error"
              ? "bg-rose-500"
              : "bg-sky-500 shadow-[0_0_6px_rgba(14,165,233,0.8)] animate-pulse"
          }`}
        />
      ) : null}

      {/* 最小化图标指示器：底部迷你托盘横杠 */}
      {entry.minimized ? (
        <span
          aria-hidden="true"
          className="absolute -bottom-1.5 left-1/2 h-[2.5px] w-3 -translate-x-1/2 rounded-full bg-amber-500/90 dark:bg-amber-400"
        />
      ) : null}
    </span>
  );
}

function MeshNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.1 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4.5"
    >
      <circle cx="12" cy="5" r="2.2" />
      <circle cx="5.5" cy="18" r="2.2" />
      <circle cx="18.5" cy="18" r="2.2" />
      <path d="M10.7 7.1 6.8 15.8" />
      <path d="M13.3 7.1 17.2 15.8" />
      <path d="M7.8 18h8.4" />
    </svg>
  );
}

function ServicesNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.1 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4.5"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3.6 9h16.8M3.6 15h16.8" />
      <path d="M12 3a14.5 14.5 0 0 1 0 18M12 3a14.5 14.5 0 0 0 0 18" />
    </svg>
  );
}

function ProxyNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.1 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4.5"
    >
      <path d="M12 3l7.5 3.5v5.2c0 4.5-3.2 8.4-7.5 9.8-4.3-1.4-7.5-5.3-7.5-9.8V6.5L12 3Z" />
      <path d="M9.5 12h5M12.5 9.5 15 12l-2.5 2.5" />
    </svg>
  );
}

function RouterNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.1 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4.5"
    >
      <rect x="3" y="13" width="18" height="6.5" rx="2" />
      <path d="M6.5 16.2h.01M9.5 16.2h.01" />
      <path d="M18 16.2h.01" />
      <path d="M12 13V9.5" />
      <path d="M9 7.5a4.2 4.2 0 0 1 6 0" />
      <path d="M6.8 5.2a7.4 7.4 0 0 1 10.4 0" />
    </svg>
  );
}

function ConsoleNavigationInner({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [navTrigger, setNavTrigger] = useState(0);
  const { dockWindows, focusWindow, toggleMinimize } = useTerminalDesktop();

  const isDashboard = pathname === "/dashboard";
  const isSsh = pathname.startsWith("/ssh");
  const isPackages = pathname.startsWith("/packages");
  const isMesh = pathname.startsWith("/mesh");
  const isServices = pathname.startsWith("/services");
  const isProxy = pathname.startsWith("/proxy");
  const isRouter = pathname.startsWith("/router");
  const isSettings = pathname.startsWith("/settings");

  useEffect(() => {
    router.prefetch("/dashboard");
    router.prefetch("/ssh");
    router.prefetch("/packages");
    router.prefetch("/mesh");
    router.prefetch("/services");
    router.prefetch("/proxy");
    router.prefetch("/router");
    router.prefetch("/settings");
  }, [router]);

  function navigateTo(href: string) {
    if (pathname === href) return;
    setNavTrigger((prev) => prev + 1);
    router.push(href);
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <main className="relative flex min-h-dvh flex-1 flex-col overflow-x-hidden bg-slate-100 px-4 pt-6 pb-24 sm:px-6 dark:bg-slate-950">
      <RouteProgressBar triggerKey={navTrigger} />

      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-28 left-12 size-96 rounded-full bg-sky-400/25 blur-3xl dark:bg-sky-500/20" />
        <div className="absolute right-0 bottom-0 size-[30rem] rounded-full bg-indigo-400/20 blur-3xl dark:bg-indigo-500/15" />
      </div>

      {/* 顶部全局栏 */}
      <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex size-2.5 rounded-full bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.7)]" />
            <div>
              <p className="text-sm font-semibold tracking-tight">Home Network Console</p>
              <p className="text-[11px] opacity-60">
                {isSsh
                  ? "主机管理 · 系统配置 · 多路终端 · 日志审计"
                  : isPackages
                    ? "主机软件与服务管理 · 系统级适配器"
                    : isMesh
                      ? "WireGuard 组网管理 · 透明网桥 · 漫游 Hub"
                      : isServices
                        ? "Nginx 服务管理 · 反向代理 · SSL · 流量统计"
                        : isRouter
                          ? "路由管理 · iKuai 主路由 · 静态路由 / DHCP 绑定"
                          : isProxy
                            ? "Mihomo 透明代理 · TUN / DNS · 可视化控制面板"
                            : isSettings
                              ? "系统设置 · AI 助手多模型网关"
                              : "仪表盘 · 家庭网络概览"}
              </p>
            </div>
          </div>

          <GlassButton size="sm" disabled={loggingOut} onClick={() => void handleLogout()}>
            {loggingOut ? "正在退出…" : "退出登录"}
          </GlassButton>
        </header>

        <div key={pathname} className="console-page-enter flex flex-1 flex-col">
          {children}
        </div>
      </div>

      {/* 底部居中悬浮液态玻璃 Dock：左侧页面导航 + 右侧终端窗口区（含最小化窗口收纳） */}
      <nav
        aria-label="主导航与窗口任务栏"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-[90] flex justify-center px-4"
      >
        <div className="pointer-events-auto overflow-visible">
          <GlassButtonGroup aria-label="控制台 Dock" size="lg" material="clear" tint={0.6}>
            <GlassButtonGroup>
              <GlassButtonGroupItem
                reveal="仪表盘"
                aria-current={isDashboard ? "page" : undefined}
                className={
                  isDashboard
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/dashboard")}
              >
                <DashboardIcon active={isDashboard} />
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />

              <GlassButtonGroupItem
                reveal="主机管理"
                aria-current={isSsh ? "page" : undefined}
                className={
                  isSsh
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/ssh")}
              >
                <TerminalNavIcon active={isSsh} />
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />

              <GlassButtonGroupItem
                reveal="路由管理"
                aria-current={isRouter ? "page" : undefined}
                className={
                  isRouter
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/router")}
              >
                <RouterNavIcon active={isRouter} />
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />

              <GlassButtonGroupItem
                reveal="软件管理"
                aria-current={isPackages ? "page" : undefined}
                className={
                  isPackages
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/packages")}
              >
                <PackageNavIcon active={isPackages} />
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />

              <GlassButtonGroupItem
                reveal="组网管理"
                aria-current={isMesh ? "page" : undefined}
                className={
                  isMesh
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/mesh")}
              >
                <MeshNavIcon active={isMesh} />
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />

              <GlassButtonGroupItem
                reveal="服务管理"
                aria-current={isServices ? "page" : undefined}
                className={
                  isServices
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/services")}
              >
                <ServicesNavIcon active={isServices} />
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />

              <GlassButtonGroupItem
                reveal="透明代理"
                aria-current={isProxy ? "page" : undefined}
                className={
                  isProxy
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/proxy")}
              >
                <ProxyNavIcon active={isProxy} />
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />

              <GlassButtonGroupItem
                reveal="系统设置"
                aria-current={isSettings ? "page" : undefined}
                className={
                  isSettings
                    ? "sm:[--glass-open:1] font-medium text-sky-700 dark:text-sky-300"
                    : undefined
                }
                onClick={() => navigateTo("/settings")}
              >
                <SettingsNavIcon active={isSettings} />
              </GlassButtonGroupItem>
            </GlassButtonGroup>

            {dockWindows.length > 0 ? (
              <GlassButtonGroup aria-label="活跃浮动窗口">
                {dockWindows.map((entry, index) => (
                  <Fragment key={entry.id}>
                    {index > 0 ? <GlassButtonGroupSeparator /> : null}
                    <GlassButtonGroupItem
                      reveal={entry.title}
                      title={
                        entry.focused ? `点击最小化 ${entry.title}` : `点击唤起 ${entry.title}`
                      }
                      className={
                        entry.focused
                          ? "font-medium text-sky-700 dark:text-sky-300"
                          : entry.minimized
                            ? "opacity-75"
                            : undefined
                      }
                      onClick={() => {
                        if (entry.focused) {
                          toggleMinimize(entry.id);
                        } else {
                          focusWindow(entry.id);
                        }
                      }}
                    >
                      <WindowDockIcon entry={entry} />
                    </GlassButtonGroupItem>
                  </Fragment>
                ))}
              </GlassButtonGroup>
            ) : null}
          </GlassButtonGroup>
        </div>
      </nav>
    </main>
  );
}

export function ConsoleNavigation({ children }: { children: ReactNode }) {
  return (
    <TerminalDesktopProvider>
      <ConsoleNavigationInner>{children}</ConsoleNavigationInner>
      <ConsoleFeedbackHost />
    </TerminalDesktopProvider>
  );
}
