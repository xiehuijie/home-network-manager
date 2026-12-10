"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type RouteProgressBarProps = {
  /** 外部主动触发一次路由导航光效的递增信号 */
  triggerKey: number;
};

export function RouteProgressBar({ triggerKey }: RouteProgressBarProps) {
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);
  const lastPathRef = useRef(pathname);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const clearTimers = () => {
    for (const timer of timersRef.current) {
      clearTimeout(timer);
    }
    timersRef.current = [];
  };

  // 点击导航链接时立即启动吸顶流光推进
  useEffect(() => {
    if (triggerKey === 0) return;
    clearTimers();
    setVisible(true);
    setProgress(24);
    timersRef.current.push(
      setTimeout(() => setProgress(62), 90),
      setTimeout(() => setProgress(84), 260),
    );
    return clearTimers;
  }, [triggerKey]);

  // 路由切换完成后顺滑拉满并淡出
  useEffect(() => {
    if (lastPathRef.current === pathname && !visible) return;
    lastPathRef.current = pathname;
    clearTimers();
    setVisible(true);
    setProgress(100);
    timersRef.current.push(
      setTimeout(() => {
        setVisible(false);
        setProgress(0);
      }, 280),
    );
    return clearTimers;
  }, [pathname, visible]);

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none fixed inset-x-0 top-0 z-[100] h-[3px] overflow-hidden transition-opacity duration-200 ${
        visible ? "opacity-100" : "opacity-0"
      }`}
    >
      <div
        className="route-progress-bar h-full rounded-r-full transition-[width] duration-200 ease-out"
        style={{ width: `${progress}%` }}
      />
    </div>
  );
}
