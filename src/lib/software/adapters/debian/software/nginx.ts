import type { SoftwareStatusProbeResult } from "../../../base";
import type {
  HostExecutionContext,
  SoftwareDetailField,
  SoftwareExtraAction,
  SoftwareMetadata,
  StreamActionResult,
} from "../../../types";
import { DebianAptSoftware } from "../apt-software";
import { formatBytes, querySystemdRuntimeMeta, runAsRootScript } from "../helpers";

export class NginxSoftware extends DebianAptSoftware {
  readonly aptPackage = "nginx";

  protected override get aptPackages(): string[] {
    return ["nginx", "libnginx-mod-stream"];
  }

  override async install(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const pkgs = this.aptPackages.join(" ");
    onChunk(`$ apt-get update && apt-get install -y ${pkgs}\n`);
    // Debian 下 libnginx-mod-stream 依赖 nginx 先完成 configure；
    // 若 /etc/nginx/hnc-stream.conf 残留了 stream 块且动态模块尚未启用，nginx postinst 执行 nginx -t 会失败并导致 dpkg 死锁。
    // 安装前先临时用注释占位，待两个包均配置完成后再还原并重载。
    const script = [
      "set -eu",
      "STREAM_CONF=/etc/nginx/hnc-stream.conf",
      "STREAM_BAK=/etc/nginx/hnc-stream.conf.hnc-install-bak",
      'if [ -f "$STREAM_CONF" ] && ! ls /etc/nginx/modules-enabled/*stream*.conf >/dev/null 2>&1; then',
      '  cp -a "$STREAM_CONF" "$STREAM_BAK"',
      '  printf "# Temporarily paused during nginx + libnginx-mod-stream installation\\n" > "$STREAM_CONF"',
      "fi",
      "DEBIAN_FRONTEND=noninteractive apt-get update",
      `DEBIAN_FRONTEND=noninteractive apt-get install -y ${pkgs}`,
      'if [ -f "$STREAM_BAK" ]; then',
      '  mv "$STREAM_BAK" "$STREAM_CONF"',
      "  nginx -t",
      "  if systemctl is-active --quiet nginx.service 2>/dev/null; then systemctl reload nginx.service; else systemctl restart nginx.service; fi",
      "fi",
    ].join("\n");
    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  readonly meta: SoftwareMetadata = {
    id: "nginx",
    name: "Nginx",
    description: "高性能反向代理、HTTP/HTTPS 网关与负载均衡服务",
    category: "web",
    installMethod: "apt",
    serviceName: "nginx.service",
    homepage: "https://nginx.org",
  };

  override async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const base = await super.getStatus(ctx);
    if (!base.installed) {
      return base;
    }

    const [probeRes, runtimeMeta] = await Promise.all([
      ctx.runCommand(
        [
          'BIN=$(command -v nginx 2>/dev/null || echo "")',
          'echo "BIN=$BIN"',
          'if [ -f /etc/nginx/nginx.conf ]; then echo "CONF=/etc/nginx/nginx.conf"; fi',
          "SITES_EN=$(find /etc/nginx/sites-enabled -maxdepth 1 \\( -type f -o -type l \\) 2>/dev/null | wc -l)",
          'CONF_D=$(find /etc/nginx/conf.d -maxdepth 1 -name "*.conf" 2>/dev/null | wc -l)',
          'echo "SITES=$((SITES_EN + CONF_D))"',
          'if [ "$(id -u)" = "0" ]; then nginx -t >/dev/null 2>&1 && echo "CONF_OK=1" || echo "CONF_OK=0"; elif sudo -n true 2>/dev/null; then sudo -n nginx -t >/dev/null 2>&1 && echo "CONF_OK=1" || echo "CONF_OK=0"; else echo "CONF_OK=unknown"; fi',
          "PORTS=$(ss -ltnp 2>/dev/null | grep -i nginx | awk '{print $4}' | sed 's/.*://' | sort -un | paste -sd \", \" -)",
          'echo "PORTS=$PORTS"',
        ].join("\n"),
      ),
      querySystemdRuntimeMeta(ctx, "nginx.service"),
    ]);

    const details: SoftwareDetailField[] = [];
    let bin = "";
    let conf = "";
    let sites = "";
    let confOk = "";
    let ports = "";

    for (const line of probeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("BIN=")) bin = line.slice(4).trim();
      else if (line.startsWith("CONF=")) conf = line.slice(5).trim();
      else if (line.startsWith("SITES=")) sites = line.slice(6).trim();
      else if (line.startsWith("CONF_OK=")) confOk = line.slice(8).trim();
      else if (line.startsWith("PORTS=")) ports = line.slice(6).trim();
    }

    if (bin) details.push({ label: "二进制路径", value: bin, mono: true, group: "config" });
    if (conf) details.push({ label: "主配置文件", value: conf, mono: true, group: "config" });
    if (sites) details.push({ label: "站点 / 扩展配置数", value: `${sites} 个`, group: "config" });
    if (confOk === "1" || confOk === "0") {
      details.push({
        label: "配置语法校验 (nginx -t)",
        value: confOk === "1" ? "通过" : "存在语法错误",
        group: "config",
      });
    }
    if (ports) details.push({ label: "监听端口", value: ports, mono: true, group: "runtime" });
    if (runtimeMeta.mainPid) {
      details.push({
        label: "主进程 PID",
        value: runtimeMeta.mainPid,
        mono: true,
        group: "runtime",
      });
    }
    if (runtimeMeta.memoryBytes !== undefined) {
      details.push({
        label: "内存占用",
        value: formatBytes(runtimeMeta.memoryBytes),
        mono: true,
        group: "runtime",
      });
    }
    if (runtimeMeta.activeSince) {
      details.push({ label: "启动时间", value: runtimeMeta.activeSince, group: "runtime" });
    }
    if (runtimeMeta.unitFilePath) {
      details.push({
        label: "服务单元文件",
        value: runtimeMeta.unitFilePath,
        mono: true,
        group: "config",
      });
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
        id: "nginx-test",
        label: "校验配置语法",
        kind: "command",
        commandHint: "nginx -t",
      },
      {
        id: "nginx-reload",
        label: "平滑重载配置",
        kind: "command",
        commandHint: "nginx -s reload",
      },
    ];
  }

  override async executeExtraAction(
    ctx: HostExecutionContext,
    extraActionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    if (extraActionId === "nginx-test") {
      onChunk("$ nginx -t\n");
      return ctx.streamCommand(runAsRootScript("nginx -t"), onChunk, signal);
    }
    if (extraActionId === "nginx-reload") {
      onChunk("$ nginx -t && nginx -s reload\n");
      return ctx.streamCommand(runAsRootScript("nginx -t && nginx -s reload"), onChunk, signal);
    }
    return super.executeExtraAction(ctx, extraActionId, onChunk, signal);
  }
}
