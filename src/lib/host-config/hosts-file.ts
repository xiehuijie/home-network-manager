import { sshExecutor } from "../ssh/executor";

import type { HostsFileEntry, HostsFileSnapshot, UpdateHostsFileInput } from "./types";

const IP_TOKEN_REGEX = /^[0-9a-fA-F:.%]+$/;
const HOSTNAME_TOKEN_REGEX = /^[a-zA-Z0-9._-]+$/;

/**
 * 解析 /etc/hosts 内容为结构化条目列表。
 * 支持识别以 `#` 开头的禁用条目（格式 `# <ip> <host1> [host2] [# comment]`）。
 */
export function parseHostsFile(raw: string): HostsFileEntry[] {
  const entries: HostsFileEntry[] = [];
  const lines = raw.replaceAll("\r\n", "\n").split("\n");

  lines.forEach((rawLine, index) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let enabled = true;
    let body = trimmed;

    if (trimmed.startsWith("#")) {
      const uncommented = trimmed.replace(/^#+\s*/, "");
      const firstToken = uncommented.split(/\s+/)[0] ?? "";
      // 仅当注释行首字段像 IPv4/IPv6 地址时视作禁用的 hosts 条目，普通说明注释跳过
      if (
        (firstToken.includes(".") || firstToken.includes(":")) &&
        IP_TOKEN_REGEX.test(firstToken)
      ) {
        enabled = false;
        body = uncommented;
      } else {
        return;
      }
    }

    let comment: string | undefined;
    const hashIdx = body.indexOf("#");
    if (hashIdx >= 0) {
      comment = body.slice(hashIdx + 1).trim() || undefined;
      body = body.slice(0, hashIdx).trim();
    }

    const tokens = body.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) return;

    const [ip, ...hostnames] = tokens;
    if (!ip || !IP_TOKEN_REGEX.test(ip)) return;

    entries.push({
      id: `h-${index}-${ip}`,
      ip,
      hostnames,
      comment,
      enabled,
    });
  });

  return entries;
}

export function validateHostsEntry(entry: Omit<HostsFileEntry, "id">): void {
  const ip = entry.ip.trim();
  if (!ip || (!ip.includes(".") && !ip.includes(":")) || !IP_TOKEN_REGEX.test(ip)) {
    throw new Error(`无效的 IP 地址: ${entry.ip}`);
  }
  const hosts = entry.hostnames.map((h) => h.trim()).filter(Boolean);
  if (hosts.length === 0) {
    throw new Error(`IP ${ip} 至少需要配置一个主机名。`);
  }
  for (const h of hosts) {
    if (!HOSTNAME_TOKEN_REGEX.test(h)) {
      throw new Error(`无效的主机名: ${h}`);
    }
  }
}

export function serializeHostsEntries(entries: Omit<HostsFileEntry, "id">[]): string {
  const lines: string[] = ["# Managed by Home Network Console", "# IP Address\tHostnames", ""];

  for (const entry of entries) {
    validateHostsEntry(entry);
    const ip = entry.ip.trim();
    const hostnames = entry.hostnames
      .map((h) => h.trim())
      .filter(Boolean)
      .join(" ");
    const commentPart = entry.comment?.trim() ? ` # ${entry.comment.trim()}` : "";
    const prefix = entry.enabled ? "" : "# ";
    lines.push(`${prefix}${ip}\t${hostnames}${commentPart}`);
  }

  return `${lines.join("\n")}\n`;
}

export async function getHostHostsFile(hostId: string): Promise<HostsFileSnapshot> {
  const res = await sshExecutor.exec(hostId, "cat /etc/hosts 2>/dev/null || true", {
    skipProxy: true,
    meta: {
      category: "host",
      reason: "读取 /etc/hosts",
      metadata: { action: "读取 Hosts", filePath: "/etc/hosts" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout) {
    throw new Error(res.stderr.trim() || "读取 /etc/hosts 失败。");
  }

  const raw = res.stdout;
  return {
    path: "/etc/hosts",
    raw,
    entries: parseHostsFile(raw),
  };
}

export async function updateHostHostsFile(
  hostId: string,
  input: UpdateHostsFileInput,
): Promise<HostsFileSnapshot> {
  const content =
    input.mode === "structured"
      ? serializeHostsEntries(input.entries)
      : `${input.raw.replaceAll("\r\n", "\n").trimEnd()}\n`;

  if (Buffer.byteLength(content, "utf8") > 512 * 1024) {
    throw new Error("/etc/hosts 内容过大（超过 512KB）。");
  }

  const b64 = Buffer.from(content, "utf8").toString("base64");
  const script = [
    "set -eu",
    "cp /etc/hosts /etc/hosts.hnc.bak 2>/dev/null || true",
    `printf '%s' '${b64}' | base64 -d > /etc/hosts.hnc.tmp`,
    "chmod 644 /etc/hosts.hnc.tmp",
    "mv /etc/hosts.hnc.tmp /etc/hosts",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: "更新 /etc/hosts 配置",
      metadata: { action: "更新 Hosts", filePath: "/etc/hosts" },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "写入 /etc/hosts 失败。");
  }

  return getHostHostsFile(hostId);
}
