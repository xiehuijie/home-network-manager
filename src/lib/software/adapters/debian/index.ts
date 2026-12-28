import { type ManagedSoftware, SystemAdapter } from "../../base";
import type {
  HostExecutionContext,
  StreamActionResult,
  SystemActionMeta,
  SystemAdapterVerification,
  SystemUpgradablePackage,
} from "../../types";

import { isValidAptPackageName, parseAptUpgradableList, runAsRootScript } from "./helpers";
import { CurlSoftware } from "./software/curl";
import { DdnsGoSoftware } from "./software/ddns-go";
import { DockerSoftware } from "./software/docker";
import { Fail2banSoftware } from "./software/fail2ban";
import { MihomoSoftware } from "./software/mihomo";
import { NginxSoftware } from "./software/nginx";
import { WgetSoftware } from "./software/wget";
import { WireGuardSoftware } from "./software/wireguard";

const DEBIAN_SYSTEM_ACTIONS: readonly SystemActionMeta[] = [
  {
    id: "apt-update",
    label: "更新软件源元数据",
    commandHint: "apt-get update",
    description: "同步 APT 软件仓库索引，使可升级版本保持最新",
    category: "source",
  },
  {
    id: "apt-upgrade-all",
    label: "升级全部可更新包",
    commandHint: "apt-get upgrade -y",
    description: "将系统内所有可安全升级的 APT 软件包更新至最新版本",
    category: "upgrade",
  },
  {
    id: "apt-full-upgrade",
    label: "发行版完整升级",
    commandHint: "apt-get full-upgrade -y",
    description: "智能处理依赖变更与内核更新，执行完整系统升级",
    category: "upgrade",
  },
  {
    id: "apt-autoremove",
    label: "清理孤立依赖与旧内核",
    commandHint: "apt-get autoremove --purge -y",
    description: "移除不再被任何软件依赖的残留包及配置文件",
    category: "cleanup",
  },
  {
    id: "apt-clean",
    label: "清理 APT 软件包缓存",
    commandHint: "apt-get autoclean && apt-get clean",
    description: "释放 /var/cache/apt/archives 中已下载的安装包缓存空间",
    category: "cleanup",
  },
  {
    id: "dpkg-fix-broken",
    label: "修复中断配置与破损依赖",
    commandHint: "dpkg --configure -a && apt-get install -f -y",
    description: "修复因异常中断导致的 dpkg 锁定或依赖缺失问题",
    category: "repair",
  },
];

/**
 * Debian / Ubuntu 系统级管理适配器：
 * 聚合该系统生态下平级预置的核心软件（Nginx、DDNS-Go、WireGuard、Fail2ban、Mihomo、Docker、cURL、Wget）、
 * 系统整体可更新包管理以及 Debian 专属维护动作。
 */
export class DebianSystemAdapter extends SystemAdapter {
  readonly id = "debian" as const;
  readonly label = "Debian / Ubuntu";
  readonly description =
    "适用于 Debian / Ubuntu 及其衍生发行版，统一管理预置软件与系统级 APT 维护。";

  private readonly softwareList: readonly ManagedSoftware[] = [
    new NginxSoftware(),
    new DdnsGoSoftware(),
    new WireGuardSoftware(),
    new Fail2banSoftware(),
    new MihomoSoftware(),
    new DockerSoftware(),
    new CurlSoftware(),
    new WgetSoftware(),
  ];

  async detect(ctx: HostExecutionContext): Promise<boolean> {
    const cmd = [
      'if [ -f /etc/os-release ] && grep -Eiq "^(ID|ID_LIKE)=.*(debian|ubuntu)" /etc/os-release && command -v apt-get >/dev/null 2>&1; then',
      '  echo "MATCH=1"',
      "else",
      '  echo "MATCH=0"',
      "fi",
    ].join("\n");
    const res = await ctx.runCommand(cmd);
    return res.stdout.includes("MATCH=1");
  }

  async verify(ctx: HostExecutionContext): Promise<SystemAdapterVerification> {
    const cmd = [
      "LC_ALL=C",
      'if [ -f /etc/os-release ]; then . /etc/os-release; echo "OS_ID=$ID"; echo "OS_LIKE=$ID_LIKE"; echo "OS_NAME=$PRETTY_NAME"; fi',
      'if command -v apt-get >/dev/null 2>&1 && command -v dpkg-query >/dev/null 2>&1; then echo "HAS_APT=1"; else echo "HAS_APT=0"; fi',
      "ARCH=$(dpkg --print-architecture 2>/dev/null || uname -m)",
      'echo "ARCH=$ARCH"',
      'if [ "$(id -u)" = "0" ] || sudo -n true 2>/dev/null; then echo "ELEVATE=1"; else echo "ELEVATE=0"; fi',
    ].join("\n");

    const verifiedAt = new Date().toISOString();
    const res = await ctx.runCommand(cmd);

    let osId = "";
    let osLike = "";
    let osName: string | undefined;
    let hasApt = false;
    let arch: string | undefined;
    let canElevate = false;

    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.startsWith("OS_ID=")) {
        osId = line.slice(6).trim().toLowerCase();
      } else if (line.startsWith("OS_LIKE=")) {
        osLike = line.slice(8).trim().toLowerCase();
      } else if (line.startsWith("OS_NAME=")) {
        osName = line.slice(8).trim() || undefined;
      } else if (line.startsWith("HAS_APT=")) {
        hasApt = line.slice(8).trim() === "1";
      } else if (line.startsWith("ARCH=")) {
        arch = line.slice(5).trim() || undefined;
      } else if (line.startsWith("ELEVATE=")) {
        canElevate = line.slice(8).trim() === "1";
      }
    }

    const isDebianFamily =
      osId === "debian" ||
      osId === "ubuntu" ||
      osLike.includes("debian") ||
      osLike.includes("ubuntu");

    if (!hasApt || !isDebianFamily) {
      return {
        ok: false,
        adapterId: this.id,
        osName,
        arch,
        canElevate,
        message: `目标主机${osName ? `（${osName}）` : ""}不匹配 Debian / Ubuntu 系统适配器（未检测到 Debian 系发行版或 apt-get）。`,
        verifiedAt,
      };
    }

    return {
      ok: true,
      adapterId: this.id,
      osName,
      arch,
      canElevate,
      message: canElevate
        ? `已匹配 ${osName ?? "Debian / Ubuntu"}${arch ? ` (${arch})` : ""}`
        : `已匹配 ${osName ?? "Debian / Ubuntu"}，但当前 SSH 用户无免密 sudo 权限，仅可只读查看状态。`,
      verifiedAt,
    };
  }

  getSoftwareList(): readonly ManagedSoftware[] {
    return this.softwareList;
  }

  getSystemActions(): readonly SystemActionMeta[] {
    return DEBIAN_SYSTEM_ACTIONS;
  }

  async listSystemUpgradable(ctx: HostExecutionContext): Promise<SystemUpgradablePackage[]> {
    const res = await ctx.runCommand("LC_ALL=C apt list --upgradable 2>/dev/null");
    return parseAptUpgradableList(res.stdout);
  }

  async upgradeSystemPackage(
    ctx: HostExecutionContext,
    packageName: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const pkg = packageName.trim();
    if (!isValidAptPackageName(pkg)) {
      throw new Error(`系统软件包名称「${pkg}」格式不合法。`);
    }
    onChunk(`$ apt-get install --only-upgrade -y ${pkg}\n`);
    return ctx.streamCommand(
      runAsRootScript(`DEBIAN_FRONTEND=noninteractive apt-get install --only-upgrade -y ${pkg}`),
      onChunk,
      signal,
    );
  }

  async runSystemAction(
    ctx: HostExecutionContext,
    actionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    switch (actionId) {
      case "apt-update": {
        onChunk("$ apt-get update\n");
        return ctx.streamCommand(
          runAsRootScript("DEBIAN_FRONTEND=noninteractive apt-get update"),
          onChunk,
          signal,
        );
      }
      case "apt-upgrade-all": {
        onChunk("$ apt-get update && apt-get upgrade -y\n");
        return ctx.streamCommand(
          runAsRootScript(
            "DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y",
          ),
          onChunk,
          signal,
        );
      }
      case "apt-full-upgrade": {
        onChunk("$ apt-get update && apt-get full-upgrade -y\n");
        return ctx.streamCommand(
          runAsRootScript(
            "DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get full-upgrade -y",
          ),
          onChunk,
          signal,
        );
      }
      case "apt-autoremove": {
        onChunk("$ apt-get autoremove --purge -y\n");
        return ctx.streamCommand(
          runAsRootScript("DEBIAN_FRONTEND=noninteractive apt-get autoremove --purge -y"),
          onChunk,
          signal,
        );
      }
      case "apt-clean": {
        onChunk("$ apt-get autoclean && apt-get clean\n");
        return ctx.streamCommand(
          runAsRootScript("apt-get autoclean && apt-get clean"),
          onChunk,
          signal,
        );
      }
      case "dpkg-fix-broken": {
        onChunk("$ dpkg --configure -a && apt-get install -f -y\n");
        return ctx.streamCommand(
          runAsRootScript(
            "DEBIAN_FRONTEND=noninteractive dpkg --configure -a && DEBIAN_FRONTEND=noninteractive apt-get install -f -y",
          ),
          onChunk,
          signal,
        );
      }
      default:
        throw new Error(`Debian 适配器不支持的系统操作：${actionId}`);
    }
  }
}
