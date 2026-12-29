import type {
  SoftwareExtraAction,
  SoftwareStatusSnapshot,
  SoftwareWebPreview,
} from "../software/types";
import { upstreamPolicyFromBindHost } from "./resolve";
import { pruneAutoLanServicesForHost, upsertAutoLanService } from "./registry";
import type { LanServiceCategory } from "./types";

const CATEGORY_BY_SOFTWARE_ID: Record<string, LanServiceCategory> = {
  "ddns-go": "ddns",
  mihomo: "clash",
  docker: "docker",
};

type WebPreviewAction = Extract<SoftwareExtraAction, { kind: "web-preview" }>;

export function lanServiceOriginKeyForSoftware(hostId: string, softwareId: string): string {
  return `software:${hostId}:${softwareId}`;
}

/** 新逻辑收敛在 extraActions，旧缓存可能只剩 webPreview，两个来源都要认。 */
function resolveWebPreview(snapshot: SoftwareStatusSnapshot): SoftwareWebPreview | undefined {
  const action = snapshot.extraActions?.find(
    (item): item is WebPreviewAction => item.kind === "web-preview",
  );
  return action?.preview ?? snapshot.webPreview;
}

/**
 * 把一台主机最新的软件探测结果同步进内网反向代理注册表：
 * 已安装且声明了 Web 面板的软件按 `software:<hostId>:<softwareId>` 幂等注册，
 * 上游地址策略由探测到的真实绑定地址推导，随后清理该机已消失且未被定制过的自动记录。
 */
export function syncLanServicesFromSoftwareSnapshots(
  hostId: string,
  snapshots: SoftwareStatusSnapshot[] | undefined,
): { registered: number; removed: number } {
  const presentOriginKeys: string[] = [];
  let registered = 0;

  for (const snapshot of snapshots ?? []) {
    if (!snapshot.installed) continue;
    const preview = resolveWebPreview(snapshot);
    if (!preview?.port) continue;

    const originKey = lanServiceOriginKeyForSoftware(hostId, snapshot.id);
    presentOriginKeys.push(originKey);
    const upstreamHostPolicy = upstreamPolicyFromBindHost(preview.bindHost);

    try {
      upsertAutoLanService({
        originKey,
        name: `${snapshot.name} · ${preview.label || "Web 面板"}`.slice(0, 80),
        category: CATEGORY_BY_SOFTWARE_ID[snapshot.id] ?? "panel",
        accessMode: "ssh",
        hostId,
        upstreamHostPolicy,
        customHost: upstreamHostPolicy === "custom" ? preview.bindHost : undefined,
        port: preview.port,
        scheme: preview.scheme ?? "http",
        initialPath: preview.path ?? "/",
      });
      registered += 1;
    } catch (err) {
      console.warn(
        `[lan-proxy] 自动注册内网服务 ${originKey} 失败:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return {
    registered,
    removed: pruneAutoLanServicesForHost(hostId, presentOriginKeys),
  };
}
