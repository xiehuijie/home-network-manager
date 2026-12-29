import { NextResponse } from "next/server";

import { pruneLanServicesForHost } from "@/lib/lan-proxy/registry";
import { pruneOrphanedMeshHosts } from "@/lib/mesh/store";
import { pruneOrphanedProxyHosts } from "@/lib/proxy/store";
import { pruneOrphanedServiceHosts } from "@/lib/services/store";
import { getServerSession } from "@/lib/session";
import { parseSshEndpointInputs } from "@/lib/ssh/endpoints";
import { syncDockerDaemonProxyOnHost } from "@/lib/software/adapters/debian/software/docker";
import { sshHostMonitor } from "@/lib/ssh/monitor";
import { sshSessionManager } from "@/lib/ssh/session-manager";
import {
  deleteSshHost,
  getSshHostPublic,
  listSshHostRecords,
  updateSshHost,
} from "@/lib/ssh/store";
import type { SshAuthType, SshFingerprintPolicy } from "@/lib/ssh/types";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  const host = getSshHostPublic(id);
  if (!host) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, host });
}

export async function PATCH(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const patch: Parameters<typeof updateSshHost>[1] = {};
  if (typeof body.name === "string") patch.name = body.name;
  const endpoints = parseSshEndpointInputs(body.endpoints);
  if (endpoints !== undefined) patch.endpoints = endpoints;
  if (typeof body.host === "string") patch.host = body.host;
  if (body.port !== undefined) {
    const port = typeof body.port === "number" ? body.port : Number(body.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return NextResponse.json(
        { ok: false, error: "SSH 端口必须在 1 ~ 65535 之间。" },
        { status: 400 },
      );
    }
    patch.port = port;
  }
  if (typeof body.username === "string") patch.username = body.username;
  if (body.authType === "password" || body.authType === "privateKey") {
    patch.authType = body.authType as SshAuthType;
  }
  if (typeof body.password === "string") patch.password = body.password;
  if (typeof body.privateKey === "string") patch.privateKey = body.privateKey;
  if (typeof body.passphrase === "string") patch.passphrase = body.passphrase;
  if (typeof body.trustedFingerprint === "string") {
    patch.trustedFingerprint = body.trustedFingerprint;
  }
  if (body.fingerprintPolicy === "strict" || body.fingerprintPolicy === "tofu") {
    patch.fingerprintPolicy = body.fingerprintPolicy as SshFingerprintPolicy;
  }
  if (Array.isArray(body.tags)) {
    patch.tags = body.tags.filter((item): item is string => typeof item === "string");
  }
  if (typeof body.description === "string") patch.description = body.description;
  if (body.proxy !== undefined) {
    if (body.proxy === null) {
      patch.proxy = null;
    } else if (typeof body.proxy === "object") {
      const p = body.proxy as Record<string, unknown>;
      patch.proxy = {
        enabled: Boolean(p.enabled),
        url: typeof p.url === "string" ? p.url : "",
        noProxy: typeof p.noProxy === "string" ? p.noProxy : undefined,
      };
    }
  }

  let updated;
  try {
    updated = updateSshHost(id, patch);
  } catch (error) {
    const message = error instanceof Error ? error.message : "主机配置参数无效。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
  if (!updated) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  sshHostMonitor.handleHostConfigChanged(id);

  if (body.proxy !== undefined) {
    void syncDockerDaemonProxyOnHost(id);
  }

  return NextResponse.json({ ok: true, host: updated });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  sshSessionManager.closeSessionsByHost(id);
  sshHostMonitor.handleHostDeleted(id);

  const deleted = deleteSshHost(id);
  if (!deleted) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  // 同步清理组网、透明代理、服务工作区与内网代理注册表中对该已删除主机的引用
  const validHostIds = new Set(listSshHostRecords().map((h) => h.id));
  pruneOrphanedMeshHosts(validHostIds);
  pruneOrphanedProxyHosts(validHostIds);
  pruneOrphanedServiceHosts(validHostIds);
  pruneLanServicesForHost(id);

  return NextResponse.json({ ok: true });
}
