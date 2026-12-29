import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshHostMonitor } from "@/lib/ssh/monitor";
import { parseSshEndpointInputs } from "@/lib/ssh/endpoints";
import { createSshHost, listSshHosts } from "@/lib/ssh/store";
import type { SshAuthType, SshFingerprintPolicy } from "@/lib/ssh/types";

export const runtime = "nodejs";

export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const hosts = listSshHosts();
  return NextResponse.json({ ok: true, hosts });
}

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const host = typeof body.host === "string" ? body.host.trim() : "";
  const endpoints = parseSshEndpointInputs(body.endpoints);
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const authType: SshAuthType = body.authType === "privateKey" ? "privateKey" : "password";
  const fingerprintPolicy: SshFingerprintPolicy =
    body.fingerprintPolicy === "tofu" ? "tofu" : "strict";
  const port = typeof body.port === "number" ? body.port : Number(body.port ?? 22);
  const password = typeof body.password === "string" ? body.password : undefined;
  const privateKey = typeof body.privateKey === "string" ? body.privateKey : undefined;
  const passphrase = typeof body.passphrase === "string" ? body.passphrase : undefined;
  const trustedFingerprint =
    typeof body.trustedFingerprint === "string" ? body.trustedFingerprint : undefined;
  const description = typeof body.description === "string" ? body.description : undefined;
  const tags = Array.isArray(body.tags)
    ? body.tags.filter((item): item is string => typeof item === "string")
    : [];

  if (!name || (!host && !endpoints?.length) || !username) {
    return NextResponse.json(
      { ok: false, error: "主机名称、连接入口与用户名均为必填项。" },
      { status: 400 },
    );
  }

  if (
    (!endpoints || endpoints.length === 0) &&
    (!Number.isInteger(port) || port < 1 || port > 65535)
  ) {
    return NextResponse.json(
      { ok: false, error: "SSH 端口必须在 1 ~ 65535 之间。" },
      { status: 400 },
    );
  }

  if (authType === "password" && !password) {
    return NextResponse.json(
      { ok: false, error: "密码认证模式需要填写登录密码。" },
      { status: 400 },
    );
  }

  if (authType === "privateKey" && !privateKey) {
    return NextResponse.json(
      { ok: false, error: "私钥认证模式需要填写私钥内容。" },
      { status: 400 },
    );
  }

  let created;
  try {
    created = createSshHost({
      name,
      ...(endpoints && endpoints.length > 0 ? { endpoints } : { host, port }),
      username,
      authType,
      password,
      privateKey,
      passphrase,
      trustedFingerprint,
      fingerprintPolicy,
      tags,
      description,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "连接入口配置无效。" },
      { status: 400 },
    );
  }

  sshHostMonitor.handleHostConfigChanged(created.id);

  return NextResponse.json({ ok: true, host: created }, { status: 201 });
}
