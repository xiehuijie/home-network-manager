import { sshExecutor } from "../ssh/executor";

import type { HostnameInfo, UpdateHostnameInput } from "./types";

const HOSTNAME_REGEX =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export function validateHostname(hostname: string): string {
  const trimmed = hostname.trim();
  if (!trimmed || trimmed.length > 253) {
    throw new Error("主机名长度必须在 1~253 个字符之间。");
  }
  if (!HOSTNAME_REGEX.test(trimmed)) {
    throw new Error("主机名仅允许字母、数字、连字符（-）和点号（.），且不能以连字符开头或结尾。");
  }
  return trimmed;
}

export function parseHostnameProbeOutput(output: string): HostnameInfo {
  const lines = output.split(/\r?\n/);
  const map = new Map<string, string>();
  let hasHostnamectl = false;

  for (const line of lines) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key === "HAS_HOSTNAMECTL") {
      hasHostnamectl = val === "1";
    } else if (val) {
      map.set(key, val);
    }
  }

  const fallbackHostname = map.get("HOSTNAME") ?? map.get("Static hostname") ?? "";
  return {
    hostname: fallbackHostname,
    staticHostname: map.get("Static hostname") ?? (fallbackHostname || undefined),
    prettyHostname: map.get("Pretty hostname"),
    operatingSystem: map.get("Operating System") ?? map.get("OS_PRETTY"),
    kernel: map.get("Kernel") ?? map.get("KERNEL"),
    architecture: map.get("Architecture") ?? map.get("ARCH"),
    virtualization: map.get("Virtualization"),
    hasHostnamectl,
  };
}

export async function getHostHostnameInfo(hostId: string): Promise<HostnameInfo> {
  const script = [
    'echo "HOSTNAME=$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null || true)"',
    'echo "KERNEL=$(uname -sr 2>/dev/null || true)"',
    'echo "ARCH=$(uname -m 2>/dev/null || true)"',
    'if [ -f /etc/os-release ]; then . /etc/os-release 2>/dev/null || true; echo "OS_PRETTY=${PRETTY_NAME:-}"; fi',
    "if command -v hostnamectl >/dev/null 2>&1; then",
    "  echo 'HAS_HOSTNAMECTL=1'",
    "  hostnamectl status 2>/dev/null | sed -n 's/^[[:space:]]*\\([^:]*\\):[[:space:]]*\\(.*\\)$/\\1=\\2/p' || true",
    "else",
    "  echo 'HAS_HOSTNAMECTL=0'",
    "fi",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    skipProxy: true,
    meta: {
      category: "host",
      reason: "读取主机名与系统信息",
      metadata: { action: "主机名查询" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.trim()) {
    throw new Error(res.stderr.trim() || "读取主机名信息失败。");
  }
  return parseHostnameProbeOutput(res.stdout);
}

function shellQuote(val: string): string {
  return `'${val.replaceAll("'", "'\\''")}'`;
}

export async function updateHostHostname(
  hostId: string,
  input: UpdateHostnameInput,
): Promise<HostnameInfo> {
  const nextHostname = validateHostname(input.hostname);
  const syncEtcHosts = input.syncEtcHosts !== false;
  const quoted = shellQuote(nextHostname);

  const lines = [
    "set -eu",
    `NEW_HN=${quoted}`,
    "OLD_HN=$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null || true)",
    "if command -v hostnamectl >/dev/null 2>&1; then",
    '  hostnamectl set-hostname "$NEW_HN"',
    "else",
    "  printf '%s\\n' \"$NEW_HN\" > /etc/hostname",
    '  hostname "$NEW_HN" 2>/dev/null || true',
    "fi",
  ];

  if (syncEtcHosts) {
    lines.push(
      "if [ -f /etc/hosts ]; then",
      "  cp /etc/hosts /etc/hosts.hnc.bak 2>/dev/null || true",
      "  if grep -qE '^127\\.0\\.1\\.1[[:space:]]+' /etc/hosts; then",
      '    sed -i -E "s/^(127\\.0\\.1\\.1[[:space:]]+).*$/\\1$NEW_HN/" /etc/hosts',
      "  else",
      "    printf '127.0.1.1\\t%s\\n' \"$NEW_HN\" >> /etc/hosts",
      "  fi",
      "fi",
    );
  }

  const res = await sshExecutor.exec(hostId, lines.join("\n"), {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `修改主机名为 ${nextHostname}`,
      metadata: { action: "修改主机名", target: nextHostname },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "修改主机名失败。");
  }

  return getHostHostnameInfo(hostId);
}
