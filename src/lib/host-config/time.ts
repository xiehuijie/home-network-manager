import { sshExecutor } from "../ssh/executor";

import type { HostTimeInfo, UpdateHostTimeInput } from "./types";

const TIMEZONE_REGEX = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,3}$/;
const NTP_SERVER_REGEX = /^[a-zA-Z0-9.:-]+$/;
const DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/;

function shellQuote(val: string): string {
  return `'${val.replaceAll("'", "'\\''")}'`;
}

export function parseHostTimeOutput(output: string): HostTimeInfo {
  const lines = output.split(/\r?\n/);
  const kv = new Map<string, string>();
  const ntpServers: string[] = [];

  for (const line of lines) {
    if (line.startsWith("NTP_SERVER=")) {
      const s = line.slice("NTP_SERVER=".length).trim();
      if (s) ntpServers.push(s);
      continue;
    }
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    kv.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }

  const rawService = kv.get("NTP_SERVICE") ?? "unknown";
  const ntpService =
    rawService === "systemd-timesyncd" || rawService === "chrony" || rawService === "ntpd"
      ? rawService
      : "unknown";

  return {
    localTime: kv.get("LOCAL_TIME") ?? "",
    utcTime: kv.get("UTC_TIME") ?? "",
    timezone: kv.get("TIMEZONE") ?? "UTC",
    ntpEnabled: kv.get("NTP_ENABLED") === "yes" || kv.get("NTP_ENABLED") === "1",
    ntpSynchronized: kv.get("NTP_SYNC") === "yes" || kv.get("NTP_SYNC") === "1",
    ntpService,
    ntpServers: Array.from(new Set(ntpServers)),
    hasTimedatectl: kv.get("HAS_TIMEDATECTL") === "1",
  };
}

export async function getHostTimeInfo(hostId: string): Promise<HostTimeInfo> {
  const script = [
    "echo \"LOCAL_TIME=$(date '+%Y-%m-%d %H:%M:%S %z' 2>/dev/null || true)\"",
    "echo \"UTC_TIME=$(date -u '+%Y-%m-%d %H:%M:%S UTC' 2>/dev/null || true)\"",
    "if command -v timedatectl >/dev/null 2>&1; then",
    "  echo 'HAS_TIMEDATECTL=1'",
    "  TZ_VAL=$(timedatectl show -p Timezone --value 2>/dev/null || true)",
    "  NTP_VAL=$(timedatectl show -p NTP --value 2>/dev/null || true)",
    "  SYNC_VAL=$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)",
    '  [ -z "$TZ_VAL" ] && TZ_VAL=$(cat /etc/timezone 2>/dev/null || date +%Z)',
    '  echo "TIMEZONE=$TZ_VAL"',
    '  echo "NTP_ENABLED=$NTP_VAL"',
    '  echo "NTP_SYNC=$SYNC_VAL"',
    "else",
    "  echo 'HAS_TIMEDATECTL=0'",
    '  echo "TIMEZONE=$(cat /etc/timezone 2>/dev/null || date +%Z)"',
    "  echo 'NTP_ENABLED=no'",
    "  echo 'NTP_SYNC=no'",
    "fi",
    "if systemctl is-active --quiet chrony 2>/dev/null || systemctl is-active --quiet chronyd 2>/dev/null; then",
    "  echo 'NTP_SERVICE=chrony'",
    "  grep -hE '^(server|pool)[[:space:]]+' /etc/chrony/chrony.conf /etc/chrony/sources.d/*.sources /etc/chrony.conf 2>/dev/null | awk '{print \"NTP_SERVER=\"$2}' || true",
    "elif systemctl is-active --quiet systemd-timesyncd 2>/dev/null || [ -f /etc/systemd/timesyncd.conf ]; then",
    "  echo 'NTP_SERVICE=systemd-timesyncd'",
    "  grep -hE '^NTP=' /etc/systemd/timesyncd.conf /etc/systemd/timesyncd.conf.d/*.conf 2>/dev/null | sed 's/^NTP=//' | tr ' ' '\\n' | sed '/^$/d;s/^/NTP_SERVER=/' || true",
    "elif systemctl is-active --quiet ntp 2>/dev/null || systemctl is-active --quiet ntpd 2>/dev/null; then",
    "  echo 'NTP_SERVICE=ntpd'",
    "  grep -hE '^(server|pool)[[:space:]]+' /etc/ntp.conf /etc/ntpsec/ntp.conf 2>/dev/null | awk '{print \"NTP_SERVER=\"$2}' || true",
    "else",
    "  echo 'NTP_SERVICE=unknown'",
    "fi",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    skipProxy: true,
    meta: {
      category: "host",
      reason: "读取主机时间与时区配置",
      metadata: { action: "时间查询" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.trim()) {
    throw new Error(res.stderr.trim() || "读取时间配置失败。");
  }
  return parseHostTimeOutput(res.stdout);
}

export async function updateHostTime(
  hostId: string,
  input: UpdateHostTimeInput,
): Promise<HostTimeInfo> {
  const lines: string[] = ["set -eu"];

  if (input.timezone !== undefined) {
    const tz = input.timezone.trim();
    if (!TIMEZONE_REGEX.test(tz)) {
      throw new Error(`无效的时区名称: ${tz}`);
    }
    const qTz = shellQuote(tz);
    lines.push(
      `if [ ! -e "/usr/share/zoneinfo/${tz}" ]; then echo "时区文件不存在: ${tz}" >&2; exit 1; fi`,
      "if command -v timedatectl >/dev/null 2>&1; then",
      `  timedatectl set-timezone ${qTz}`,
      "else",
      `  ln -snf "/usr/share/zoneinfo/${tz}" /etc/localtime`,
      `  printf '%s\\n' ${qTz} > /etc/timezone`,
      "fi",
    );
  }

  if (input.ntpServers !== undefined) {
    const servers = input.ntpServers.map((s) => s.trim()).filter(Boolean);
    for (const srv of servers) {
      if (!NTP_SERVER_REGEX.test(srv)) {
        throw new Error(`无效的 NTP 服务器地址: ${srv}`);
      }
    }
    const joined = servers.join(" ");
    lines.push(
      "if systemctl is-active --quiet chrony 2>/dev/null || systemctl is-active --quiet chronyd 2>/dev/null; then",
      "  mkdir -p /etc/chrony/sources.d",
      "  : > /etc/chrony/sources.d/99-hnc.sources",
      ...servers.map(
        (s) =>
          `  printf 'server %s iburst\\n' ${shellQuote(s)} >> /etc/chrony/sources.d/99-hnc.sources`,
      ),
      "  systemctl restart chrony 2>/dev/null || systemctl restart chronyd 2>/dev/null || true",
      "else",
      "  mkdir -p /etc/systemd/timesyncd.conf.d",
      `  printf '[Time]\\nNTP=%s\\n' ${shellQuote(joined)} > /etc/systemd/timesyncd.conf.d/99-hnc.conf`,
      "  systemctl restart systemd-timesyncd 2>/dev/null || true",
      "fi",
    );
  }

  if (input.ntpEnabled !== undefined) {
    const flag = input.ntpEnabled ? "true" : "false";
    lines.push(
      "if command -v timedatectl >/dev/null 2>&1; then",
      `  timedatectl set-ntp ${flag}`,
      "fi",
    );
  }

  if (input.manualDateTime && input.ntpEnabled === false) {
    const dt = input.manualDateTime.trim();
    if (!DATETIME_REGEX.test(dt)) {
      throw new Error("手动时间格式必须为 YYYY-MM-DD HH:MM:SS。");
    }
    const qDt = shellQuote(dt);
    lines.push(
      "if command -v timedatectl >/dev/null 2>&1; then",
      `  timedatectl set-time ${qDt}`,
      "else",
      `  date -s ${qDt}`,
      "fi",
    );
  }

  if (lines.length === 1) {
    return getHostTimeInfo(hostId);
  }

  const res = await sshExecutor.exec(hostId, lines.join("\n"), {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: "更新主机时间与时区配置",
      metadata: { action: "更新时间与时区", target: input.timezone },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "更新时间与时区配置失败。");
  }

  return getHostTimeInfo(hostId);
}
