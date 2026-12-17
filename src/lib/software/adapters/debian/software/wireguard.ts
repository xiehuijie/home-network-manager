import type { SoftwareStatusProbeResult } from "../../../base";
import type {
  HostExecutionContext,
  SoftwareDetailField,
  SoftwareExtraAction,
  SoftwareMetadata,
  SoftwareServiceStatus,
  StreamActionResult,
} from "../../../types";
import { DebianAptSoftware } from "../apt-software";
import {
  formatBytes,
  normalizeActiveState,
  normalizeEnabledState,
  queryAptPackageStatus,
  querySystemdRuntimeMeta,
  runAsRootScript,
} from "../helpers";

/**
 * WireGuard 软件实现：
 * 通过 APT 管理 wireguard / wireguard-tools，并探测活跃隧道接口、监听端口、Peer 数量、流量及配置文件。
 */
export class WireGuardSoftware extends DebianAptSoftware {
  readonly aptPackage = "wireguard-tools";

  protected override get aptPackages(): string[] {
    return ["wireguard", "wireguard-tools", "iptables"];
  }

  readonly meta: SoftwareMetadata = {
    id: "wireguard",
    name: "WireGuard",
    description: "现代高性能内核级 VPN 隧道工具与 wg-quick 服务",
    category: "network",
    installMethod: "apt",
    homepage: "https://www.wireguard.com",
  };

  override async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const [aptStatus, runtimeRes] = await Promise.all([
      queryAptPackageStatus(ctx, this.aptPackage),
      ctx.runCommand(
        [
          'if command -v wg >/dev/null 2>&1; then echo "HAS_WG=1"; echo "WG_BIN=$(command -v wg)"; else echo "HAS_WG=0"; fi',
          'WG_CMD=""',
          'if [ "$(id -u)" = "0" ]; then WG_CMD="wg"; elif sudo -n true 2>/dev/null; then WG_CMD="sudo -n wg"; fi',
          'IFACES=$(if [ -n "$WG_CMD" ]; then $WG_CMD show interfaces 2>/dev/null; else ip -o link show type wireguard 2>/dev/null | awk -F": " \'{print $2}\'; fi)',
          'echo "IFACES=$IFACES"',
          'FIRST_IFACE=$(printf "%s" "$IFACES" | awk \'{print $1}\')',
          'if [ -n "$FIRST_IFACE" ]; then',
          '  ADDRS=$(ip -o addr show dev "$FIRST_IFACE" 2>/dev/null | awk \'{print $4}\' | paste -sd ", " -)',
          '  echo "IFACE_ADDRS=$ADDRS"',
          '  if [ -n "$WG_CMD" ]; then',
          '    LISTEN_PORT=$($WG_CMD show "$FIRST_IFACE" listen-port 2>/dev/null | head -n1)',
          '    PEERS=$($WG_CMD show "$FIRST_IFACE" peers 2>/dev/null | grep -c . || true)',
          '    RX_TX=$($WG_CMD show "$FIRST_IFACE" transfer 2>/dev/null | awk \'{rx+=$2; tx+=$3} END {printf "%d %d", rx+0, tx+0}\')',
          '    echo "LISTEN_PORT=$LISTEN_PORT"',
          '    echo "PEERS=$PEERS"',
          '    echo "RX_TX=$RX_TX"',
          "  fi",
          "fi",
          'CONFS=$(if [ "$(id -u)" = "0" ]; then ls -1 /etc/wireguard/*.conf 2>/dev/null; elif sudo -n true 2>/dev/null; then sudo -n ls -1 /etc/wireguard/*.conf 2>/dev/null; fi | paste -sd ", " -)',
          'echo "CONFS=$CONFS"',
          "if command -v systemctl >/dev/null 2>&1; then",
          "  WG_UNIT=$(LC_ALL=C systemctl list-units \"wg-quick@*.service\" --all --no-legend 2>/dev/null | awk '{print $1}' | head -n1)",
          '  if [ -z "$WG_UNIT" ]; then',
          "    WG_UNIT=$(LC_ALL=C systemctl list-unit-files \"wg-quick@*.service\" --no-legend 2>/dev/null | awk '{print $1}' | head -n1)",
          "  fi",
          '  if [ -n "$WG_UNIT" ] && [ "$WG_UNIT" != "wg-quick@.service" ]; then',
          '    ACTIVE=$(LC_ALL=C systemctl is-active "$WG_UNIT" 2>/dev/null | head -n1)',
          '    ENABLED=$(LC_ALL=C systemctl is-enabled "$WG_UNIT" 2>/dev/null | head -n1)',
          '    echo "UNIT=$WG_UNIT"',
          '    echo "ACTIVE=$ACTIVE"',
          '    echo "ENABLED=$ENABLED"',
          "  fi",
          "fi",
        ].join("\n"),
      ),
    ]);

    let hasWg = false;
    let wgBin = "";
    let ifaces: string[] = [];
    let ifaceAddrs = "";
    let listenPort = "";
    let peers = "";
    let rxBytes: number | null = null;
    let txBytes: number | null = null;
    let confs = "";
    let unit: string | undefined;
    let active: SoftwareServiceStatus["active"] = "none";
    let enabled: SoftwareServiceStatus["enabled"] = "none";

    for (const line of runtimeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("HAS_WG=")) hasWg = line.slice(7).trim() === "1";
      else if (line.startsWith("WG_BIN=")) wgBin = line.slice(7).trim();
      else if (line.startsWith("IFACES=")) {
        ifaces = line.slice(7).trim().split(/\s+/).filter(Boolean);
      } else if (line.startsWith("IFACE_ADDRS=")) ifaceAddrs = line.slice(12).trim();
      else if (line.startsWith("LISTEN_PORT=")) listenPort = line.slice(12).trim();
      else if (line.startsWith("PEERS=")) peers = line.slice(6).trim();
      else if (line.startsWith("RX_TX=")) {
        const [rxRaw, txRaw] = line.slice(6).trim().split(/\s+/);
        if (rxRaw && txRaw && /^\d+$/.test(rxRaw) && /^\d+$/.test(txRaw)) {
          rxBytes = Number(rxRaw);
          txBytes = Number(txRaw);
        }
      } else if (line.startsWith("CONFS=")) confs = line.slice(6).trim();
      else if (line.startsWith("UNIT=")) unit = line.slice(5).trim() || undefined;
      else if (line.startsWith("ACTIVE=")) active = normalizeActiveState(line.slice(7));
      else if (line.startsWith("ENABLED=")) enabled = normalizeEnabledState(line.slice(8));
    }

    // 若未配置 wg-quick@ 单元但存在活跃的 wireguard 网卡，也视为运行中
    if (active === "none" && ifaces.length > 0) {
      active = "active";
    }

    const installed = aptStatus.installed || hasWg;
    const details: SoftwareDetailField[] = [];

    if (installed) {
      details.push({
        label: "活跃隧道接口",
        value: ifaces.length > 0 ? ifaces.join(", ") : "无活跃接口",
        mono: ifaces.length > 0,
        group: "runtime",
      });
      if (ifaceAddrs) {
        details.push({ label: "隧道地址", value: ifaceAddrs, mono: true, group: "runtime" });
      }
      if (listenPort) {
        details.push({ label: "UDP 监听端口", value: listenPort, mono: true, group: "runtime" });
      }
      if (peers) {
        details.push({
          label: "已配置 Peer 数",
          value: `${peers} 个`,
          mono: true,
          group: "runtime",
        });
      }
      if (rxBytes !== null && txBytes !== null) {
        details.push({
          label: "累计隧道流量",
          value: `↓ ${formatBytes(rxBytes)} / ↑ ${formatBytes(txBytes)}`,
          mono: true,
          group: "runtime",
        });
      }
      if (unit) {
        const runtimeMeta = await querySystemdRuntimeMeta(ctx, unit);
        details.push({ label: "Systemd 单元", value: unit, mono: true, group: "config" });
        if (runtimeMeta.activeSince) {
          details.push({ label: "启动时间", value: runtimeMeta.activeSince, group: "runtime" });
        }
      }
      if (confs) {
        details.push({ label: "隧道配置文件", value: confs, mono: true, group: "config" });
      }
      if (wgBin) {
        details.push({ label: "命令行路径", value: wgBin, mono: true, group: "config" });
      }
    }

    return {
      installed,
      installedVersion: aptStatus.installedVersion,
      latestVersion: aptStatus.candidateVersion,
      upgradable: aptStatus.upgradable,
      service: { unit, active, enabled },
      details,
    };
  }

  override async uninstall(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    onChunk(
      "$ 停止并禁用全部 WireGuard 隧道服务、清理残留网卡与配置，然后卸载 wireguard / wireguard-tools\n",
    );
    const script = [
      'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
      "if command -v systemctl >/dev/null 2>&1; then",
      "  UNITS=$(LC_ALL=C systemctl list-units \"wg-quick@*.service\" --all --no-legend 2>/dev/null | awk '{print $1}'; LC_ALL=C systemctl list-unit-files \"wg-quick@*.service\" --no-legend 2>/dev/null | awk '{print $1}')",
      '  for u in $(printf "%s\n" "$UNITS" | sort -u); do',
      '    if [ -n "$u" ] && [ "$u" != "wg-quick@.service" ]; then',
      '      echo "[wireguard] 停止并禁用服务: $u"',
      '      systemctl disable --now "$u" 2>/dev/null || true',
      "    fi",
      "  done",
      "fi",
      "IFACES=$(ip -o link show type wireguard 2>/dev/null | awk -F\": \" '{print $2}' | cut -d@ -f1)",
      "for iface in $IFACES; do",
      '  if [ -n "$iface" ]; then',
      '    echo "[wireguard] 清理残留隧道接口: $iface"',
      '    wg-quick down "$iface" 2>/dev/null || true',
      '    ip link delete dev "$iface" 2>/dev/null || true',
      "  fi",
      "done",
      "if [ -d /etc/wireguard ]; then",
      '  echo "[wireguard] 清理配置目录: /etc/wireguard/*.conf"',
      "  rm -f /etc/wireguard/*.conf",
      "fi",
      "rm -f /etc/sysctl.d/99-home-network-mesh.conf",
      "systemctl daemon-reload 2>/dev/null || true",
      // 仅卸载 wireguard / wireguard-tools，保留 iptables 以免影响 Fail2ban / Mihomo 等其他服务
      "DEBIAN_FRONTEND=noninteractive apt-get purge -y wireguard wireguard-tools",
      "DEBIAN_FRONTEND=noninteractive apt-get autoremove -y || true",
    ].join("\n");
    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  override getExtraActions(probe: SoftwareStatusProbeResult): SoftwareExtraAction[] {
    const actions = super.getExtraActions(probe);
    if (!probe.installed) return actions;
    return [
      ...actions,
      {
        id: "wg-show",
        label: "查看隧道握手状态",
        kind: "command",
        commandHint: "wg show",
      },
    ];
  }

  override async executeExtraAction(
    ctx: HostExecutionContext,
    extraActionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    if (extraActionId === "wg-show") {
      onChunk("$ wg show\n");
      return ctx.streamCommand(runAsRootScript("wg show"), onChunk, signal);
    }
    return super.executeExtraAction(ctx, extraActionId, onChunk, signal);
  }
}
