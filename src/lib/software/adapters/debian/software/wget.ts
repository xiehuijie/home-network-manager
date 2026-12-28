import type { SoftwareStatusProbeResult } from "../../../base";
import type {
  HostExecutionContext,
  SoftwareDetailField,
  SoftwareExtraAction,
  SoftwareMetadata,
  StreamActionResult,
} from "../../../types";
import { DebianAptSoftware } from "../apt-software";

export class WgetSoftware extends DebianAptSoftware {
  readonly aptPackage = "wget";

  readonly meta: SoftwareMetadata = {
    id: "wget",
    name: "Wget",
    description: "非交互式命令行网络文件下载工具，支持断点续传与镜像抓取",
    category: "utility",
    installMethod: "apt",
    homepage: "https://www.gnu.org/software/wget/",
  };

  override async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const base = await super.getStatus(ctx);
    if (!base.installed) {
      return base;
    }

    const probeRes = await ctx.runCommand(
      [
        'BIN=$(command -v wget 2>/dev/null || echo "")',
        'echo "BIN=$BIN"',
        'if [ -f /etc/wgetrc ]; then echo "CONF=/etc/wgetrc"; fi',
        'if [ -n "$BIN" ]; then',
        '  VER_OUT=$(LC_ALL=C "$BIN" --version 2>/dev/null || true)',
        '  VER_LINE=$(printf "%s\\n" "$VER_OUT" | head -n1)',
        '  FEATURES=$(printf "%s\\n" "$VER_OUT" | sed -n "2p" | tr -s " ")',
        '  echo "VER_LINE=$VER_LINE"',
        '  echo "FEATURES=$FEATURES"',
        "fi",
      ].join("\n"),
    );

    const details: SoftwareDetailField[] = [];
    let bin = "";
    let conf = "";
    let verLine = "";
    let features = "";

    for (const line of probeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("BIN=")) bin = line.slice(4).trim();
      else if (line.startsWith("CONF=")) conf = line.slice(5).trim();
      else if (line.startsWith("VER_LINE=")) verLine = line.slice(9).trim();
      else if (line.startsWith("FEATURES=")) features = line.slice(9).trim();
    }

    if (bin) {
      details.push({ label: "二进制路径", value: bin, mono: true, group: "config" });
    }
    if (conf) {
      details.push({ label: "全局配置文件", value: conf, mono: true, group: "config" });
    }
    if (verLine) {
      details.push({ label: "运行版本信息", value: verLine, mono: true, group: "basic" });
    }
    if (features) {
      details.push({ label: "编译特性", value: features, mono: true, group: "basic" });
    }

    return {
      ...base,
      details,
    };
  }

  override getExtraActions(probe: SoftwareStatusProbeResult): SoftwareExtraAction[] {
    const actions = super.getExtraActions(probe);
    if (!probe.installed) return actions;
    return [
      ...actions,
      {
        id: "wget-version",
        label: "查看完整版本与特性",
        kind: "command",
        commandHint: "wget --version",
      },
    ];
  }

  override async executeExtraAction(
    ctx: HostExecutionContext,
    extraActionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    if (extraActionId === "wget-version") {
      onChunk("$ wget --version\n");
      return ctx.streamCommand("LC_ALL=C wget --version", onChunk, signal);
    }
    return super.executeExtraAction(ctx, extraActionId, onChunk, signal);
  }
}
