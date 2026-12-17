import { sshExecutor } from "../ssh/executor";
import type { SshExecutionMeta } from "../ssh/types";

import { DebianSystemAdapter } from "./adapters/debian";
import { type ManagedSoftware, SystemAdapter } from "./base";
import type {
  HostExecutionContext,
  StreamActionResult,
  SystemActionMeta,
  SystemAdapterId,
  SystemAdapterMeta,
  SystemAdapterVerification,
  SystemUpgradablePackage,
} from "./types";

/**
 * 尚未实现的系统生态占位适配器，用于展示系统级适配器的平级注册与横向扩展能力。
 */
class PlaceholderSystemAdapter extends SystemAdapter {
  override readonly supported = false;

  constructor(
    readonly id: SystemAdapterId,
    readonly label: string,
    readonly description: string,
    private readonly detectPattern: string,
    private readonly presetActions: readonly SystemActionMeta[] = [],
  ) {
    super();
  }

  async detect(ctx: HostExecutionContext): Promise<boolean> {
    const res = await ctx.runCommand(
      `if [ -f /etc/os-release ] && grep -Eiq "${this.detectPattern}" /etc/os-release; then echo "MATCH=1"; else echo "MATCH=0"; fi`,
    );
    return res.stdout.includes("MATCH=1");
  }

  async verify(): Promise<SystemAdapterVerification> {
    return {
      ok: false,
      adapterId: this.id,
      canElevate: false,
      message: `${this.label} 系统适配器尚未实现，当前版本优先支持 Debian / Ubuntu 适配器。`,
      verifiedAt: new Date().toISOString(),
    };
  }

  getSoftwareList(): readonly ManagedSoftware[] {
    return [];
  }

  getSystemActions(): readonly SystemActionMeta[] {
    return this.presetActions;
  }

  async listSystemUpgradable(): Promise<SystemUpgradablePackage[]> {
    return [];
  }

  async upgradeSystemPackage(): Promise<StreamActionResult> {
    throw new Error(`${this.label} 系统适配器尚未实现。`);
  }

  async runSystemAction(): Promise<StreamActionResult> {
    throw new Error(`${this.label} 系统适配器尚未实现。`);
  }
}

const ADAPTER_REGISTRY = new Map<SystemAdapterId, SystemAdapter>();

export function registerSystemAdapter(adapter: SystemAdapter): void {
  ADAPTER_REGISTRY.set(adapter.id, adapter);
}

// 平级注册所有系统管理适配器（横向扩展只需新增适配器类并调用 registerSystemAdapter）
registerSystemAdapter(new DebianSystemAdapter());
registerSystemAdapter(
  new PlaceholderSystemAdapter(
    "openwrt",
    "OpenWrt",
    "适用于 OpenWrt / ImmortalWrt 路由器系统（规划中）",
    "^(ID|ID_LIKE)=.*openwrt",
    [
      {
        id: "opkg-update",
        label: "更新 OPKG 软件源索引",
        commandHint: "opkg update",
        category: "source",
      },
    ],
  ),
);
registerSystemAdapter(
  new PlaceholderSystemAdapter(
    "alpine",
    "Alpine Linux",
    "适用于 Alpine Linux 轻量容器与主机系统（规划中）",
    "^(ID|ID_LIKE)=.*alpine",
    [
      {
        id: "apk-update",
        label: "更新 APK 索引并升级",
        commandHint: "apk update && apk upgrade",
        category: "upgrade",
      },
    ],
  ),
);
registerSystemAdapter(
  new PlaceholderSystemAdapter(
    "rhel",
    "RHEL / Rocky / Fedora",
    "适用于 Enterprise Linux / Fedora 生态（规划中）",
    "^(ID|ID_LIKE)=.*(rhel|centos|rocky|almalinux|fedora)",
    [
      {
        id: "dnf-makecache",
        label: "刷新 DNF 元数据缓存",
        commandHint: "dnf makecache",
        category: "source",
      },
      {
        id: "dnf-upgrade",
        label: "升级全部系统包",
        commandHint: "dnf upgrade -y",
        category: "upgrade",
      },
    ],
  ),
);

export function getSystemAdapter(id: SystemAdapterId): SystemAdapter {
  const adapter = ADAPTER_REGISTRY.get(id);
  if (!adapter) {
    throw new Error(`未找到系统管理适配器：${id}`);
  }
  return adapter;
}

export function isValidSystemAdapterId(value: string): value is SystemAdapterId {
  return ADAPTER_REGISTRY.has(value as SystemAdapterId);
}

export function listSystemAdapters(): SystemAdapter[] {
  return [...ADAPTER_REGISTRY.values()];
}

export function listSystemAdapterMetas(): SystemAdapterMeta[] {
  return listSystemAdapters().map((a) => a.getMeta());
}

/** 工厂函数：为指定 SSH 主机创建统一执行上下文（携带明确的任务分类与启动原因） */
export function createSshExecutionContext(
  hostId: string,
  meta?: SshExecutionMeta,
): HostExecutionContext {
  const effectiveMeta: SshExecutionMeta = meta ?? {
    category: "software",
    kind: "task",
    reason: "软件管理远程执行",
    metadata: { action: "软件探测" },
  };
  return {
    hostId,
    async runCommand(command: string) {
      const res = await sshExecutor.exec(hostId, command, { meta: effectiveMeta });
      return {
        stdout: res.stdout,
        stderr: res.stderr,
        exitCode: res.code,
      };
    },
    async streamCommand(command: string, onChunk: (chunk: string) => void, signal?: AbortSignal) {
      const res = await sshExecutor.execStream(hostId, command, onChunk, {
        signal,
        meta: effectiveMeta,
      });
      return {
        ok: res.code === 0,
        exitCode: res.code,
      };
    },
  };
}

/** 自动探测目标主机匹配的系统适配器 */
export async function detectHostSystemAdapters(ctx: HostExecutionContext): Promise<{
  adapters: SystemAdapterMeta[];
  recommended: SystemAdapterId | null;
}> {
  const all = listSystemAdapters();
  const detectedFlags = await Promise.all(
    all.map(async (adapter) => {
      try {
        return await adapter.detect(ctx);
      } catch {
        return false;
      }
    }),
  );

  const adapters = all.map((adapter, idx) => adapter.getMeta(detectedFlags[idx]));
  const recommended =
    adapters.find((a) => a.detected && a.supported)?.id ??
    adapters.find((a) => a.detected)?.id ??
    null;

  return { adapters, recommended };
}
