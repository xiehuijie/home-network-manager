import type { SoftwareStatusProbeResult } from "../../../base";
import type {
  HostExecutionContext,
  SoftwareDetailField,
  SoftwareExtraAction,
  SoftwareMetadata,
  StreamActionResult,
} from "../../../types";
import { DebianAptSoftware } from "../apt-software";

export class CurlSoftware extends DebianAptSoftware {
  readonly aptPackage = "curl";

  readonly meta: SoftwareMetadata = {
    id: "curl",
    name: "cURL",
    description: "多协议命令行数据传输与 HTTP/HTTPS 接口调试工具",
    category: "utility",
    installMethod: "apt",
    homepage: "https://curl.se",
  };

  override async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const base = await super.getStatus(ctx);
    if (!base.installed) {
      return base;
    }

    const probeRes = await ctx.runCommand(
      [
        'BIN=$(command -v curl 2>/dev/null || echo "")',
        'echo "BIN=$BIN"',
        'if [ -n "$BIN" ]; then',
        '  VER_OUT=$(LC_ALL=C "$BIN" --version 2>/dev/null || true)',
        '  VER_LINE=$(printf "%s\\n" "$VER_OUT" | head -n1)',
        '  PROTOCOLS=$(printf "%s\\n" "$VER_OUT" | sed -n "s/^Protocols:[[:space:]]*//p" | head -n1)',
        '  FEATURES=$(printf "%s\\n" "$VER_OUT" | sed -n "s/^Features:[[:space:]]*//p" | head -n1)',
        '  echo "VER_LINE=$VER_LINE"',
        '  echo "PROTOCOLS=$PROTOCOLS"',
        '  echo "FEATURES=$FEATURES"',
        "fi",
      ].join("\n"),
    );

    const details: SoftwareDetailField[] = [];
    let bin = "";
    let verLine = "";
    let protocols = "";
    let features = "";

    for (const line of probeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("BIN=")) bin = line.slice(4).trim();
      else if (line.startsWith("VER_LINE=")) verLine = line.slice(9).trim();
      else if (line.startsWith("PROTOCOLS=")) protocols = line.slice(10).trim();
      else if (line.startsWith("FEATURES=")) features = line.slice(9).trim();
    }

    if (bin) {
      details.push({ label: "二进制路径", value: bin, mono: true, group: "config" });
    }
    if (verLine) {
      details.push({ label: "运行版本信息", value: verLine, mono: true, group: "basic" });
    }
    if (protocols) {
      details.push({ label: "支持协议", value: protocols, mono: true, group: "basic" });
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
        id: "curl-version",
        label: "查看完整版本与特性",
        kind: "command",
        commandHint: "curl --version",
      },
    ];
  }

  override async executeExtraAction(
    ctx: HostExecutionContext,
    extraActionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    if (extraActionId === "curl-version") {
      onChunk("$ curl --version\n");
      return ctx.streamCommand("LC_ALL=C curl --version", onChunk, signal);
    }
    return super.executeExtraAction(ctx, extraActionId, onChunk, signal);
  }
}
