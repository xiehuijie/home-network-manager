import { sshExecutor } from "../ssh/executor";
import type {
  Fail2banBannedIp,
  Fail2banJailInfo,
  Fail2banLogEvent,
  Fail2banManagedJailConfig,
  Fail2banSnapshot,
  SaveFail2banConfigInput,
} from "./types";

const JAIL_NAME_REGEX = /^[a-zA-Z0-9._-]+$/;
const IP_OR_CIDR_REGEX = /^[0-9a-fA-F:./]+$/;
const DURATION_REGEX = /^(-1|\d+[smhdw]?)$/i;
const PORT_SPEC_REGEX = /^[a-zA-Z0-9,:_-]+$/;

function shellQuote(val: string): string {
  return `'${val.replaceAll("'", "'\\''")}'`;
}

export const PRESET_FAIL2BAN_JAILS: Fail2banManagedJailConfig[] = [
  {
    name: "sshd",
    enabled: true,
    port: "ssh",
    maxretry: 5,
    findtime: "10m",
    bantime: "1h",
  },
  {
    name: "nginx-http-auth",
    enabled: false,
    port: "http,https",
    maxretry: 5,
    findtime: "10m",
    bantime: "1h",
    logpath: "/var/log/nginx/error.log",
  },
  {
    name: "nginx-limit-req",
    enabled: false,
    port: "http,https",
    maxretry: 10,
    findtime: "2m",
    bantime: "30m",
    logpath: "/var/log/nginx/error.log",
  },
  {
    name: "nginx-botsearch",
    enabled: false,
    port: "http,https",
    maxretry: 3,
    findtime: "10m",
    bantime: "2h",
    logpath: "/var/log/nginx/access.log",
  },
];

/**
 * 解析 `fail2ban-client get <jail> banip --with-time` 输出：
 * 典型格式：`1.2.3.4 \t2026-12-18 10:00:00 + 3600 = 2026-12-18 11:00:00`
 */
export function parseBanIpWithTime(
  jail: string,
  raw: string,
  nowMs = Date.now(),
): Fail2banBannedIp[] {
  const results: Fail2banBannedIp[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match =
      /^([0-9a-fA-F:.]+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s+\+\s+(-?\d+)\s+=\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}|infinity|-1)/.exec(
        trimmed,
      );
    if (match) {
      const ip = match[1]!;
      const bannedAt = match[2]!;
      const expiresRaw = match[4]!;
      let remainingSeconds: number | undefined;
      if (expiresRaw !== "infinity" && expiresRaw !== "-1") {
        const expMs = Date.parse(expiresRaw.replace(" ", "T"));
        if (Number.isFinite(expMs)) {
          remainingSeconds = Math.max(0, Math.floor((expMs - nowMs) / 1000));
        }
      }
      results.push({
        ip,
        jail,
        bannedAt,
        expiresAt: expiresRaw === "infinity" || expiresRaw === "-1" ? "永久" : expiresRaw,
        remainingSeconds,
      });
    } else if (IP_OR_CIDR_REGEX.test(trimmed)) {
      results.push({ ip: trimmed, jail });
    }
  }
  return results;
}

export function parseFail2banLogLines(raw: string): Fail2banLogEvent[] {
  const events: Fail2banLogEvent[] = [];
  const lines = raw.split(/\r?\n/);

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    // 典型格式：2026-12-18 12:34:56,789 fail2ban.actions [123]: NOTICE [sshd] Ban 1.2.3.4
    const match =
      /^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})(?:,\d+)?\s+\S+\s+\[\d+\]:\s+\w+\s+\[([^\]]+)\]\s+(Restore Ban|Ban|Unban|Found)\s+([0-9a-fA-F:.]+)/.exec(
        trimmed,
      );
    if (!match) return;

    events.push({
      id: `ev-${idx}-${match[4]}`,
      timestamp: match[1]!,
      jail: match[2]!,
      action: match[3] as Fail2banLogEvent["action"],
      ip: match[4]!,
      rawLine: trimmed,
    });
  });

  return events.reverse();
}

export function parseManagedJailIni(raw: string): {
  ignoreIps: string[];
  jails: Fail2banManagedJailConfig[];
} {
  let currentSection = "";
  const sections = new Map<string, Record<string, string>>();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      currentSection = secMatch[1]!.trim();
      if (!sections.has(currentSection)) {
        sections.set(currentSection, {});
      }
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx > 0 && currentSection) {
      const k = trimmed.slice(0, eqIdx).trim().toLowerCase();
      const v = trimmed.slice(eqIdx + 1).trim();
      sections.get(currentSection)![k] = v;
    }
  }

  const defSection = sections.get("DEFAULT") ?? {};
  const ignoreIps = (defSection.ignoreip ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const jails: Fail2banManagedJailConfig[] = [];
  for (const [secName, kv] of sections.entries()) {
    if (secName === "DEFAULT") continue;
    jails.push({
      name: secName,
      enabled: kv.enabled !== "false",
      port: kv.port || undefined,
      maxretry: Number.parseInt(kv.maxretry ?? "5", 10) || 5,
      findtime: kv.findtime || "10m",
      bantime: kv.bantime || "1h",
      logpath: kv.logpath || undefined,
    });
  }

  return { ignoreIps, jails };
}

export function buildManagedJailIni(input: SaveFail2banConfigInput): string {
  const lines: string[] = ["# Managed by Home Network Console", ""];
  const cleanIgnore = Array.from(new Set(input.ignoreIps.map((s) => s.trim()).filter(Boolean)));
  for (const ip of cleanIgnore) {
    if (!IP_OR_CIDR_REGEX.test(ip)) {
      throw new Error(`无效的白名单 IP/网段: ${ip}`);
    }
  }

  lines.push("[DEFAULT]");
  if (cleanIgnore.length > 0) {
    lines.push(`ignoreip = ${cleanIgnore.join(" ")}`);
  }
  lines.push("");

  for (const jail of input.jails) {
    const name = jail.name.trim();
    if (!JAIL_NAME_REGEX.test(name)) {
      throw new Error(`无效的 Jail 名称: ${jail.name}`);
    }
    const maxretry = Math.floor(jail.maxretry);
    if (!Number.isFinite(maxretry) || maxretry < 1 || maxretry > 1000) {
      throw new Error(`Jail ${name} 的 maxretry 必须为 1~1000 的整数。`);
    }
    const findtime = jail.findtime.trim();
    const bantime = jail.bantime.trim();
    if (!DURATION_REGEX.test(findtime)) {
      throw new Error(`Jail ${name} 的 findtime 格式无效（例如 10m、1h、600）。`);
    }
    if (!DURATION_REGEX.test(bantime)) {
      throw new Error(`Jail ${name} 的 bantime 格式无效（例如 1h、1d、-1 永久）。`);
    }

    lines.push(`[${name}]`);
    lines.push(`enabled = ${jail.enabled ? "true" : "false"}`);
    if (jail.port?.trim()) {
      if (!PORT_SPEC_REGEX.test(jail.port.trim())) {
        throw new Error(`Jail ${name} 的端口配置无效: ${jail.port}`);
      }
      lines.push(`port = ${jail.port.trim()}`);
    }
    lines.push(`maxretry = ${maxretry}`);
    lines.push(`findtime = ${findtime}`);
    lines.push(`bantime = ${bantime}`);
    if (jail.logpath?.trim()) {
      if (jail.logpath.includes("\n") || jail.logpath.includes("\r")) {
        throw new Error(`Jail ${name} 的日志路径无效。`);
      }
      lines.push(`logpath = ${jail.logpath.trim()}`);
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function parseFail2banSnapshot(stdout: string): Fail2banSnapshot {
  const extract = (name: string) => {
    const regex = new RegExp(`___${name}_BEGIN___\\r?\\n([\\s\\S]*?)___${name}_END___`);
    return regex.exec(stdout)?.[1] ?? "";
  };

  const metaMap = new Map<string, string>();
  for (const line of extract("META").split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx > 0) {
      metaMap.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
    }
  }

  const installed = metaMap.get("INSTALLED") === "1";
  const running = metaMap.get("RUNNING") === "1";
  const version = metaMap.get("VERSION") || undefined;

  const jails: Fail2banJailInfo[] = [];
  const jailBlocksRaw = extract("JAILS");
  const blockRegex = /___JAIL_ITEM_START:([^\r\n_]+)___\r?\n([\s\S]*?)___JAIL_ITEM_END:\1___/g;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(jailBlocksRaw)) !== null) {
    const name = match[1]!;
    const body = match[2] ?? "";

    const getSec = (sec: string) => {
      const re = new RegExp(`--${sec}--\\r?\\n([\\s\\S]*?)(?=\\r?\\n--[A-Z]+--|$)`);
      return re.exec(body)?.[1]?.trim() ?? "";
    };

    const statusText = getSec("STATUS");
    const banTimeText = getSec("BANTIME");
    const paramsText = getSec("PARAMS");

    const numOf = (label: string) => {
      const m = new RegExp(`${label}:\\s*(\\d+)`).exec(statusText);
      return m ? Number.parseInt(m[1]!, 10) : 0;
    };

    const currentlyFailed = numOf("Currently failed");
    const totalFailed = numOf("Total failed");
    const currentlyBanned = numOf("Currently banned");
    const totalBanned = numOf("Total banned");

    let bannedIps = parseBanIpWithTime(name, banTimeText);
    if (bannedIps.length === 0) {
      const ipListMatch = /Banned IP list:\s*(.*)/.exec(statusText);
      const rawIps = (ipListMatch?.[1] ?? "").trim().split(/\s+/).filter(Boolean);
      bannedIps = rawIps.map((ip) => ({ ip, jail: name }));
    }

    const pMap = new Map<string, string>();
    for (const pl of paramsText.split(/\r?\n/)) {
      const idx = pl.indexOf("=");
      if (idx > 0) pMap.set(pl.slice(0, idx).trim(), pl.slice(idx + 1).trim());
    }

    jails.push({
      name,
      enabled: true,
      currentlyFailed,
      totalFailed,
      currentlyBanned,
      totalBanned,
      bannedIps,
      maxretry: Number.parseInt(pMap.get("MAXRETRY") ?? "", 10) || undefined,
      findtime: pMap.get("FINDTIME") || undefined,
      bantime: pMap.get("BANTIME_CFG") || undefined,
    });
  }

  const managedIniRaw = extract("MANAGED_INI");
  const parsedManaged = parseManagedJailIni(managedIniRaw);

  // 合并白名单（优先 99-hnc.local，补充活跃 jail 的 ignoreip）
  const liveIgnoreIps = extract("LIVE_IGNORE")
    .split(/\s+/)
    .map((s) => s.replace(/^[-|`\s]+/, "").trim())
    .filter((s) => s && IP_OR_CIDR_REGEX.test(s));

  const ignoreIps = Array.from(
    new Set(
      parsedManaged.ignoreIps.length > 0
        ? parsedManaged.ignoreIps
        : liveIgnoreIps.length > 0
          ? liveIgnoreIps
          : ["127.0.0.1/8", "::1"],
    ),
  );

  // 合并 managedJails：已配置的 + 活跃运行中的 + 预置模板
  const managedMap = new Map<string, Fail2banManagedJailConfig>();
  for (const preset of PRESET_FAIL2BAN_JAILS) {
    managedMap.set(preset.name, { ...preset });
  }
  for (const live of jails) {
    const existing = managedMap.get(live.name);
    managedMap.set(live.name, {
      name: live.name,
      enabled: true,
      port: existing?.port,
      maxretry: live.maxretry ?? existing?.maxretry ?? 5,
      findtime: live.findtime ?? existing?.findtime ?? "10m",
      bantime: live.bantime ?? existing?.bantime ?? "1h",
      logpath: existing?.logpath,
    });
  }
  for (const cfg of parsedManaged.jails) {
    managedMap.set(cfg.name, cfg);
  }

  const events = parseFail2banLogLines(extract("LOGS"));

  return {
    collectedAt: new Date().toISOString(),
    installed,
    running,
    version,
    totalCurrentlyBanned: jails.reduce((acc, j) => acc + j.currentlyBanned, 0),
    totalBannedAllTime: jails.reduce((acc, j) => acc + j.totalBanned, 0),
    ignoreIps,
    jails,
    managedJails: Array.from(managedMap.values()),
    events,
    managedConfigPath: "/etc/fail2ban/jail.d/99-hnc.local",
  };
}

export async function getFail2banSnapshot(hostId: string): Promise<Fail2banSnapshot> {
  const script = [
    "echo '___META_BEGIN___'",
    "if command -v fail2ban-client >/dev/null 2>&1; then",
    "  echo 'INSTALLED=1'",
    "  VER=$(fail2ban-client --version 2>/dev/null | head -n 1 || true)",
    '  echo "VERSION=$VER"',
    "  if fail2ban-client ping >/dev/null 2>&1; then echo 'RUNNING=1'; else echo 'RUNNING=0'; fi",
    "else",
    "  echo 'INSTALLED=0'",
    "  echo 'RUNNING=0'",
    "fi",
    "echo '___META_END___'",
    "echo '___JAILS_BEGIN___'",
    "if command -v fail2ban-client >/dev/null 2>&1 && fail2ban-client ping >/dev/null 2>&1; then",
    "  JAILS=$(fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr -d '\\r')",
    "  for j in $(printf '%s' \"$JAILS\" | tr ',' ' '); do",
    '    [ -z "$j" ] && continue',
    '    echo "___JAIL_ITEM_START:${j}___"',
    "    echo '--STATUS--'",
    '    fail2ban-client status "$j" 2>/dev/null || true',
    "    echo '--BANTIME--'",
    '    fail2ban-client get "$j" banip --with-time 2>/dev/null || true',
    "    echo '--PARAMS--'",
    '    echo "MAXRETRY=$(fail2ban-client get "$j" maxretry 2>/dev/null | tail -n1 || true)"',
    '    echo "FINDTIME=$(fail2ban-client get "$j" findtime 2>/dev/null | tail -n1 || true)"',
    '    echo "BANTIME_CFG=$(fail2ban-client get "$j" bantime 2>/dev/null | tail -n1 || true)"',
    '    echo "___JAIL_ITEM_END:${j}___"',
    "  done",
    "fi",
    "echo '___JAILS_END___'",
    "echo '___LIVE_IGNORE_BEGIN___'",
    "if command -v fail2ban-client >/dev/null 2>&1 && fail2ban-client ping >/dev/null 2>&1; then",
    "  FIRST_JAIL=$(fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr ',' ' ' | awk '{print $1}')",
    '  if [ -n "$FIRST_JAIL" ]; then fail2ban-client get "$FIRST_JAIL" ignoreip 2>/dev/null || true; fi',
    "fi",
    "echo '___LIVE_IGNORE_END___'",
    "echo '___MANAGED_INI_BEGIN___'",
    "cat /etc/fail2ban/jail.d/99-hnc.local 2>/dev/null || true",
    "echo '___MANAGED_INI_END___'",
    "echo '___LOGS_BEGIN___'",
    "if [ -f /var/log/fail2ban.log ]; then grep -E '\\] (Restore Ban|Ban|Unban|Found) ' /var/log/fail2ban.log 2>/dev/null | tail -n 120 || true; fi",
    "echo '___LOGS_END___'",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "software",
      reason: "读取 Fail2ban 状态、封禁列表与规则配置",
      metadata: { packageName: "Fail2ban", action: "状态采集" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.includes("___META_BEGIN___")) {
    throw new Error(res.stderr.trim() || "读取 Fail2ban 状态失败。");
  }

  return parseFail2banSnapshot(res.stdout);
}

export async function banFail2banIp(
  hostId: string,
  jail: string,
  ip: string,
): Promise<Fail2banSnapshot> {
  if (!JAIL_NAME_REGEX.test(jail.trim())) {
    throw new Error(`无效的 Jail 名称: ${jail}`);
  }
  if (!IP_OR_CIDR_REGEX.test(ip.trim())) {
    throw new Error(`无效的 IP 地址: ${ip}`);
  }

  const res = await sshExecutor.exec(
    hostId,
    `fail2ban-client set ${shellQuote(jail.trim())} banip ${shellQuote(ip.trim())}`,
    {
      asRoot: true,
      skipProxy: true,
      meta: {
        category: "software",
        reason: `Fail2ban 手动封禁 ${ip.trim()} (${jail.trim()})`,
        metadata: { packageName: "Fail2ban", action: "手动封禁 IP", target: ip.trim() },
      },
    },
  );
  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "封禁 IP 失败。");
  }
  return getFail2banSnapshot(hostId);
}

export async function unbanFail2banIp(
  hostId: string,
  jail: string | undefined,
  ip: string,
): Promise<Fail2banSnapshot> {
  const cleanIp = ip.trim();
  let cmd: string;
  let reason: string;

  if (cleanIp === "__ALL__") {
    cmd = "fail2ban-client unban --all";
    reason = "Fail2ban 解封全部 IP";
  } else {
    if (!IP_OR_CIDR_REGEX.test(cleanIp)) {
      throw new Error(`无效的 IP 地址: ${ip}`);
    }
    if (jail?.trim()) {
      if (!JAIL_NAME_REGEX.test(jail.trim())) {
        throw new Error(`无效的 Jail 名称: ${jail}`);
      }
      cmd = `fail2ban-client set ${shellQuote(jail.trim())} unbanip ${shellQuote(cleanIp)}`;
      reason = `Fail2ban 解封 ${cleanIp} (${jail.trim()})`;
    } else {
      cmd = `fail2ban-client unban ${shellQuote(cleanIp)}`;
      reason = `Fail2ban 全局解封 ${cleanIp}`;
    }
  }

  const res = await sshExecutor.exec(hostId, cmd, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "software",
      reason,
      metadata: { packageName: "Fail2ban", action: "解封 IP", target: cleanIp },
    },
  });
  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "解封 IP 失败。");
  }
  return getFail2banSnapshot(hostId);
}

export async function reloadFail2ban(hostId: string): Promise<Fail2banSnapshot> {
  const res = await sshExecutor.exec(hostId, "fail2ban-client reload", {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "software",
      reason: "重载 Fail2ban 防护规则",
      metadata: { packageName: "Fail2ban", action: "重载配置" },
    },
  });
  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "重载 Fail2ban 失败。");
  }
  return getFail2banSnapshot(hostId);
}

export async function saveFail2banConfig(
  hostId: string,
  input: SaveFail2banConfigInput,
): Promise<Fail2banSnapshot> {
  const ini = buildManagedJailIni(input);
  const b64 = Buffer.from(ini, "utf8").toString("base64");

  const script = [
    "set -eu",
    "mkdir -p /etc/fail2ban/jail.d",
    "if [ -f /etc/fail2ban/jail.d/99-hnc.local ]; then cp /etc/fail2ban/jail.d/99-hnc.local /etc/fail2ban/jail.d/99-hnc.local.bak; fi",
    `printf '%s' '${b64}' | base64 -d > /etc/fail2ban/jail.d/99-hnc.local`,
    "chmod 644 /etc/fail2ban/jail.d/99-hnc.local",
    "if ! fail2ban-client -t; then",
    "  echo 'fail2ban-client -t 配置校验失败，正在自动回滚' >&2",
    "  if [ -f /etc/fail2ban/jail.d/99-hnc.local.bak ]; then mv /etc/fail2ban/jail.d/99-hnc.local.bak /etc/fail2ban/jail.d/99-hnc.local; else rm -f /etc/fail2ban/jail.d/99-hnc.local; fi",
    "  exit 1",
    "fi",
    "rm -f /etc/fail2ban/jail.d/99-hnc.local.bak",
    "fail2ban-client reload || systemctl restart fail2ban",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "software",
      reason: "保存 Fail2ban 白名单与 Jail 规则并重载",
      metadata: {
        packageName: "Fail2ban",
        action: "更新规则配置",
        filePath: "/etc/fail2ban/jail.d/99-hnc.local",
      },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "保存 Fail2ban 配置失败。");
  }

  return getFail2banSnapshot(hostId);
}
