import { NextResponse } from "next/server";

import { getServerSession } from "../session";
import { getSystemStatus, IkuaiApiError, type IkuaiTarget } from "./ikuai-client";
import { getRouterRecord } from "./store";
import type { RouterConnectionTestResult, RouterRecord } from "./types";
import type { DhcpStaticBindingInput, StaticRouteInput } from "./types";

function readNum(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function parseStaticRouteInput(body: Record<string, unknown>): StaticRouteInput {
  return {
    name: (readString(body, "name") ?? readString(body, "tagname") ?? "").trim(),
    dstAddr: (readString(body, "dstAddr") ?? readString(body, "dst_addr") ?? "").trim(),
    gateway: (readString(body, "gateway") ?? "").trim(),
    netmask: readString(body, "netmask")?.trim() || undefined,
    interface: (readString(body, "interface") ?? "").trim(),
    priority: readNum(body.priority),
    comment: readString(body, "comment"),
    ipType: readString(body, "ipType") ?? readString(body, "ip_type"),
    enabled: parseBool(body.enabled, true),
  };
}

export function assertStaticRouteInput(input: StaticRouteInput): void {
  if (!input.name) throw new Error("静态路由名称为必填项。");
  if (!input.dstAddr) throw new Error("目的网络（dst_addr）为必填项。");
  if (!input.gateway) throw new Error("下一跳网关为必填项。");
  if (!input.interface) throw new Error("出口接口为必填项。");
}

export function parseDhcpStaticInput(body: Record<string, unknown>): DhcpStaticBindingInput {
  return {
    name: (readString(body, "name") ?? readString(body, "tagname") ?? "").trim(),
    ipAddr: (
      readString(body, "ipAddr") ??
      readString(body, "ip_addr") ??
      readString(body, "ip") ??
      ""
    ).trim(),
    mac: (readString(body, "mac") ?? readString(body, "mac_addr") ?? "").trim(),
    interface: (readString(body, "interface") ?? "").trim(),
    gateway: readString(body, "gateway")?.trim() || undefined,
    hostname: (readString(body, "hostname") ?? readString(body, "host_name"))?.trim() || undefined,
    comment: readString(body, "comment"),
    enabled: parseBool(body.enabled, true),
  };
}

export function assertDhcpStaticInput(input: DhcpStaticBindingInput): void {
  if (!input.ipAddr) throw new Error("保留 IP 地址为必填项。");
  if (!input.mac) throw new Error("MAC 地址为必填项。");
  if (!input.interface) throw new Error("所属接口（LAN）为必填项。");
}

/** 探测一台路由器（已存或未保存配置），永不抛错，返回结构化结果。 */
export async function probeConnection(target: IkuaiTarget): Promise<RouterConnectionTestResult> {
  const started = Date.now();
  try {
    const system = await getSystemStatus(target);
    return {
      ok: true,
      latencyMs: Date.now() - started,
      system,
      version: system.version,
      baseUrl: target.baseUrl,
    };
  } catch (err) {
    if (err instanceof IkuaiApiError) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: err.hint ? `${err.message}（${err.hint}）` : err.message,
        errorCode: err.code !== undefined ? String(err.code) : undefined,
      };
    }
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : "无法连接到路由器。",
    };
  }
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
}

/** 会话守卫：未登录返回 401 响应，否则返回 null。 */
export async function guardSession(): Promise<NextResponse | null> {
  const session = await getServerSession();
  return session ? null : unauthorized();
}

export type ResolvedRouter =
  | { ok: true; record: RouterRecord }
  | { ok: false; response: NextResponse };

export function resolveRouter(id: string): ResolvedRouter {
  const record = getRouterRecord(id);
  if (!record) {
    return {
      ok: false,
      response: NextResponse.json({ ok: false, error: "未找到该路由器配置。" }, { status: 404 }),
    };
  }
  return { ok: true, record };
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function readString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

/** 兼容布尔 / "yes"|"no"|"true"|"false" / 0|1 形式的开关字段。 */
export function parseBool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (["yes", "true", "1", "on"].includes(lower)) return true;
    if (["no", "false", "0", "off", ""].includes(lower)) return false;
  }
  if (typeof value === "number") return value !== 0;
  return fallback;
}

/**
 * 统一错误响应：iKuai 上游错误返回 502 并附带错误码/中文提示，
 * 本地校验（store/client 抛出的普通 Error）返回 400。
 */
export function toErrorResponse(err: unknown, fallback: string): NextResponse {
  if (err instanceof IkuaiApiError) {
    const message = err.hint ? `${err.message}（${err.hint}）` : err.message;
    return NextResponse.json({ ok: false, error: message, code: err.code }, { status: 502 });
  }
  const message = err instanceof Error && err.message ? err.message : fallback;
  return NextResponse.json({ ok: false, error: message }, { status: 400 });
}
