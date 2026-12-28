import { ManagedSoftware, type SoftwareStatusProbeResult } from "../../base";
import type { HostExecutionContext, StreamActionResult } from "../../types";

import {
  queryAptLatestVersion,
  queryAptPackageStatus,
  querySystemdUnit,
  runAsRootScript,
} from "./helpers";

/**
 * Debian 生态下基于 APT 的受管软件抽象基类：
 * 为标准 APT 软件包（如 nginx、fail2ban 等）提供统一的版本查询、状态探测与安装/升级/卸载实现，
 * 具体软件子类可按需覆写任意方法（如 WireGuard 扩展隧道接口运行状态探测）。
 */
export abstract class DebianAptSoftware extends ManagedSoftware {
  /** 用于查询版本与状态的主包名 */
  abstract readonly aptPackage: string;

  /** 安装/升级/卸载时操作的包集合（默认与主包一致） */
  protected get aptPackages(): string[] {
    return [this.aptPackage];
  }

  async getLatestVersion(ctx: HostExecutionContext): Promise<string | undefined> {
    return queryAptLatestVersion(ctx, this.aptPackage);
  }

  async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const [aptStatus, service] = await Promise.all([
      queryAptPackageStatus(ctx, this.aptPackage),
      this.meta.serviceName
        ? querySystemdUnit(ctx, this.meta.serviceName)
        : Promise.resolve({ active: "none" as const, enabled: "none" as const }),
    ]);

    return {
      installed: aptStatus.installed,
      installBroken: aptStatus.installBroken,
      installStateDetail: aptStatus.installStateDetail,
      installedVersion: aptStatus.installedVersion,
      latestVersion: aptStatus.candidateVersion,
      upgradable: aptStatus.upgradable,
      service,
    };
  }

  async install(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const pkgs = this.aptPackages.join(" ");
    onChunk(`$ apt-get update && apt-get install -y ${pkgs}\n`);
    const script = `DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y ${pkgs}`;
    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  async upgrade(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const pkgs = this.aptPackages.join(" ");
    onChunk(`$ apt-get update && apt-get install --only-upgrade -y ${pkgs}\n`);
    const script = `DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install --only-upgrade -y ${pkgs}`;
    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  async uninstall(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const pkgs = this.aptPackages.join(" ");
    const unit = this.meta.serviceName?.trim();
    onChunk(`$ apt-get remove -y ${pkgs}\n`);
    const lines = [
      "set -eu",
      ...(unit ? [`systemctl stop "${unit}" 2>/dev/null || true`] : []),
      `DEBIAN_FRONTEND=noninteractive apt-get remove -y ${pkgs}`,
      ...(unit ? ["systemctl daemon-reload 2>/dev/null || true"] : []),
    ];
    return ctx.streamCommand(runAsRootScript(lines.join("\n")), onChunk, signal);
  }
}
