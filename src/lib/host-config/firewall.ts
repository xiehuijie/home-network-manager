import { isValidIpOrCidr } from "../net/ip";
import { sshExecutor } from "../ssh/executor";
import { shellQuote } from "../ssh/shell";
import { getSshHostRecord } from "../ssh/store";
import type {
  AddFirewallRuleInput,
  DeleteFirewallRuleInput,
  FirewallBackend,
  FirewallRuleEntry,
  HostFirewallSnapshot,
} from "./types";

const PORT_OR_RANGE_REGEX = /^\d{1,5}(?:[:-]\d{1,5})?$/;
const COMMENT_REGEX = /^[\w\u4e00-\u9fa5 .:/_-]{0,60}$/;

function isValidCidrOrAny(value: string): boolean {
  return value.toLowerCase() === "any" || isValidIpOrCidr(value);
}

/**
 * 解析 `ufw status verbose` 与 `ufw status numbered`
 */
export function parseUfwOutput(verboseRaw: string, numberedRaw: string): HostFirewallSnapshot {
  const active = /^Status:\s*active/im.test(verboseRaw);
  const defMatch = /Default:\s*([^,\r\n]+)\s*\(incoming\),\s*([^,\r\n]+)\s*\(outgoing\)/i.exec(
    verboseRaw,
  );
  const defaultIncoming = defMatch?.[1]?.trim();
  const defaultOutgoing = defMatch?.[2]?.trim();

  const rules: FirewallRuleEntry[] = [];
  for (const line of numberedRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    // 示例：[ 1] 22/tcp                     ALLOW IN    Anywhere                   # SSH
    const m =
      /^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+)$/.exec(
        trimmed,
      );
    if (!m) continue;
    const number = Number.parseInt(m[1]!, 10);
    const to = m[2]!.trim();
    const action = m[3]! as FirewallRuleEntry["action"];
    const direction = (m[4] as FirewallRuleEntry["direction"] | undefined) ?? "IN";
    let fromPart = m[5]!.trim();
    let comment: string | undefined;
    const hashIdx = fromPart.indexOf("#");
    if (hashIdx >= 0) {
      comment = fromPart.slice(hashIdx + 1).trim() || undefined;
      fromPart = fromPart.slice(0, hashIdx).trim();
    }
    rules.push({
      id: `ufw-${number}`,
      number,
      to,
      action,
      direction,
      from: fromPart || "Anywhere",
      comment,
      rawLine: trimmed,
    });
  }

  return {
    backend: "ufw",
    backendLabel: "UFW (Uncomplicated Firewall)",
    active,
    canManageRules: true,
    defaultIncoming,
    defaultOutgoing,
    rules,
    rawOutput: verboseRaw.trim() || numberedRaw.trim(),
  };
}

/**
 * 解析 `firewall-cmd --list-all`
 */
export function parseFirewalldOutput(stateRaw: string, listAllRaw: string): HostFirewallSnapshot {
  const active = stateRaw.trim().toLowerCase() === "running";
  const zoneMatch = /^([a-zA-Z0-9_-]+)\s*\(active\)/m.exec(listAllRaw);
  const defaultZone = zoneMatch?.[1];
  const rules: FirewallRuleEntry[] = [];

  const servicesLine = /^\s*services:\s*(.*)$/m.exec(listAllRaw)?.[1]?.trim() ?? "";
  for (const svc of servicesLine.split(/\s+/).filter(Boolean)) {
    rules.push({
      id: `fwd-svc-${svc}`,
      to: `service:${svc}`,
      action: "ALLOW",
      direction: "IN",
      from: "Anywhere",
      rawLine: `service ${svc}`,
    });
  }

  const portsLine = /^\s*ports:\s*(.*)$/m.exec(listAllRaw)?.[1]?.trim() ?? "";
  for (const portSpec of portsLine.split(/\s+/).filter(Boolean)) {
    rules.push({
      id: `fwd-port-${portSpec}`,
      to: portSpec,
      action: "ALLOW",
      direction: "IN",
      from: "Anywhere",
      rawLine: `port ${portSpec}`,
    });
  }

  const richBlockMatch = /^\s*rich rules:\s*([\s\S]*)$/m.exec(listAllRaw);
  if (richBlockMatch) {
    richBlockMatch[1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .forEach((line, idx) => {
        const isDeny = /\b(reject|drop)\b/i.test(line);
        rules.push({
          id: `fwd-rich-${idx}`,
          to: line,
          action: isDeny ? "DENY" : "ALLOW",
          direction: "IN",
          from: "Rich Rule",
          rawLine: line,
        });
      });
  }

  return {
    backend: "firewalld",
    backendLabel: "firewalld",
    active,
    canManageRules: true,
    defaultZone,
    rules,
    rawOutput: listAllRaw.trim() || stateRaw.trim(),
  };
}

/**
 * 解析隔离托管表 `nft -a list table inet hnc_firewall` 与整机 `nft list ruleset`
 */
export function parseNftablesOutput(managedRaw: string, fullRaw: string): HostFirewallSnapshot {
  const strictDrop = /policy\s+drop/i.test(managedRaw);
  const rules: FirewallRuleEntry[] = [];

  for (const line of managedRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const handleMatch = /#\s*handle\s+(\d+)\s*$/.exec(trimmed);
    if (!handleMatch) continue;
    // 跳过表/链定义行，仅解析规则行
    if (
      trimmed.startsWith("table ") ||
      trimmed.startsWith("chain ") ||
      trimmed.startsWith("type ")
    ) {
      continue;
    }

    const handle = Number.parseInt(handleMatch[1]!, 10);
    const body = trimmed.slice(0, handleMatch.index).trim();

    let comment: string | undefined;
    const commentMatch = /comment\s+"([^"]*)"/.exec(body);
    if (commentMatch) {
      comment = commentMatch[1];
    }

    let action: FirewallRuleEntry["action"] = "OTHER";
    if (/\baccept\b/.test(body)) action = "ALLOW";
    else if (/\bdrop\b/.test(body)) action = "DENY";
    else if (/\breject\b/.test(body)) action = "REJECT";

    const saddrMatch = /\bip6?\s+saddr\s+(\S+)/.exec(body);
    const from = saddrMatch?.[1] ?? "Anywhere";

    let to = body
      .replace(/\s*comment\s+"[^"]*"/, "")
      .replace(/\b(accept|drop|reject)\b.*$/, "")
      .trim();
    const thDport = /meta\s+l4proto\s+\{\s*tcp,\s*udp\s*\}\s+th\s+dport\s+(\S+)/.exec(body);
    const tcpDport = /\btcp\s+dport\s+(\S+)/.exec(body);
    const udpDport = /\budp\s+dport\s+(\S+)/.exec(body);

    if (thDport) {
      to = `${thDport[1]}/tcp+udp`;
    } else if (tcpDport) {
      to = `${tcpDport[1]}/tcp`;
    } else if (udpDport) {
      to = `${udpDport[1]}/udp`;
    } else if (/ct\s+state\s+.*established/.test(body)) {
      to = "已建立连接 (established/related)";
    } else if (/iifname\s+"lo"/.test(body)) {
      to = "本机回环 (lo)";
    } else if (/\bicmpv6\b/.test(body)) {
      to = "ICMPv6";
    } else if (/\bicmp\b/.test(body)) {
      to = "ICMP (Ping)";
    }

    rules.push({
      id: `nft-${handle}`,
      number: handle,
      to: to || "All",
      action,
      direction: "IN",
      from,
      comment,
      rawLine: trimmed,
    });
  }

  return {
    backend: "nftables",
    backendLabel: "nftables (托管表 inet hnc_firewall)",
    active: strictDrop,
    canManageRules: true,
    defaultIncoming: strictDrop ? "deny (drop)" : "allow (accept)",
    defaultOutgoing: "allow",
    rules,
    rawOutput: fullRaw.trim() || managedRaw.trim() || "(当前无活跃 nftables 规则)",
  };
}

export function parseHostFirewallOutput(stdout: string): HostFirewallSnapshot {
  const extract = (name: string) => {
    const regex = new RegExp(`___${name}_BEGIN___\\r?\\n([\\s\\S]*?)___${name}_END___`);
    return regex.exec(stdout)?.[1] ?? "";
  };

  const backend = extract("BACKEND").trim() as FirewallBackend;

  if (backend === "ufw") {
    return parseUfwOutput(extract("VERBOSE"), extract("NUMBERED"));
  }
  if (backend === "firewalld") {
    return parseFirewalldOutput(extract("STATE"), extract("LISTALL"));
  }
  if (backend === "nftables") {
    return parseNftablesOutput(extract("MANAGED"), extract("RAW"));
  }
  if (backend === "iptables") {
    const raw = extract("RAW").trim();
    return {
      backend: "iptables",
      backendLabel: "iptables (原生规则查看)",
      active: raw.length > 0,
      canManageRules: false,
      rules: [],
      rawOutput: raw || "(当前无 iptables 规则)",
    };
  }

  return {
    backend: "none",
    backendLabel: "未检测到防火墙工具",
    active: false,
    canManageRules: false,
    rules: [],
    rawOutput: "目标主机未安装 ufw / firewalld / nftables / iptables。",
  };
}

export async function getHostFirewallSnapshot(hostId: string): Promise<HostFirewallSnapshot> {
  const script = [
    "if command -v ufw >/dev/null 2>&1; then",
    "  echo '___BACKEND_BEGIN___'",
    "  echo 'ufw'",
    "  echo '___BACKEND_END___'",
    "  echo '___VERBOSE_BEGIN___'",
    "  ufw status verbose 2>/dev/null || true",
    "  echo '___VERBOSE_END___'",
    "  echo '___NUMBERED_BEGIN___'",
    "  ufw status numbered 2>/dev/null || true",
    "  echo '___NUMBERED_END___'",
    "elif command -v firewall-cmd >/dev/null 2>&1; then",
    "  echo '___BACKEND_BEGIN___'",
    "  echo 'firewalld'",
    "  echo '___BACKEND_END___'",
    "  echo '___STATE_BEGIN___'",
    "  firewall-cmd --state 2>/dev/null || echo 'not running'",
    "  echo '___STATE_END___'",
    "  echo '___LISTALL_BEGIN___'",
    "  firewall-cmd --list-all 2>/dev/null || true",
    "  echo '___LISTALL_END___'",
    "elif command -v nft >/dev/null 2>&1; then",
    "  echo '___BACKEND_BEGIN___'",
    "  echo 'nftables'",
    "  echo '___BACKEND_END___'",
    "  echo '___MANAGED_BEGIN___'",
    "  nft -a list table inet hnc_firewall 2>/dev/null || true",
    "  echo '___MANAGED_END___'",
    "  echo '___RAW_BEGIN___'",
    "  nft list ruleset 2>/dev/null | head -n 300 || true",
    "  echo '___RAW_END___'",
    "elif command -v iptables >/dev/null 2>&1; then",
    "  echo '___BACKEND_BEGIN___'",
    "  echo 'iptables'",
    "  echo '___BACKEND_END___'",
    "  echo '___RAW_BEGIN___'",
    "  iptables -L -n -v --line-numbers 2>/dev/null | head -n 300 || true",
    "  echo '___RAW_END___'",
    "else",
    "  echo '___BACKEND_BEGIN___'",
    "  echo 'none'",
    "  echo '___BACKEND_END___'",
    "fi",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: "读取主机防火墙状态与规则",
      metadata: { action: "防火墙查询" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.includes("___BACKEND_BEGIN___")) {
    throw new Error(res.stderr.trim() || "读取防火墙状态失败。");
  }

  return parseHostFirewallOutput(res.stdout);
}

const NFT_PERSIST_SNIPPET = [
  "mkdir -p /etc/nftables.d",
  "{ echo 'table inet hnc_firewall'; echo 'delete table inet hnc_firewall'; nft list table inet hnc_firewall; } > /etc/nftables.d/99-hnc.nft",
  "if [ -f /etc/nftables.conf ] && ! grep -q '/etc/nftables.d/\\*.nft' /etc/nftables.conf; then",
  "  printf '\\ninclude \"/etc/nftables.d/*.nft\"\\n' >> /etc/nftables.conf",
  "fi",
  "systemctl enable nftables >/dev/null 2>&1 || true",
];

const NFT_ENSURE_TABLE_SNIPPET = [
  "nft add table inet hnc_firewall",
  "nft 'add chain inet hnc_firewall input { type filter hook input priority 0; policy accept; }'",
];

export async function toggleHostFirewall(
  hostId: string,
  enable: boolean,
): Promise<HostFirewallSnapshot> {
  const record = getSshHostRecord(hostId);
  if (!record) throw new Error("未找到指定主机。");
  const snap = await getHostFirewallSnapshot(hostId);
  const sshPorts = Array.from(
    new Set(
      record.endpoints.filter((endpoint) => endpoint.enabled).map((endpoint) => endpoint.port),
    ),
  );
  if (sshPorts.length === 0) sshPorts.push(22);

  let script: string;
  if (snap.backend === "ufw") {
    script = enable
      ? [
          "set -eu",
          ...sshPorts.map((port) => `ufw allow ${port}/tcp comment 'HNC SSH Guard'`),
          "ufw --force enable",
        ].join("\n")
      : "ufw disable";
  } else if (snap.backend === "firewalld") {
    script = enable
      ? [
          "set -eu",
          "systemctl enable --now firewalld",
          ...sshPorts.map((port) => `firewall-cmd --permanent --add-port=${port}/tcp || true`),
          "firewall-cmd --reload",
        ].join("\n")
      : "systemctl stop firewalld && systemctl disable firewalld";
  } else if (snap.backend === "nftables") {
    script = enable
      ? [
          "set -eu",
          ...NFT_ENSURE_TABLE_SNIPPET,
          "CUR=$(nft list table inet hnc_firewall 2>/dev/null || true)",
          "printf '%s' \"$CUR\" | grep -q 'ct state' || nft 'add rule inet hnc_firewall input ct state established,related accept comment \"HNC-BASE: established\"'",
          'printf \'%s\' "$CUR" | grep -q \'iifname "lo"\' || nft \'add rule inet hnc_firewall input iifname "lo" accept comment "HNC-BASE: loopback"\'',
          "printf '%s' \"$CUR\" | grep -q 'ip protocol icmp' || nft 'add rule inet hnc_firewall input ip protocol icmp accept comment \"HNC-BASE: icmp\"'",
          "printf '%s' \"$CUR\" | grep -q 'icmpv6' || nft 'add rule inet hnc_firewall input ip6 nexthdr icmpv6 accept comment \"HNC-BASE: icmpv6\"'",
          ...sshPorts.map(
            (port) =>
              `printf '%s' "$CUR" | grep -q 'tcp dport ${port} ' || nft 'add rule inet hnc_firewall input tcp dport ${port} accept comment "HNC SSH Guard"'`,
          ),
          "nft 'chain inet hnc_firewall input { policy drop; }'",
          ...NFT_PERSIST_SNIPPET,
        ].join("\n")
      : [
          "set -eu",
          ...NFT_ENSURE_TABLE_SNIPPET,
          "nft 'chain inet hnc_firewall input { policy accept; }'",
          ...NFT_PERSIST_SNIPPET,
        ].join("\n");
  } else {
    throw new Error(`当前防火墙后端 (${snap.backendLabel}) 暂不支持一键启停。`);
  }

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: enable
        ? "启用主机防火墙（默认入站拒绝，自动放行 SSH 端口）"
        : "切换防火墙为默认放行模式",
      metadata: { action: enable ? "启用防火墙" : "停用防火墙" },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "切换防火墙状态失败。");
  }
  return getHostFirewallSnapshot(hostId);
}

export async function addHostFirewallRule(
  hostId: string,
  input: AddFirewallRuleInput,
): Promise<HostFirewallSnapshot> {
  const port = input.port.trim();
  if (!PORT_OR_RANGE_REGEX.test(port)) {
    throw new Error("端口格式必须为单个端口（如 80）或范围（如 8000:8100 或 8000-8100）。");
  }
  const from = (input.from?.trim() || "any").toLowerCase();
  if (!isValidCidrOrAny(from)) {
    throw new Error(`无效的来源地址: ${input.from}`);
  }
  const comment = input.comment?.trim() ?? "";
  if (comment && !COMMENT_REGEX.test(comment)) {
    throw new Error("备注包含不支持的特殊字符。");
  }

  const snap = await getHostFirewallSnapshot(hostId);
  let cmd: string;

  if (snap.backend === "ufw") {
    const ufwPort = port.replace("-", ":");
    const action =
      input.action === "deny" ? "deny" : input.action === "reject" ? "reject" : "allow";
    const protoArg = input.protocol === "any" ? "" : ` proto ${input.protocol}`;
    const commentArg = comment ? ` comment ${shellQuote(comment)}` : "";
    cmd = `ufw ${action} from ${from} to any port ${ufwPort}${protoArg}${commentArg}`;
  } else if (snap.backend === "firewalld") {
    const fwdPort = port.replace(":", "-");
    const proto = input.protocol === "udp" ? "udp" : "tcp";
    if (input.action === "allow" && from === "any") {
      cmd = `firewall-cmd --permanent --add-port=${fwdPort}/${proto} && firewall-cmd --reload`;
    } else {
      const act =
        input.action === "allow" ? "accept" : input.action === "reject" ? "reject" : "drop";
      const src = from !== "any" ? ` source address="${from}"` : "";
      const rich = `rule family="ipv4"${src} port port="${fwdPort}" protocol="${proto}" ${act}`;
      cmd = `firewall-cmd --permanent --add-rich-rule=${shellQuote(rich)} && firewall-cmd --reload`;
    }
  } else if (snap.backend === "nftables") {
    const nftPort = port.replace(":", "-");
    const parts: string[] = [];
    if (from !== "any") {
      parts.push(from.includes(":") ? `ip6 saddr ${from}` : `ip saddr ${from}`);
    }
    if (input.protocol === "tcp") {
      parts.push(`tcp dport ${nftPort}`);
    } else if (input.protocol === "udp") {
      parts.push(`udp dport ${nftPort}`);
    } else {
      parts.push(`meta l4proto { tcp, udp } th dport ${nftPort}`);
    }
    const verdict =
      input.action === "deny" ? "drop" : input.action === "reject" ? "reject" : "accept";
    parts.push(verdict);
    if (comment) {
      parts.push(`comment "${comment.replaceAll('"', "")}"`);
    }
    const ruleExpr = parts.join(" ");
    cmd = [
      "set -eu",
      ...NFT_ENSURE_TABLE_SNIPPET,
      `nft ${shellQuote(`add rule inet hnc_firewall input ${ruleExpr}`)}`,
      ...NFT_PERSIST_SNIPPET,
    ].join("\n");
  } else {
    throw new Error(`当前防火墙后端 (${snap.backendLabel}) 暂不支持可视化添加规则。`);
  }

  const res = await sshExecutor.exec(hostId, cmd, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `新增防火墙规则 (${input.action} ${port}/${input.protocol})`,
      metadata: { action: "新增防火墙规则", target: `${port}/${input.protocol}` },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "新增防火墙规则失败。");
  }
  return getHostFirewallSnapshot(hostId);
}

export async function deleteHostFirewallRule(
  hostId: string,
  input: DeleteFirewallRuleInput,
): Promise<HostFirewallSnapshot> {
  const snap = await getHostFirewallSnapshot(hostId);
  let cmd: string;

  if (snap.backend === "ufw") {
    if (!input.number || !Number.isInteger(input.number) || input.number < 1) {
      throw new Error("缺少有效的 UFW 规则编号。");
    }
    cmd = `ufw --force delete ${input.number}`;
  } else if (snap.backend === "firewalld") {
    if (input.rawSpec?.startsWith("port ")) {
      const spec = input.rawSpec.slice(5).trim();
      cmd = `firewall-cmd --permanent --remove-port=${shellQuote(spec)} && firewall-cmd --reload`;
    } else if (input.rawSpec?.startsWith("service ")) {
      const svc = input.rawSpec.slice(8).trim();
      cmd = `firewall-cmd --permanent --remove-service=${shellQuote(svc)} && firewall-cmd --reload`;
    } else if (input.rawSpec) {
      cmd = `firewall-cmd --permanent --remove-rich-rule=${shellQuote(input.rawSpec)} && firewall-cmd --reload`;
    } else {
      throw new Error("缺少待删除的 firewalld 规则标识。");
    }
  } else if (snap.backend === "nftables") {
    if (!input.number || !Number.isInteger(input.number) || input.number < 1) {
      throw new Error("缺少有效的 nftables 规则句柄 (handle)。");
    }
    cmd = [
      "set -eu",
      `nft delete rule inet hnc_firewall input handle ${input.number}`,
      ...NFT_PERSIST_SNIPPET,
    ].join("\n");
  } else {
    throw new Error(`当前防火墙后端 (${snap.backendLabel}) 暂不支持可视化删除规则。`);
  }

  const res = await sshExecutor.exec(hostId, cmd, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `删除防火墙规则 ${input.number ? `#${input.number}` : (input.rawSpec ?? "")}`,
      metadata: { action: "删除防火墙规则" },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "删除防火墙规则失败。");
  }
  return getHostFirewallSnapshot(hostId);
}
