"use client";

import { GlassTabs } from "@home-network/liquid-glass";
import { useEffect, useState } from "react";

import type { RouterPublic, RouterStatus } from "@/lib/router/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { AclPanel } from "./panels/acl-panel";
import { DhcpStaticPanel } from "./panels/dhcp-static-panel";
import { InterfacesPanel } from "./panels/interfaces-panel";
import { OnlineClientsPanel } from "./panels/online-clients-panel";
import { StaticRoutesPanel } from "./panels/static-routes-panel";
import { StatusOverviewPanel } from "./panels/status-overview-panel";

export type RouterConfigSection =
  | "status"
  | "static-routes"
  | "dhcp-static"
  | "clients"
  | "interfaces"
  | "acl";

const SECTION_OPTIONS: Array<{ value: RouterConfigSection; label: string }> = [
  { value: "status", label: "状态总览" },
  { value: "static-routes", label: "静态路由" },
  { value: "dhcp-static", label: "DHCP静态绑定" },
  { value: "clients", label: "在线终端" },
  { value: "interfaces", label: "接口流量" },
  { value: "acl", label: "防火墙ACL" },
];

type RouterConfigModalProps = {
  router: RouterPublic | null;
  status?: RouterStatus;
  onClose: () => void;
  onStatusUpdate?: (routerId: string, status: RouterStatus) => void;
};

/**
 * 路由配置中心：GlassTabs 分段，仅挂载当前选中的面板（选中时才发起数据请求）。
 */
export function RouterConfigModal({
  router,
  status,
  onClose,
  onStatusUpdate,
}: RouterConfigModalProps) {
  const [section, setSection] = useState<RouterConfigSection>("status");

  useEffect(() => {
    if (router) setSection("status");
  }, [router]);

  return (
    <DraggableGlassDialog
      open={Boolean(router)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={router ? `路由配置 · ${router.name}` : "路由配置"}
      subtitle={router ? `${router.baseUrl} · iKuai API 配置中心` : undefined}
      widthClassName="w-[min(96vw,68rem)]"
      maxHeightClassName="max-h-[90vh]"
      bodyClassName="px-5 py-4"
    >
      {router ? (
        <div className="flex min-h-[56vh] flex-col gap-4">
          <GlassTabs
            aria-label="路由配置分区"
            size="sm"
            value={section}
            onValueChange={(value) => setSection(value as RouterConfigSection)}
            options={SECTION_OPTIONS}
          />

          {/* key 绑定路由器与分区：切换目标路由器时强制面板重挂载并重新拉取数据 */}
          <div key={`${router.id}-${section}`} className="min-w-0 flex-1">
            {section === "status" ? (
              <StatusOverviewPanel
                router={router}
                status={status}
                onStatusUpdate={(next) => onStatusUpdate?.(router.id, next)}
              />
            ) : section === "static-routes" ? (
              <StaticRoutesPanel routerId={router.id} />
            ) : section === "dhcp-static" ? (
              <DhcpStaticPanel routerId={router.id} />
            ) : section === "clients" ? (
              <OnlineClientsPanel routerId={router.id} />
            ) : section === "interfaces" ? (
              <InterfacesPanel routerId={router.id} />
            ) : (
              <AclPanel routerId={router.id} />
            )}
          </div>
        </div>
      ) : null}
    </DraggableGlassDialog>
  );
}
