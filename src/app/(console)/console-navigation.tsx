"use client";

import {
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from "@home-network/liquid-glass";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useState, type ReactNode } from "react";

import { RouteProgressBar } from "./route-progress-bar";
import { TerminalDesktopProvider, useTerminalDesktop } from "./terminal-desktop-context";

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

function WindowDockIcon({
  status,
  minimized,
  focused,
}: {
  status: "connecting" | "ready" | "closed" | "error";
  minimized: boolean;
  focused: boolean;
}) {
  return (
    <span className="relative inline-flex size-5 items-center justify-center">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={focused && !minimized ? 2.2 : 1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`size-4.5 transition-opacity ${
          minimized ? "opacity-55" : focused ? "text-sky-600 dark:text-sky-400" : "opacity-85"
        }`}
      >
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="m7 10 2.5 2.5L7 15" />
        <path d="M12.5 15H16" />
      </svg>
      <span
        aria-hidden="true"
        className={`absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-1 ring-white/80 dark:ring-neutral-900 ${
          status === "ready"
            ? minimized
              ? "bg-amber-400"
              : "bg-emerald-500"
            : status === "closed"
              ? "bg-slate-400"
              : "bg-amber-500"
        }`}
      />
    </span>
  );
}

function ConsoleNavigationInner({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [navTrigger, setNavTrigger] = useState(0);
  const { windows, focusedId, focusWindow, toggleMinimize } = useTerminalDesktop();

  const isDashboard = pathname === "/dashboard";
  const isSsh = pathname.startsWith("/ssh");

  useEffect(() => {
    router.prefetch("/dashboard");
    router.prefetch("/ssh");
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
                {isSsh ? "SSH 主机管理 · 多路终端" : "仪表盘 · 家庭网络概览"}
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
                reveal="SSH 主机管理"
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
            </GlassButtonGroup>

            {windows.length > 0 ? (
              <GlassButtonGroup aria-label="已打开终端窗口">
                {windows.map((win, index) => {
                  const isFocused = !win.minimized && focusedId === win.session.id;
                  const label = `#${index + 1} ${win.session.hostName}${win.minimized ? " (已最小化)" : ""}`;
                  return (
                    <Fragment key={win.session.id}>
                      {index > 0 ? <GlassButtonGroupSeparator /> : null}
                      <GlassButtonGroupItem
                        reveal={label}
                        title={
                          isFocused
                            ? `点击最小化 ${win.session.hostName}`
                            : `点击唤起 ${win.session.hostName}`
                        }
                        className={
                          isFocused
                            ? "font-medium text-sky-700 dark:text-sky-300"
                            : win.minimized
                              ? "opacity-75"
                              : undefined
                        }
                        onClick={() => {
                          if (isFocused) {
                            toggleMinimize(win.session.id);
                          } else {
                            focusWindow(win.session.id);
                          }
                        }}
                      >
                        <WindowDockIcon
                          status={win.session.status}
                          minimized={win.minimized}
                          focused={isFocused}
                        />
                      </GlassButtonGroupItem>
                    </Fragment>
                  );
                })}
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
    </TerminalDesktopProvider>
  );
}
