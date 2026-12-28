import { sshExecutor } from "./executor";

export type SshAcceptedSessionEntry = {
  id: string;
  timestamp: string;
  user: string;
  ip: string;
  port: string;
  method: string;
  detail?: string;
  pid?: string;
};

export type SshRejectedAttemptEntry = {
  id: string;
  timestamp: string;
  user: string;
  ip: string;
  port?: string;
  reason: string;
  rawMessage: string;
};

export type SshLogAuditReport = {
  hostId: string;
  source: "journalctl" | "auth.log" | "logread" | "none";
  collectedAt: string;
  accepted: SshAcceptedSessionEntry[];
  rejected: SshRejectedAttemptEntry[];
  summary: {
    acceptedCount: number;
    rejectedCount: number;
    uniqueAcceptedIps: number;
    uniqueRejectedIps: number;
    topRejectedIps: Array<{ ip: string; count: number }>;
    topRejectedUsers: Array<{ user: string; count: number }>;
  };
};

/**
 * 远程采集脚本：
 * 1. 优先使用 systemd `journalctl -u ssh -u sshd -o json` 输出标准 JSON Lines（精确微秒级时间戳 + 原始 MESSAGE，免受 locale 日期格式干扰）；
 * 2. 回退读取 `/var/log/auth.log` 或 `/var/log/secure`；
 * 3. 回退读取 OpenWrt / Dropbear `logread`。
 */
const SSH_LOG_COLLECT_SCRIPT = [
  'SUDO=""',
  'if [ "$(id -u)" != "0" ] && sudo -n true 2>/dev/null; then SUDO="sudo -n"; fi',
  "if command -v journalctl >/dev/null 2>&1; then",
  '  echo "__SRC=journalctl__"',
  "  $SUDO journalctl -u ssh -u sshd --no-pager -n 500 -o json 2>/dev/null",
  "elif [ -f /var/log/auth.log ]; then",
  '  echo "__SRC=auth.log__"',
  "  $SUDO tail -n 600 /var/log/auth.log 2>/dev/null",
  "elif [ -f /var/log/secure ]; then",
  '  echo "__SRC=auth.log__"',
  "  $SUDO tail -n 600 /var/log/secure 2>/dev/null",
  "elif command -v logread >/dev/null 2>&1; then",
  '  echo "__SRC=logread__"',
  '  logread 2>/dev/null | grep -E "sshd|dropbear" | tail -n 500',
  "else",
  '  echo "__SRC=none__"',
  "fi",
].join("\n");

// OpenSSH: Accepted publickey for xiehuijie from 192.168.10.127 port 51995 ssh2: ED25519 SHA256:...
const OPENSSH_ACCEPTED_RE =
  /^Accepted\s+(\S+)\s+for\s+(\S+)\s+from\s+(\S+)\s+port\s+(\d+)(?:\s+ssh2(?::\s*(.*))?)?/i;

// Dropbear: Password auth succeeded for 'root' from 192.168.1.100:54321
const DROPBEAR_ACCEPTED_RE =
  /^(Password|Pubkey)\s+auth\s+succeeded\s+for\s+'([^']+)'\s+from\s+([0-9a-fA-F:.]+):(\d+)/i;

// OpenSSH: Failed password for invalid user admin from 203.0.113.5 port 44322 ssh2
const OPENSSH_FAILED_RE =
  /^Failed\s+(\S+)\s+for\s+(invalid user\s+)?(\S+)\s+from\s+(\S+)\s+port\s+(\d+)/i;

// OpenSSH: Invalid user ubuntu from 198.51.100.9 port 39120
const OPENSSH_INVALID_USER_RE = /^Invalid\s+user\s+(\S+)\s+from\s+(\S+)(?:\s+port\s+(\d+))?/i;

// OpenSSH: Connection closed by authenticating user root 198.51.100.9 port 51122 [preauth]
const OPENSSH_PREAUTH_CLOSE_RE =
  /^(?:Connection closed|Disconnected from)\s+(?:by\s+)?(?:authenticating|invalid)\s+user\s+(\S+)\s+(\S+)\s+port\s+(\d+)/i;

// Dropbear: Bad password attempt for 'root' from 192.168.1.50:43122
const DROPBEAR_BAD_RE =
  /^(?:Bad password attempt|Login attempt for nonexistent user).*?(?:'([^']+)')?\s+from\s+([0-9a-fA-F:.]+):(\d+)/i;

type NormalizedLogLine = {
  timestamp: string;
  pid?: string;
  message: string;
};

function parseSyslogLines(lines: string[]): NormalizedLogLine[] {
  const result: NormalizedLogLine[] = [];
  // 形如: Dec 11 01:04:38 host sshd[1234]: Accepted ... 或 2026-12-11T01:04:38+08:00 host sshd[1234]: ...
  const isoSyslogRe = /^(\d{4}-\d{2}-\d{2}T\S+)\s+\S+\s+\S+?(?:\[(\d+)\])?:\s+(.*)$/;
  const bsdSyslogRe =
    /^([A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2})\s+\S+\s+\S+?(?:\[(\d+)\])?:\s+(.*)$/;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const isoMatch = isoSyslogRe.exec(trimmed);
    if (isoMatch) {
      result.push({ timestamp: isoMatch[1], pid: isoMatch[2], message: isoMatch[3] });
      continue;
    }
    const bsdMatch = bsdSyslogRe.exec(trimmed);
    if (bsdMatch) {
      result.push({ timestamp: bsdMatch[1], pid: bsdMatch[2], message: bsdMatch[3] });
    }
  }
  return result;
}

function parseJournalJsonLines(lines: string[]): NormalizedLogLine[] {
  const result: NormalizedLogLine[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const obj = JSON.parse(trimmed) as {
        MESSAGE?: unknown;
        __REALTIME_TIMESTAMP?: unknown;
        SYSLOG_PID?: unknown;
        _PID?: unknown;
      };
      if (typeof obj.MESSAGE !== "string") continue;
      const usec = Number(obj.__REALTIME_TIMESTAMP);
      const timestamp = Number.isFinite(usec)
        ? new Date(Math.floor(usec / 1000)).toISOString()
        : new Date().toISOString();
      const pid =
        typeof obj.SYSLOG_PID === "string"
          ? obj.SYSLOG_PID
          : typeof obj._PID === "string"
            ? obj._PID
            : undefined;
      result.push({ timestamp, pid, message: obj.MESSAGE });
    } catch {
      // ignore malformed line
    }
  }
  return result;
}

export function parseSshAuditOutput(hostId: string, rawOutput: string): SshLogAuditReport {
  const lines = rawOutput.split(/\r?\n/);
  const headerLine =
    lines.find((l) => l.startsWith("__SRC=") && l.endsWith("__")) ?? "__SRC=none__";
  const sourceRaw = headerLine.replace(/^__SRC=/, "").replace(/__$/, "");
  const source: SshLogAuditReport["source"] =
    sourceRaw === "journalctl" || sourceRaw === "auth.log" || sourceRaw === "logread"
      ? sourceRaw
      : "none";

  const bodyLines = lines.filter((l) => !l.startsWith("__SRC="));
  const normalized =
    source === "journalctl" ? parseJournalJsonLines(bodyLines) : parseSyslogLines(bodyLines);

  const accepted: SshAcceptedSessionEntry[] = [];
  const rejected: SshRejectedAttemptEntry[] = [];

  normalized.forEach((entry, idx) => {
    const msg = entry.message.trim();

    const accOpenSsh = OPENSSH_ACCEPTED_RE.exec(msg);
    if (accOpenSsh) {
      accepted.push({
        id: `acc-${idx}`,
        timestamp: entry.timestamp,
        method: accOpenSsh[1],
        user: accOpenSsh[2],
        ip: accOpenSsh[3],
        port: accOpenSsh[4],
        detail: accOpenSsh[5]?.trim() || undefined,
        pid: entry.pid,
      });
      return;
    }

    const accDropbear = DROPBEAR_ACCEPTED_RE.exec(msg);
    if (accDropbear) {
      accepted.push({
        id: `acc-${idx}`,
        timestamp: entry.timestamp,
        method: accDropbear[1].toLowerCase(),
        user: accDropbear[2],
        ip: accDropbear[3],
        port: accDropbear[4],
        pid: entry.pid,
      });
      return;
    }

    const failedOpenSsh = OPENSSH_FAILED_RE.exec(msg);
    if (failedOpenSsh) {
      const isInvalid = Boolean(failedOpenSsh[2]);
      rejected.push({
        id: `rej-${idx}`,
        timestamp: entry.timestamp,
        user: failedOpenSsh[3],
        ip: failedOpenSsh[4],
        port: failedOpenSsh[5],
        reason: isInvalid ? `不存在的用户 (${failedOpenSsh[1]})` : `认证失败 (${failedOpenSsh[1]})`,
        rawMessage: msg,
      });
      return;
    }

    const invalidUser = OPENSSH_INVALID_USER_RE.exec(msg);
    if (invalidUser) {
      rejected.push({
        id: `rej-${idx}`,
        timestamp: entry.timestamp,
        user: invalidUser[1],
        ip: invalidUser[2],
        port: invalidUser[3],
        reason: "非法用户名探测",
        rawMessage: msg,
      });
      return;
    }

    const preauthClose = OPENSSH_PREAUTH_CLOSE_RE.exec(msg);
    if (preauthClose) {
      rejected.push({
        id: `rej-${idx}`,
        timestamp: entry.timestamp,
        user: preauthClose[1],
        ip: preauthClose[2],
        port: preauthClose[3],
        reason: "握手认证前主动断开 [preauth]",
        rawMessage: msg,
      });
      return;
    }

    const dropbearBad = DROPBEAR_BAD_RE.exec(msg);
    if (dropbearBad) {
      rejected.push({
        id: `rej-${idx}`,
        timestamp: entry.timestamp,
        user: dropbearBad[1] || "unknown",
        ip: dropbearBad[2],
        port: dropbearBad[3],
        reason: "认证口令错误",
        rawMessage: msg,
      });
    }
  });

  // 按时间倒序排列（最新记录排在最前）
  accepted.reverse();
  rejected.reverse();

  const rejIpCounter = new Map<string, number>();
  const rejUserCounter = new Map<string, number>();
  for (const item of rejected) {
    rejIpCounter.set(item.ip, (rejIpCounter.get(item.ip) ?? 0) + 1);
    rejUserCounter.set(item.user, (rejUserCounter.get(item.user) ?? 0) + 1);
  }

  const topRejectedIps = Array.from(rejIpCounter.entries())
    .map(([ip, count]) => ({ ip, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const topRejectedUsers = Array.from(rejUserCounter.entries())
    .map(([user, count]) => ({ user, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  return {
    hostId,
    source,
    collectedAt: new Date().toISOString(),
    accepted: accepted.slice(0, 120),
    rejected: rejected.slice(0, 150),
    summary: {
      acceptedCount: accepted.length,
      rejectedCount: rejected.length,
      uniqueAcceptedIps: new Set(accepted.map((a) => a.ip)).size,
      uniqueRejectedIps: rejIpCounter.size,
      topRejectedIps,
      topRejectedUsers,
    },
  };
}

export async function collectHostSshAuditLogs(hostId: string): Promise<SshLogAuditReport> {
  const execResult = await sshExecutor.exec(hostId, SSH_LOG_COLLECT_SCRIPT, {
    meta: {
      category: "host",
      kind: "task",
      reason: "采集主机 SSH 登录与拦截审计日志",
      metadata: { action: "登录日志审计" },
    },
  });
  return parseSshAuditOutput(hostId, execResult.stdout);
}
