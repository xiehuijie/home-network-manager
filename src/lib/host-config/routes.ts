import { isValidIp, isValidIpOrCidr } from "../net/ip";
import { sshExecutor } from "../ssh/executor";

import type { AddHostRouteInput, DeleteHostRouteInput, HostRouteEntry } from "./types";

const DEV_REGEX = /^[a-zA-Z0-9._:@-]+$/;

function isValidRouteDestination(dst: string): boolean {
  return dst === "default" || isValidIpOrCidr(dst);
}

type IpRouteJsonItem = {
  dst?: string;
  gateway?: string;
  dev?: string;
  protocol?: string;
  scope?: string;
  prefsrc?: string;
  metric?: number;
  table?: string | number;
};

export function parseIpRouteJson(raw: string, family: "ipv4" | "ipv6"): HostRouteEntry[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) return [];
    const results: HostRouteEntry[] = [];
    for (const item of parsed as IpRouteJsonItem[]) {
      const dst = item.dst ?? "default";
      results.push({
        family,
        destination: dst,
        gateway: item.gateway,
        dev: item.dev,
        protocol: item.protocol,
        scope: item.scope,
        prefsrc: item.prefsrc,
        metric: typeof item.metric === "number" ? item.metric : undefined,
        table: item.table !== undefined ? String(item.table) : "main",
        isDefault: dst === "default" || dst === "0.0.0.0/0" || dst === "::/0",
      });
    }
    return results;
  } catch {
    return parseIpRouteText(trimmed, family);
  }
}

export function parseIpRouteText(raw: string, family: "ipv4" | "ipv6"): HostRouteEntry[] {
  const entries: HostRouteEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    const dst = tokens[0] ?? "";
    if (!dst) continue;

    let gateway: string | undefined;
    let dev: string | undefined;
    let protocol: string | undefined;
    let scope: string | undefined;
    let prefsrc: string | undefined;
    let metric: number | undefined;

    for (let i = 1; i < tokens.length - 1; i++) {
      const k = tokens[i];
      const v = tokens[i + 1];
      if (k === "via") {
        gateway = v;
        i++;
      } else if (k === "dev") {
        dev = v;
        i++;
      } else if (k === "proto") {
        protocol = v;
        i++;
      } else if (k === "scope") {
        scope = v;
        i++;
      } else if (k === "src") {
        prefsrc = v;
        i++;
      } else if (k === "metric") {
        const parsed = Number.parseInt(v, 10);
        if (Number.isFinite(parsed)) metric = parsed;
        i++;
      }
    }

    entries.push({
      family,
      destination: dst,
      gateway,
      dev,
      protocol,
      scope,
      prefsrc,
      metric,
      table: "main",
      isDefault: dst === "default" || dst === "0.0.0.0/0" || dst === "::/0",
    });
  }
  return entries;
}

export async function listHostRoutes(hostId: string): Promise<HostRouteEntry[]> {
  const script = [
    "echo '___V4_BEGIN___'",
    "ip -j -4 route show 2>/dev/null || ip -4 route show 2>/dev/null || true",
    "echo '___V4_END___'",
    "echo '___V6_BEGIN___'",
    "ip -j -6 route show 2>/dev/null || ip -6 route show 2>/dev/null || true",
    "echo '___V6_END___'",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    skipProxy: true,
    meta: {
      category: "host",
      reason: "读取主机路由表",
      metadata: { action: "路由表查询" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.trim()) {
    throw new Error(res.stderr.trim() || "读取路由表失败。");
  }

  const v4Match = /___V4_BEGIN___\r?\n([\s\S]*?)___V4_END___/.exec(res.stdout);
  const v6Match = /___V6_BEGIN___\r?\n([\s\S]*?)___V6_END___/.exec(res.stdout);

  return [
    ...parseIpRouteJson(v4Match?.[1] ?? "", "ipv4"),
    ...parseIpRouteJson(v6Match?.[1] ?? "", "ipv6"),
  ];
}

function buildRouteArgs(input: {
  family: "ipv4" | "ipv6";
  destination: string;
  gateway?: string;
  dev?: string;
  metric?: number;
}): string[] {
  const dst = input.destination.trim();
  if (!dst || !isValidRouteDestination(dst)) {
    throw new Error(`无效的目标网段: ${input.destination}`);
  }

  const args: string[] = [dst];

  if (input.gateway?.trim()) {
    const gw = input.gateway.trim();
    if (!isValidIp(gw)) {
      throw new Error(`无效的网关地址: ${gw}`);
    }
    args.push("via", gw);
  }

  if (input.dev?.trim()) {
    const dev = input.dev.trim();
    if (!DEV_REGEX.test(dev)) {
      throw new Error(`无效的网卡名称: ${dev}`);
    }
    args.push("dev", dev);
  }

  if (input.metric !== undefined) {
    const metric = Math.floor(input.metric);
    if (!Number.isFinite(metric) || metric < 0 || metric > 65535) {
      throw new Error("Metric 必须为 0~65535 之间的整数。");
    }
    args.push("metric", String(metric));
  }

  return args;
}

export async function addHostRoute(
  hostId: string,
  input: AddHostRouteInput,
): Promise<HostRouteEntry[]> {
  if (!input.gateway?.trim() && !input.dev?.trim()) {
    throw new Error("新增路由至少需要指定网关（via）或出接口（dev）之一。");
  }
  const flag = input.family === "ipv6" ? "-6" : "-4";
  const args = buildRouteArgs(input);
  const cmd = `ip ${flag} route replace ${args.join(" ")}`;

  const res = await sshExecutor.exec(hostId, cmd, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `新增静态路由 ${input.destination}`,
      metadata: { action: "新增路由", target: input.destination },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "新增路由失败。");
  }

  return listHostRoutes(hostId);
}

export async function deleteHostRoute(
  hostId: string,
  input: DeleteHostRouteInput,
): Promise<HostRouteEntry[]> {
  const flag = input.family === "ipv6" ? "-6" : "-4";
  const args = buildRouteArgs(input);
  const cmd = `ip ${flag} route del ${args.join(" ")}`;

  const res = await sshExecutor.exec(hostId, cmd, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `删除路由 ${input.destination}`,
      metadata: { action: "删除路由", target: input.destination },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "删除路由失败。");
  }

  return listHostRoutes(hostId);
}
