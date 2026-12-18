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

export class Fail2banSoftware extends DebianAptSoftware {
  readonly aptPackage = "fail2ban";

  readonly meta: SoftwareMetadata = {
    id: "fail2ban",
    name: "Fail2ban",
    description: "基于日志分析的入侵防护与 SSH 暴力破解自动封禁服务",
    category: "security",
    installMethod: "apt",
    serviceName: "fail2ban.service",
    homepage: "https://github.com/fail2ban/fail2ban",
  };

  override async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const base = await super.getStatus(ctx);
    if (!base.installed) {
      return base;
    }

    const [probeRes, runtimeMeta] = await Promise.all([
      ctx.runCommand(
        [
          'BIN=$(command -v fail2ban-client 2>/dev/null || echo "")',
          'echo "BIN=$BIN"',
          'if [ -d /etc/fail2ban ]; then echo "CONF_DIR=/etc/fail2ban"; fi',
          'F2B_RUN=""',
          'if [ "$(id -u)" = "0" ]; then F2B_RUN="fail2ban-client"; elif sudo -n true 2>/dev/null; then F2B_RUN="sudo -n fail2ban-client"; fi',
          'if [ -n "$F2B_RUN" ]; then',
          '  JAILS=$($F2B_RUN status 2>/dev/null | sed -n "s/.*Jail list:[[:space:]]*//p" | tr -d "\\r")',
          '  echo "JAILS=$JAILS"',
          "  CUR_TOTAL=0",
          "  ALL_TOTAL=0",
          '  for j in $(printf "%s" "$JAILS" | tr "," " "); do',
          '    [ -z "$j" ] && continue',
          '    ST=$($F2B_RUN status "$j" 2>/dev/null)',
          '    C=$(printf "%s\\n" "$ST" | awk -F: \'/Currently banned:/ {gsub(/[^0-9]/, "", $2); print $2}\' | head -n1)',
          '    T=$(printf "%s\\n" "$ST" | awk -F: \'/Total banned:/ {gsub(/[^0-9]/, "", $2); print $2}\' | head -n1)',
          "    CUR_TOTAL=$((CUR_TOTAL + ${C:-0}))",
          "    ALL_TOTAL=$((ALL_TOTAL + ${T:-0}))",
          "  done",
          '  echo "CUR_BANNED=$CUR_TOTAL"',
          '  echo "TOTAL_BANNED=$ALL_TOTAL"',
          "fi",
        ].join("\n"),
      ),
      querySystemdRuntimeMeta(ctx, "fail2ban.service"),
    ]);

    const details: SoftwareDetailField[] = [];
    let bin = "";
    let confDir = "";
    let jails = "";
    let curBanned = "";
    let totalBanned = "";

    for (const line of probeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("BIN=")) bin = line.slice(4).trim();
      else if (line.startsWith("CONF_DIR=")) confDir = line.slice(9).trim();
      else if (line.startsWith("JAILS=")) jails = line.slice(6).trim();
      else if (line.startsWith("CUR_BANNED=")) curBanned = line.slice(11).trim();
      else if (line.startsWith("TOTAL_BANNED=")) totalBanned = line.slice(13).trim();
    }

    if (jails) {
      details.push({ label: "活跃防护规则 (Jails)", value: jails, mono: true, group: "runtime" });
    }
    if (curBanned !== "") {
      details.push({
        label: "当前封禁 IP 数",
        value: `${curBanned} 个`,
        mono: true,
        group: "runtime",
      });
    }
    if (totalBanned !== "") {
      details.push({
        label: "累计封禁次数",
        value: `${totalBanned} 次`,
        mono: true,
        group: "runtime",
      });
    }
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
    if (bin) details.push({ label: "客户端路径", value: bin, mono: true, group: "config" });
    if (confDir) details.push({ label: "配置目录", value: confDir, mono: true, group: "config" });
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
        id: "fail2ban-panel",
        label: "打开 Fail2ban 管理面板",
        kind: "native-panel",
        panelId: "fail2ban",
        tone: "primary",
      },
      {
        id: "fail2ban-status",
        label: "查看防护 Jail 状态",
        kind: "command",
        commandHint: "fail2ban-client status",
      },
    ];
  }

  override async executeExtraAction(
    ctx: HostExecutionContext,
    extraActionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    if (extraActionId === "fail2ban-status") {
      onChunk("$ fail2ban-client status\n");
      return ctx.streamCommand(
        runAsRootScript(
          'fail2ban-client status && for j in $(fail2ban-client status 2>/dev/null | sed -n "s/.*Jail list:[[:space:]]*//p" | tr "," " "); do echo ""; echo "=== Jail: $j ==="; fail2ban-client status "$j"; done',
        ),
        onChunk,
        signal,
      );
    }
    return super.executeExtraAction(ctx, extraActionId, onChunk, signal);
  }
}
