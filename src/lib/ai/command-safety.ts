export type CommandRiskLevel = "safe" | "caution" | "danger";

export type ApprovalPolicy = "strict" | "danger-only";

export type CommandRiskAssessment = {
  riskLevel: CommandRiskLevel;
  requiresApproval: boolean;
  reasons: string[];
};

type RiskRule = {
  pattern: RegExp;
  level: "caution" | "danger";
  reason: string;
};

/** 高危破坏性规则：无论处于何种审批模式，均强制人工确认 */
const DANGER_RULES: readonly RiskRule[] = [
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?rm\b/i,
    level: "danger",
    reason: "包含文件/目录删除命令 (rm)",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?(?:rmdir|shred|wipefs)\b/i,
    level: "danger",
    reason: "包含目录删除或磁盘擦除命令",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:dd|mkfs(?:\.\w+)?|fdisk|parted|gdisk|sfdisk|lvremove|vgremove|pvremove)\b/i,
    level: "danger",
    reason: "包含底层磁盘分区或格式化操作",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:shutdown|reboot|poweroff|halt|init\s+[06]|telinit\s+[06])\b/i,
    level: "danger",
    reason: "包含主机关机或重启操作",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?systemctl\s+(?:poweroff|reboot|halt|stop|disable|mask)\b/i,
    level: "danger",
    reason: "包含停止/禁用系统服务或电源操作",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?(?:kill|killall|pkill)\b/i,
    level: "danger",
    reason: "包含终止进程操作 (kill/pkill)",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:iptables|ip6tables|nft|ufw|firewall-cmd)\b(?!.*\b(?:-L|--list|list\b|status\b|show\b))/i,
    level: "danger",
    reason: "包含防火墙规则变更操作",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:apt|apt-get|dpkg)\s+(?:remove|purge|autoremove|dist-upgrade|full-upgrade)\b/i,
    level: "danger",
    reason: "包含软件包卸载或系统大版本升级操作",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?(?:chmod|chown)\b/i,
    level: "danger",
    reason: "包含文件权限或属主修改操作",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:passwd|chpasswd|useradd|userdel|usermod|groupdel|visudo)\b/i,
    level: "danger",
    reason: "包含系统账户或 sudo 权限修改操作",
  },
  {
    pattern: /\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python3?)\b/i,
    level: "danger",
    reason: "包含从远程直接管道执行脚本的高危模式",
  },
  {
    pattern: /\bfind\b[^;&|]*(?:-delete\b|-exec\s+rm\b)/i,
    level: "danger",
    reason: "find 命令包含删除动作 (-delete / -exec rm)",
  },
  {
    pattern: />\s*\/(?:etc|boot|dev|proc|sys|usr|bin|sbin|lib)\b/i,
    level: "danger",
    reason: "包含向系统关键路径或设备文件写入的重定向",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:wg-quick\s+down|ip\s+(?:link\s+set\b.*\bdown|route\s+(?:del|flush)|addr\s+(?:del|flush)))\b/i,
    level: "danger",
    reason: "包含断开网络接口或清理路由的高危网络操作",
  },
];

/** 轻度写操作/状态变更规则：在 strict 模式下需确认 */
const CAUTION_RULES: readonly RiskRule[] = [
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?systemctl\s+(?:start|restart|reload|enable|daemon-reload)\b/i,
    level: "caution",
    reason: "将变更系统服务运行状态 (systemctl)",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?service\s+\S+\s+(?:start|stop|restart|reload)\b/i,
    level: "caution",
    reason: "将变更系统服务运行状态 (service)",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?(?:apt|apt-get)\s+(?:update|install|upgrade)\b/i,
    level: "caution",
    reason: "将执行软件源更新或软件包安装/升级",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?(?:mv|cp|mkdir|touch|ln|install|rsync|tar\s+.*-[a-z]*x|unzip)\b/i,
    level: "caution",
    reason: "包含文件系统写入、移动或解压操作",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?(?:tee\b|sed\s+-i|perl\s+-i|crontab\s+-[er])/i,
    level: "caution",
    reason: "包含原地修改文件或定时任务操作",
  },
  {
    pattern:
      /(?:^|[;&|]\s*)(?:sudo\s+)?docker\s+(?:run|rm|rmi|stop|restart|kill|compose\s+(?:up|down|restart))\b/i,
    level: "caution",
    reason: "将变更 Docker 容器运行状态",
  },
  {
    pattern: /(?:^|[^0-9&])>{1,2}\s*(?!\/dev\/null\b)\S+/i,
    level: "caution",
    reason: "包含输出重定向写入文件",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:sudo\s+)?(?:nginx\s+-s\s+reload|wg-quick\s+up|sysctl\s+-w)\b/i,
    level: "caution",
    reason: "将重载服务或修改内核运行参数",
  },
];

/** 常见只读诊断命令前缀白名单（用于识别未命中风险规则但可能为未知写命令的情况） */
const SAFE_COMMAND_HEADS = new Set([
  "ss",
  "netstat",
  "lsof",
  "ps",
  "pgrep",
  "pidof",
  "df",
  "du",
  "free",
  "vmstat",
  "iostat",
  "mpstat",
  "sar",
  "ls",
  "ll",
  "la",
  "dir",
  "tree",
  "stat",
  "file",
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "awk",
  "sed",
  "cut",
  "sort",
  "uniq",
  "tr",
  "column",
  "xargs",
  "jq",
  "yq",
  "find",
  "which",
  "whereis",
  "type",
  "command",
  "uname",
  "hostname",
  "hostnamectl",
  "uptime",
  "date",
  "timedatectl",
  "whoami",
  "id",
  "who",
  "w",
  "last",
  "lastb",
  "pwd",
  "env",
  "printenv",
  "echo",
  "printf",
  "lsblk",
  "blkid",
  "lsusb",
  "lspci",
  "lscpu",
  "dmidecode",
  "mount",
  "findmnt",
  "ip",
  "ifconfig",
  "route",
  "arp",
  "ethtool",
  "iwconfig",
  "ping",
  "ping6",
  "traceroute",
  "tracepath",
  "mtr",
  "dig",
  "nslookup",
  "host",
  "whois",
  "curl",
  "wget",
  "nc",
  "nmap",
  "openssl",
  "journalctl",
  "dmesg",
  "systemctl",
  "service",
  "wg",
  "nginx",
  "mihomo",
  "fail2ban-client",
  "docker",
  "podman",
  "dpkg",
  "apt",
  "apt-cache",
  "crontab",
  "sysctl",
  "iptables",
  "ip6tables",
  "nft",
  "ufw",
  "top",
  "htop",
  "true",
  "false",
  "test",
  "[",
  "cd",
]);

const RISK_ORDER: Record<CommandRiskLevel, number> = {
  safe: 0,
  caution: 1,
  danger: 2,
};

function maxRisk(a: CommandRiskLevel, b: CommandRiskLevel): CommandRiskLevel {
  return RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
}

/**
 * 按管道/逻辑连接符（|、||、&&、;、换行）拆分命令片段，忽略单引号与双引号内部的分隔符。
 */
function splitCommandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      const next = command[i + 1] ?? "";
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
        if (current.trim()) segments.push(current.trim());
        current = "";
        i += 1;
        continue;
      }
      if (ch === "|" || ch === ";" || ch === "\n") {
        if (current.trim()) segments.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }

  if (current.trim()) segments.push(current.trim());
  return segments;
}

/**
 * 提取复合命令中每段的主命令名，跳过环境变量赋值和 sudo 前缀。
 */
function extractCommandHeads(command: string): string[] {
  const segments = splitCommandSegments(command);

  const heads: string[] = [];
  for (const seg of segments) {
    const tokens = seg.split(/\s+/);
    let idx = 0;
    while (idx < tokens.length) {
      const tok = tokens[idx] ?? "";
      // 跳过环境变量赋值如 LANG=C 或 LC_ALL=C
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
        idx += 1;
        continue;
      }
      // 跳过 sudo 及其短参数
      if (tok === "sudo" || tok === "env" || tok === "timeout") {
        idx += 1;
        while (
          idx < tokens.length &&
          (tokens[idx]?.startsWith("-") || /^\d+[smhd]?$/.test(tokens[idx] ?? ""))
        ) {
          idx += 1;
        }
        continue;
      }
      const clean = tok.replace(/^["'({]+/, "").replace(/["')};]+$/, "");
      if (clean) {
        const base = clean.includes("/") ? (clean.split("/").pop() ?? clean) : clean;
        heads.push(base);
      }
      break;
    }
  }
  return heads;
}

/**
 * 综合规则引擎与 AI 自报风险等级，判定一条终端命令的安全级别以及是否需要人工点击允许。
 */
export function assessCommandRisk(
  command: string,
  options?: {
    aiSuggestedRisk?: CommandRiskLevel;
    policy?: ApprovalPolicy;
  },
): CommandRiskAssessment {
  const trimmed = command.trim();
  const policy: ApprovalPolicy = options?.policy ?? "strict";
  const reasons: string[] = [];
  let level: CommandRiskLevel = "safe";

  for (const rule of DANGER_RULES) {
    if (rule.pattern.test(trimmed)) {
      level = maxRisk(level, "danger");
      reasons.push(rule.reason);
    }
  }

  for (const rule of CAUTION_RULES) {
    if (rule.pattern.test(trimmed)) {
      level = maxRisk(level, "caution");
      reasons.push(rule.reason);
    }
  }

  // 检查是否包含非只读白名单的未知命令（如自定义脚本或可执行程序）
  if (level === "safe") {
    const heads = extractCommandHeads(trimmed);
    const unknownHeads = heads.filter((h) => !SAFE_COMMAND_HEADS.has(h));
    if (unknownHeads.length > 0) {
      level = "caution";
      reasons.push(`包含非只读白名单命令: ${unknownHeads.slice(0, 3).join(", ")}`);
    }
  }

  // 合并 AI 自报风险等级（只升不降，防止模型低估高危命令）
  if (options?.aiSuggestedRisk) {
    const merged = maxRisk(level, options.aiSuggestedRisk);
    if (merged !== level) {
      level = merged;
      reasons.push(
        merged === "danger"
          ? "AI 助手将其标记为高危操作，需要人工确认"
          : "AI 助手将其标记为状态变更操作，建议人工确认",
      );
    }
  }

  const requiresApproval = level === "danger" || (policy === "strict" && level === "caution");

  return {
    riskLevel: level,
    requiresApproval,
    reasons: Array.from(new Set(reasons)),
  };
}
