import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { stringify as stringifyYaml } from "yaml";

import { isValidIp, isValidIpv4, isValidIpv4Cidr } from "../net/ip";
import { connectSshHost, execSshCommand } from "../ssh/client";
import { primarySshEndpoint, suggestEndpointScope } from "../ssh/endpoints";
import { sshConnectionPool } from "../ssh/connection-pool";
import { sshExecutor } from "../ssh/executor";
import { shellQuote } from "../ssh/shell";
import { getSshHostRecord, updateSshHostEndpointAddress } from "../ssh/store";
import type { SshHostRecord } from "../ssh/types";

import type {
  HostNetworkSnapshot,
  NetworkInterfaceAddress,
  NetworkInterfaceChangeInput,
  NetworkInterfaceInfo,
  NetworkManagerBackend,
  NetworkSafeApplyInput,
  NetworkSafeApplyResult,
} from "./types";

const IFACE_NAME_REGEX = /^[a-zA-Z0-9._:@-]+$/;

type IpAddrJson = {
  ifname?: string;
  operstate?: string;
  address?: string;
  mtu?: number;
  flags?: string[];
  link_type?: string;
  addr_info?: Array<{
    family?: string;
    local?: string;
    prefixlen?: number;
    scope?: string;
  }>;
};

export function parseResolvConfNameservers(raw: string): string[] {
  const dns: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*nameserver\s+(\S+)/.exec(line);
    if (m && isValidIp(m[1])) {
      if (!dns.includes(m[1])) dns.push(m[1]);
    }
  }
  return dns;
}

export function detectIfupdownMethod(
  interfacesFileRaw: string,
  ifaceName: string,
): "dhcp" | "static" | "manual" | "unknown" {
  const escaped = ifaceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^\\s*iface\\s+${escaped}\\s+inet\\s+(dhcp|static|manual)\\b`, "m");
  const m = re.exec(interfacesFileRaw);
  if (!m) return "unknown";
  return m[1] as "dhcp" | "static" | "manual";
}

export function parseHostNetworkSnapshot(stdout: string): HostNetworkSnapshot {
  const extract = (name: string) => {
    const regex = new RegExp(`___${name}_BEGIN___\\r?\\n([\\s\\S]*?)___${name}_END___`);
    return regex.exec(stdout)?.[1] ?? "";
  };

  const backendLine = extract("BACKEND").trim();
  const [rawBackend, ...detailParts] = backendLine.split("|");
  const backend: NetworkManagerBackend =
    rawBackend === "netplan" ||
    rawBackend === "networkmanager" ||
    rawBackend === "systemd-networkd" ||
    rawBackend === "ifupdown"
      ? rawBackend
      : "unknown";
  const backendDetail = detailParts.join("|").trim() || backend;

  const resolvConfRaw = extract("RESOLV");
  const globalDns = parseResolvConfNameservers(resolvConfRaw);

  const defRouteRaw = extract("DEFROUTE").trim();
  const gwMatch = /\bvia\s+(\S+)/.exec(defRouteRaw);
  const devMatch = /\bdev\s+(\S+)/.exec(defRouteRaw);
  const defaultGateway = gwMatch?.[1];
  const defaultInterface = devMatch?.[1];

  const ifupdownRaw = extract("IFUPDOWN");
  const ipAddrRaw = extract("IPADDR").trim();

  const interfaces: NetworkInterfaceInfo[] = [];
  try {
    const parsed = JSON.parse(ipAddrRaw) as IpAddrJson[];
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const name = item.ifname ?? "";
        if (!name) continue;
        const isLoopback = name === "lo" || (item.flags?.includes("LOOPBACK") ?? false);
        const isVirtual =
          isLoopback ||
          /^(docker|br-|veth|wg|Meta|mihomo|tun|tap|virbr|tailscale|podman)/i.test(name);

        const addresses: NetworkInterfaceAddress[] = [];
        for (const a of item.addr_info ?? []) {
          if (
            (a.family === "inet" || a.family === "inet6") &&
            a.local &&
            a.prefixlen !== undefined
          ) {
            addresses.push({
              family: a.family === "inet" ? "ipv4" : "ipv6",
              address: a.local,
              prefixLen: a.prefixlen,
              scope: a.scope,
            });
          }
        }

        let ipv4Method: NetworkInterfaceInfo["ipv4Method"] = "unknown";
        if (backend === "ifupdown") {
          ipv4Method = detectIfupdownMethod(ifupdownRaw, name);
        }

        interfaces.push({
          name,
          operstate: item.operstate ?? "UNKNOWN",
          mac: item.address,
          mtu: item.mtu,
          isLoopback,
          isVirtual,
          addresses,
          ipv4Method,
          ipv4Gateway: name === defaultInterface ? defaultGateway : undefined,
          dnsServers: globalDns,
        });
      }
    }
  } catch {
    // ignore malformed json
  }

  return {
    backend,
    backendDetail,
    interfaces,
    globalDns,
    resolvConfRaw,
    defaultGateway,
    defaultInterface,
  };
}

export async function getHostNetworkSnapshot(hostId: string): Promise<HostNetworkSnapshot> {
  const script = [
    "echo '___BACKEND_BEGIN___'",
    "if command -v netplan >/dev/null 2>&1 && ls /etc/netplan/*.yaml /etc/netplan/*.yml >/dev/null 2>&1; then",
    "  echo 'netplan|Netplan (/etc/netplan)'",
    "elif command -v nmcli >/dev/null 2>&1 && systemctl is-active --quiet NetworkManager 2>/dev/null; then",
    "  echo 'networkmanager|NetworkManager (nmcli)'",
    "elif systemctl is-active --quiet systemd-networkd 2>/dev/null; then",
    "  echo 'systemd-networkd|systemd-networkd (/etc/systemd/network)'",
    "elif [ -f /etc/network/interfaces ]; then",
    "  echo 'ifupdown|ifupdown (/etc/network/interfaces)'",
    "else",
    "  echo 'unknown|未识别的网络管理器'",
    "fi",
    "echo '___BACKEND_END___'",
    "echo '___IPADDR_BEGIN___'",
    "ip -j addr show 2>/dev/null || echo '[]'",
    "echo '___IPADDR_END___'",
    "echo '___DEFROUTE_BEGIN___'",
    "ip -4 route show default 2>/dev/null | head -n 1 || true",
    "echo '___DEFROUTE_END___'",
    "echo '___RESOLV_BEGIN___'",
    "cat /etc/resolv.conf 2>/dev/null || true",
    "echo '___RESOLV_END___'",
    "echo '___IFUPDOWN_BEGIN___'",
    "cat /etc/network/interfaces /etc/network/interfaces.d/* 2>/dev/null || true",
    "echo '___IFUPDOWN_END___'",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    skipProxy: true,
    meta: {
      category: "host",
      reason: "读取主机网卡与 DNS 配置",
      metadata: { action: "网络配置查询" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.includes("___BACKEND_BEGIN___")) {
    throw new Error(res.stderr.trim() || "读取网络配置失败。");
  }

  return parseHostNetworkSnapshot(res.stdout);
}

function validateNetworkChange(change: NetworkInterfaceChangeInput): void {
  if (!IFACE_NAME_REGEX.test(change.interfaceName)) {
    throw new Error(`无效的网卡名: ${change.interfaceName}`);
  }
  if (change.method === "static") {
    if (!change.ipv4Cidr || !isValidIpv4Cidr(change.ipv4Cidr.trim())) {
      throw new Error("静态 IPv4 地址格式必须为 CIDR，例如 192.168.10.10/24。");
    }
    if (change.ipv4Gateway?.trim() && !isValidIpv4(change.ipv4Gateway.trim())) {
      throw new Error(`无效的 IPv4 网关地址: ${change.ipv4Gateway}`);
    }
  }
  for (const dns of change.dnsServers ?? []) {
    if (dns.trim() && !isValidIp(dns.trim())) {
      throw new Error(`无效的 DNS 地址: ${dns}`);
    }
  }
}

function buildApplyAndRollbackScripts(
  backend: NetworkManagerBackend,
  txId: string,
  change: NetworkInterfaceChangeInput | undefined,
  globalDns: string[] | undefined,
): { backupScript: string; applyScript: string; rollbackScript: string } {
  const dir = `/tmp/hnc-net-tx-${txId}`;
  const cleanGlobalDns = (globalDns ?? []).map((d) => d.trim()).filter(Boolean);
  for (const d of cleanGlobalDns) {
    if (!isValidIp(d)) {
      throw new Error(`无效的全局 DNS 地址: ${d}`);
    }
  }

  const dnsWriteLines =
    cleanGlobalDns.length > 0
      ? [
          'cp -a /etc/resolv.conf "$TX_DIR/resolv.conf.bak" 2>/dev/null || true',
          "{",
          "  echo '# Managed by Home Network Console'",
          ...cleanGlobalDns.map((d) => `  echo 'nameserver ${d}'`),
          "} > /etc/resolv.conf",
        ]
      : [];

  const dnsRollbackLines =
    cleanGlobalDns.length > 0
      ? [
          '[ -f "$TX_DIR/resolv.conf.bak" ] && cp -a "$TX_DIR/resolv.conf.bak" /etc/resolv.conf || true',
        ]
      : [];

  if (!change) {
    return {
      backupScript: `mkdir -p ${dir}`,
      applyScript: [`TX_DIR=${dir}`, ...dnsWriteLines].join("\n"),
      rollbackScript: [`TX_DIR=${dir}`, ...dnsRollbackLines].join("\n"),
    };
  }

  validateNetworkChange(change);
  const iface = change.interfaceName.trim();
  const effectiveDns =
    change.dnsServers && change.dnsServers.length > 0
      ? change.dnsServers.map((d) => d.trim()).filter(Boolean)
      : cleanGlobalDns;

  if (backend === "ifupdown") {
    const snippetLines: string[] = [
      "# Managed by Home Network Console",
      `auto ${iface}`,
      `iface ${iface} inet ${change.method}`,
    ];
    if (change.method === "static" && change.ipv4Cidr) {
      snippetLines.push(`    address ${change.ipv4Cidr.trim()}`);
      if (change.ipv4Gateway?.trim()) {
        snippetLines.push(`    gateway ${change.ipv4Gateway.trim()}`);
      }
      if (effectiveDns.length > 0) {
        snippetLines.push(`    dns-nameservers ${effectiveDns.join(" ")}`);
      }
    }
    const b64Snippet = Buffer.from(`${snippetLines.join("\n")}\n`, "utf8").toString("base64");

    const backupScript = [
      `TX_DIR=${dir}`,
      'mkdir -p "$TX_DIR"',
      'cp -a /etc/network/interfaces "$TX_DIR/interfaces.bak" 2>/dev/null || true',
      'mkdir -p "$TX_DIR/interfaces.d"',
      'cp -a /etc/network/interfaces.d/. "$TX_DIR/interfaces.d/" 2>/dev/null || true',
      'cp -a /etc/resolv.conf "$TX_DIR/resolv.conf.bak" 2>/dev/null || true',
    ].join("\n");

    const applyScript = [
      `TX_DIR=${dir}`,
      "mkdir -p /etc/network/interfaces.d",
      "if ! grep -qE '^source[[:space:]]+/etc/network/interfaces\\.d/\\*' /etc/network/interfaces 2>/dev/null; then",
      "  printf '\\nsource /etc/network/interfaces.d/*\\n' >> /etc/network/interfaces",
      "fi",
      // 注释掉主 interfaces 文件中针对该网卡的原有段，防止冲突
      `awk -v dev=${shellQuote(iface)} 'BEGIN{skip=0} /^(auto|allow-hotplug)[[:space:]]+/ { if ($2==dev) { print "# " $0; next } } /^iface[[:space:]]+/ { if ($2==dev && $3=="inet") { skip=1; print "# " $0; next } else { skip=0 } } skip && /^[[:space:]]+/ { print "# " $0; next } { skip=0; print }' /etc/network/interfaces > /etc/network/interfaces.hnc.tmp`,
      "mv /etc/network/interfaces.hnc.tmp /etc/network/interfaces",
      `printf '%s' '${b64Snippet}' | base64 -d > "/etc/network/interfaces.d/99-hnc-${iface}.cfg"`,
      ...dnsWriteLines,
      "systemctl restart networking 2>/dev/null || (ifdown " +
        shellQuote(iface) +
        " 2>/dev/null || true; ifup " +
        shellQuote(iface) +
        ")",
    ].join("\n");

    const rollbackScript = [
      `TX_DIR=${dir}`,
      '[ -f "$TX_DIR/interfaces.bak" ] && cp -a "$TX_DIR/interfaces.bak" /etc/network/interfaces || true',
      `rm -f "/etc/network/interfaces.d/99-hnc-${iface}.cfg"`,
      '[ -d "$TX_DIR/interfaces.d" ] && cp -a "$TX_DIR/interfaces.d/." /etc/network/interfaces.d/ 2>/dev/null || true',
      ...dnsRollbackLines,
      "systemctl restart networking 2>/dev/null || true",
    ].join("\n");

    return { backupScript, applyScript, rollbackScript };
  }

  if (backend === "systemd-networkd") {
    const unitLines: string[] = [
      "# Managed by Home Network Console",
      "[Match]",
      `Name=${iface}`,
      "",
      "[Network]",
    ];
    if (change.method === "dhcp") {
      unitLines.push("DHCP=yes");
    } else if (change.ipv4Cidr) {
      unitLines.push("DHCP=no");
      unitLines.push(`Address=${change.ipv4Cidr.trim()}`);
      if (change.ipv4Gateway?.trim()) {
        unitLines.push(`Gateway=${change.ipv4Gateway.trim()}`);
      }
      for (const d of effectiveDns) {
        unitLines.push(`DNS=${d}`);
      }
    }
    const b64Unit = Buffer.from(`${unitLines.join("\n")}\n`, "utf8").toString("base64");

    return {
      backupScript: [
        `TX_DIR=${dir}`,
        'mkdir -p "$TX_DIR/network"',
        'cp -a /etc/systemd/network/. "$TX_DIR/network/" 2>/dev/null || true',
        'cp -a /etc/resolv.conf "$TX_DIR/resolv.conf.bak" 2>/dev/null || true',
      ].join("\n"),
      applyScript: [
        `TX_DIR=${dir}`,
        "mkdir -p /etc/systemd/network",
        `printf '%s' '${b64Unit}' | base64 -d > "/etc/systemd/network/10-hnc-${iface}.network"`,
        ...dnsWriteLines,
        "networkctl reload 2>/dev/null || systemctl restart systemd-networkd",
      ].join("\n"),
      rollbackScript: [
        `TX_DIR=${dir}`,
        `rm -f "/etc/systemd/network/10-hnc-${iface}.network"`,
        '[ -d "$TX_DIR/network" ] && cp -a "$TX_DIR/network/." /etc/systemd/network/ 2>/dev/null || true',
        ...dnsRollbackLines,
        "networkctl reload 2>/dev/null || systemctl restart systemd-networkd || true",
      ].join("\n"),
    };
  }

  if (backend === "netplan") {
    const ifaceCfg: Record<string, unknown> =
      change.method === "dhcp"
        ? { dhcp4: true }
        : {
            dhcp4: false,
            ...(change.ipv4Cidr ? { addresses: [change.ipv4Cidr.trim()] } : {}),
            ...(change.ipv4Gateway?.trim()
              ? { routes: [{ to: "default", via: change.ipv4Gateway.trim() }] }
              : {}),
            ...(effectiveDns.length > 0 ? { nameservers: { addresses: effectiveDns } } : {}),
          };
    const netplanYaml = `# Managed by Home Network Console\n${stringifyYaml({
      network: {
        version: 2,
        ethernets: {
          [iface]: ifaceCfg,
        },
      },
    })}`;
    const b64Yaml = Buffer.from(netplanYaml, "utf8").toString("base64");

    return {
      backupScript: [
        `TX_DIR=${dir}`,
        'mkdir -p "$TX_DIR/netplan"',
        'cp -a /etc/netplan/. "$TX_DIR/netplan/" 2>/dev/null || true',
        'cp -a /etc/resolv.conf "$TX_DIR/resolv.conf.bak" 2>/dev/null || true',
      ].join("\n"),
      applyScript: [
        `TX_DIR=${dir}`,
        `printf '%s' '${b64Yaml}' | base64 -d > "/etc/netplan/99-hnc-${iface}.yaml"`,
        `chmod 600 "/etc/netplan/99-hnc-${iface}.yaml"`,
        ...dnsWriteLines,
        "netplan apply",
      ].join("\n"),
      rollbackScript: [
        `TX_DIR=${dir}`,
        `rm -f "/etc/netplan/99-hnc-${iface}.yaml"`,
        '[ -d "$TX_DIR/netplan" ] && cp -a "$TX_DIR/netplan/." /etc/netplan/ 2>/dev/null || true',
        ...dnsRollbackLines,
        "netplan apply 2>/dev/null || true",
      ].join("\n"),
    };
  }

  if (backend === "networkmanager") {
    const qIf = shellQuote(iface);
    const applyNm =
      change.method === "dhcp"
        ? `nmcli con mod "$CON_NAME" ipv4.method auto ipv4.addresses "" ipv4.gateway "" ipv4.dns "${effectiveDns.join(" ")}"`
        : `nmcli con mod "$CON_NAME" ipv4.method manual ipv4.addresses ${shellQuote(change.ipv4Cidr!.trim())} ipv4.gateway ${shellQuote(change.ipv4Gateway?.trim() ?? "")} ipv4.dns ${shellQuote(effectiveDns.join(" "))}`;

    return {
      backupScript: [
        `TX_DIR=${dir}`,
        'mkdir -p "$TX_DIR/nm"',
        'cp -a /etc/NetworkManager/system-connections/. "$TX_DIR/nm/" 2>/dev/null || true',
        'cp -a /etc/resolv.conf "$TX_DIR/resolv.conf.bak" 2>/dev/null || true',
      ].join("\n"),
      applyScript: [
        `TX_DIR=${dir}`,
        `CON_NAME=$(nmcli -t -f NAME,DEVICE con show --active | awk -F: -v d=${qIf} '$2==d {print $1; exit}')`,
        `[ -z "$CON_NAME" ] && CON_NAME=$(nmcli -t -f NAME,DEVICE con show | awk -F: -v d=${qIf} '$2==d {print $1; exit}')`,
        "if [ -z \"$CON_NAME\" ]; then echo '未找到对应的 NetworkManager 连接配置' >&2; exit 1; fi",
        applyNm,
        'nmcli con up "$CON_NAME"',
        ...dnsWriteLines,
      ].join("\n"),
      rollbackScript: [
        `TX_DIR=${dir}`,
        '[ -d "$TX_DIR/nm" ] && cp -a "$TX_DIR/nm/." /etc/NetworkManager/system-connections/ 2>/dev/null || true',
        "nmcli con reload 2>/dev/null || true",
        `nmcli dev connect ${qIf} 2>/dev/null || true`,
        ...dnsRollbackLines,
      ].join("\n"),
    };
  }

  throw new Error(
    `当前主机网络管理后端 (${backend}) 暂不支持自动写入网卡配置，请使用终端手动修改。`,
  );
}

async function probeSshEndpoint(
  baseRecord: SshHostRecord,
  probeHost: string,
  probePort: number,
  timeoutMs: number,
): Promise<{ ok: boolean; confirm?: (txId: string) => Promise<void> }> {
  // 只探测这次配置会产生的新地址，不把候选列表中的其他入口混进结果。
  const probeRecord: SshHostRecord = {
    ...baseRecord,
    endpoints: [
      {
        id: `probe-${baseRecord.id}`,
        label: "新连接地址",
        host: probeHost,
        port: probePort,
        scope: "lan",
        enabled: true,
      },
    ],
  };
  try {
    const established = await connectSshHost(probeRecord, {
      allowUntrustedForProbe: false,
      timeoutMs,
    });
    return {
      ok: true,
      confirm: async (txId: string) => {
        try {
          const dir = `/tmp/hnc-net-tx-${txId}`;
          const confirmCmd = `sudo -n sh -c ${shellQuote(`touch ${dir}/confirmed && rm -rf ${dir}`)} 2>/dev/null || (touch ${dir}/confirmed && rm -rf ${dir})`;
          await execSshCommand(established.client, confirmCmd);
        } finally {
          established.client.end();
        }
      },
    };
  } catch {
    return { ok: false };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 带断网自动回退保护的网络配置安全应用流程（Commit-Confirm 两阶段事务）：
 * 1. 备份当前网络配置至 /tmp/hnc-net-tx-<txId>/
 * 2. 在目标主机启动脱离 SSH 会话的独立回退看门狗（等待 rollbackTimeoutSec 秒，若未收到 confirmed 标记则自动恢复备份并重载网络）
 * 3. 后台触发应用新配置（防止网络瞬间切换导致当前 SSH 连接挂死）
 * 4. 服务端持续使用用户提供的 probeHost:probePort 进行真实 SSH 连通性探测
 * 5. 探测成功 -> 通过新连接写入 confirmed 标记并取消回退（可选同步更新主机连接地址）
 * 6. 探测超时 -> 看门狗自动执行回退，返回 rolled_back 状态与诊断日志
 */
export async function applyHostNetworkSafely(
  hostId: string,
  input: NetworkSafeApplyInput,
): Promise<NetworkSafeApplyResult> {
  const record = getSshHostRecord(hostId);
  if (!record) {
    throw new Error("未找到指定的主机配置。");
  }

  const probeHost = input.probeHost.trim();
  if (!probeHost) {
    throw new Error("请提供变更后的连通性探测地址（新 IP 或域名）。");
  }
  const originalEndpoint = primarySshEndpoint(record.endpoints);
  const activeEndpointId = sshConnectionPool.getActiveEndpointId(hostId);
  const activeEndpoint = record.endpoints.find((endpoint) => endpoint.id === activeEndpointId);
  // 只有“IP 类型相同且网络范围相同”的入口才可能被这次地址变更替换。
  // 例如通过 DDNS 域名完成配置时，绝不能用探测到的新局域网 IP 覆盖该域名。
  const sourceEndpointId =
    activeEndpoint &&
    isIP(activeEndpoint.host) !== 0 &&
    suggestEndpointScope(probeHost) === activeEndpoint.scope
      ? activeEndpoint.id
      : undefined;
  const probePort =
    input.probePort && input.probePort > 0 ? input.probePort : (originalEndpoint?.port ?? 22);
  const rollbackTimeoutSec = Math.min(
    180,
    Math.max(30, Math.floor(input.rollbackTimeoutSec ?? 60)),
  );

  const startedAt = Date.now();
  const txId = randomBytes(6).toString("hex");
  const steps: string[] = [];

  const snapshot = await getHostNetworkSnapshot(hostId);
  steps.push(`检测到网络后端: ${snapshot.backendDetail}`);

  const { backupScript, applyScript, rollbackScript } = buildApplyAndRollbackScripts(
    snapshot.backend,
    txId,
    input.interfaceChange,
    input.globalDns,
  );

  const dir = `/tmp/hnc-net-tx-${txId}`;
  const b64Apply = Buffer.from(`#!/bin/sh\nset -e\n${applyScript}\n`, "utf8").toString("base64");
  const b64Rollback = Buffer.from(
    [
      "#!/bin/sh",
      `sleep ${rollbackTimeoutSec}`,
      `if [ -f "${dir}/confirmed" ]; then`,
      `  rm -rf "${dir}"`,
      "  exit 0",
      "fi",
      rollbackScript,
      `rm -rf "${dir}"`,
      "",
    ].join("\n"),
    "utf8",
  ).toString("base64");

  const stageScript = [
    "set -eu",
    backupScript,
    `printf '%s' '${b64Apply}' | base64 -d > "${dir}/apply.sh"`,
    `printf '%s' '${b64Rollback}' | base64 -d > "${dir}/rollback.sh"`,
    `chmod 700 "${dir}/apply.sh" "${dir}/rollback.sh"`,
    // 启动脱离当前 SSH 会话的回退看门狗（优先 systemd-run，次选 nohup setsid）
    `if command -v systemd-run >/dev/null 2>&1; then`,
    `  systemd-run --unit="hnc-net-rollback-${txId}" --collect /bin/sh "${dir}/rollback.sh" >/dev/null 2>&1 || nohup /bin/sh "${dir}/rollback.sh" >/dev/null 2>&1 </dev/null &`,
    "else",
    `  nohup /bin/sh "${dir}/rollback.sh" >/dev/null 2>&1 </dev/null &`,
    "fi",
    // 延迟 1 秒后台执行网络切换，确保当前 SSH 命令能正常返回退出码 0
    `nohup /bin/sh -c "sleep 1 && /bin/sh '${dir}/apply.sh' > '${dir}/apply.log' 2>&1" >/dev/null 2>&1 </dev/null &`,
    "echo 'STAGED_OK'",
  ].join("\n");

  const stageRes = await sshExecutor.exec(hostId, stageScript, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `下发网络配置（安全事务 ${txId}，${rollbackTimeoutSec}s 自动回退保护）`,
      metadata: {
        action: "网络配置安全下发",
        target: input.interfaceChange?.interfaceName ?? "DNS",
      },
    },
  });

  if ((stageRes.code ?? 0) !== 0 || !stageRes.stdout.includes("STAGED_OK")) {
    return {
      ok: false,
      status: "failed",
      txId,
      probeTarget: `${probeHost}:${probePort}`,
      probeAttempts: 0,
      elapsedMs: Date.now() - startedAt,
      message: `下发前置阶段失败：${stageRes.stderr.trim() || "无法启动安全事务"}`,
      steps,
    };
  }

  steps.push(`已备份原配置并启动 ${rollbackTimeoutSec}s 自动回退看门狗，正在切换网络…`);
  // 给目标主机 3 秒完成网络重载
  await sleep(3000);

  // 预留 6 秒安全余量，避免在看门狗触发临界点提交
  const probeDeadline = Date.now() + Math.max(15, rollbackTimeoutSec - 6) * 1000;
  let attempts = 0;

  while (Date.now() < probeDeadline) {
    attempts += 1;
    const probe = await probeSshEndpoint(record, probeHost, probePort, 4000);
    if (probe.ok && probe.confirm) {
      await probe.confirm(txId);
      steps.push(
        `第 ${attempts} 次探测 ${probeHost}:${probePort} 成功，已通知目标主机确认生效并取消回退。`,
      );

      let hostAddressSynced = false;
      if (
        input.syncHostAddressOnSuccess &&
        sourceEndpointId &&
        (probeHost !== originalEndpoint?.host || probePort !== originalEndpoint?.port)
      ) {
        const updated = updateSshHostEndpointAddress(
          hostId,
          sourceEndpointId,
          probeHost,
          probePort,
        );
        if (updated) {
          hostAddressSynced = true;
          steps.push(
            `已同步更新实际使用的 SSH 入口地址为 ${probeHost}:${probePort}，其他入口保持不变。`,
          );
        } else {
          steps.push("连接已恢复，但原 SSH 入口已不在配置中，未自动改写主机地址。");
        }
      }

      sshConnectionPool.invalidateHost(hostId);

      return {
        ok: true,
        status: "committed",
        txId,
        probeTarget: `${probeHost}:${probePort}`,
        probeAttempts: attempts,
        elapsedMs: Date.now() - startedAt,
        hostAddressSynced,
        message: `新配置探测通过（${probeHost}:${probePort}），更改已正式生效。`,
        steps,
      };
    }
    await sleep(2000);
  }

  steps.push(
    `在 ${rollbackTimeoutSec - 6} 秒内共探测 ${attempts} 次均无法连通 ${probeHost}:${probePort}，等待目标主机自动回退…`,
  );

  // 等待看门狗完成回退并尝试验证原地址恢复
  await sleep(8000);
  const fallbackHost = originalEndpoint?.host ?? "";
  const origCheck = await probeSshEndpoint(
    record,
    fallbackHost,
    originalEndpoint?.port ?? 22,
    5000,
  );
  if (origCheck.ok) {
    steps.push(`原地址 ${fallbackHost}:${originalEndpoint?.port ?? 22} 已确认恢复在线。`);
  } else {
    steps.push(
      `原地址 ${fallbackHost}:${originalEndpoint?.port ?? 22} 暂未响应，请稍候片刻再刷新状态。`,
    );
  }

  sshConnectionPool.invalidateHost(hostId);

  return {
    ok: false,
    status: "rolled_back",
    txId,
    probeTarget: `${probeHost}:${probePort}`,
    probeAttempts: attempts,
    elapsedMs: Date.now() - startedAt,
    message: `探测地址 ${probeHost}:${probePort} 无法连通，目标主机已触发自动回退机制恢复原网络配置。`,
    steps,
  };
}
