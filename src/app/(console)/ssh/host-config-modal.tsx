"use client";

import { useEffect, useState } from "react";

import type { SshHostPublic } from "@/lib/ssh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { FirewallPanel } from "./host-config/firewall-panel";
import { HostnamePanel } from "./host-config/hostname-panel";
import { HostsFilePanel } from "./host-config/hosts-file-panel";
import { NetworkConfigPanel } from "./host-config/network-config-panel";
import { RoutesPanel } from "./host-config/routes-panel";
import { SshConfigPanel } from "./host-config/ssh-config-panel";
import { TaskManagerPanel } from "./host-config/task-manager-panel";
import { TimeConfigPanel } from "./host-config/time-config-panel";

export type HostConfigSection =
  | "hostname"
  | "ssh"
  | "tasks"
  | "network"
  | "firewall"
  | "time"
  | "routes"
  | "hosts";

type HostConfigModalProps = {
  host: SshHostPublic | null;
  initialSection?: HostConfigSection;
  onClose: () => void;
  onHostUpdated: (updated: SshHostPublic) => void;
  onEditConnection: (host: SshHostPublic) => void;
  onEditProxy: (host: SshHostPublic) => void;
};

const NAV_ITEMS: Array<{
  id: HostConfigSection;
  label: string;
  desc: string;
}> = [
  { id: "hostname", label: "主机名与概览", desc: "Hostname · 连接与代理" },
  { id: "ssh", label: "SSH 配置与审计", desc: "用户策略 · 公钥 · 日志" },
  { id: "tasks", label: "任务管理器", desc: "进程 · 负载 · 端口占用" },
  { id: "network", label: "网络配置", desc: "IP / DHCP · DNS · 安全回退" },
  { id: "firewall", label: "防火墙管理", desc: "UFW / firewalld / nftables" },
  { id: "time", label: "时间与时区", desc: "时区 · NTP 自动校时" },
  { id: "routes", label: "路由表管理", desc: "IPv4 / IPv6 静态路由" },
  { id: "hosts", label: "Hosts 设定", desc: "/etc/hosts 域名映射" },
];

export function HostConfigModal({
  host,
  initialSection = "hostname",
  onClose,
  onHostUpdated,
  onEditConnection,
  onEditProxy,
}: HostConfigModalProps) {
  const [section, setSection] = useState<HostConfigSection>(initialSection);

  useEffect(() => {
    if (host) {
      setSection(initialSection);
    }
  }, [host, initialSection]);

  return (
    <DraggableGlassDialog
      open={Boolean(host)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={host ? `主机配置 · ${host.name}` : "主机配置"}
      subtitle={
        host ? `${host.username}@${host.host}:${host.port} · 完整系统与网络配置中心` : undefined
      }
      widthClassName="w-[min(96vw,74rem)]"
      maxHeightClassName="max-h-[90vh]"
      bodyClassName="p-0"
    >
      {host ? (
        <div className="flex min-h-[62vh] flex-col md:flex-row">
          {/* 左侧导航栏 */}
          <aside className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-black/8 bg-black/[0.02] p-3 md:w-52 md:flex-col md:overflow-x-visible md:border-r md:border-b-0 dark:border-white/10 dark:bg-white/[0.02]">
            {NAV_ITEMS.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex shrink-0 flex-col rounded-xl px-3 py-2 text-left transition ${
                    active
                      ? "bg-sky-600 text-white shadow-sm"
                      : "hover:bg-black/[0.05] dark:hover:bg-white/[0.06]"
                  }`}
                >
                  <span className="text-xs font-semibold">{item.label}</span>
                  <span
                    className={`mt-0.5 hidden text-[10px] md:block ${
                      active ? "text-white/80" : "opacity-55"
                    }`}
                  >
                    {item.desc}
                  </span>
                </button>
              );
            })}
          </aside>

          {/* 右侧内容区 */}
          <section className="min-w-0 flex-1 overflow-y-auto p-5">
            {section === "hostname" ? (
              <HostnamePanel
                host={host}
                onEditConnection={() => onEditConnection(host)}
                onEditProxy={() => onEditProxy(host)}
              />
            ) : section === "ssh" ? (
              <SshConfigPanel host={host} />
            ) : section === "tasks" ? (
              <TaskManagerPanel host={host} />
            ) : section === "network" ? (
              <NetworkConfigPanel host={host} onHostUpdated={onHostUpdated} />
            ) : section === "firewall" ? (
              <FirewallPanel host={host} />
            ) : section === "time" ? (
              <TimeConfigPanel host={host} />
            ) : section === "routes" ? (
              <RoutesPanel host={host} />
            ) : (
              <HostsFilePanel host={host} />
            )}
          </section>
        </div>
      ) : null}
    </DraggableGlassDialog>
  );
}
