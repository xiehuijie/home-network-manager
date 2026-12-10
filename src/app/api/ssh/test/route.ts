import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { testSshHostConnection } from "@/lib/ssh/client";
import { getSshHostRecord } from "@/lib/ssh/store";
import type { SshAuthType, SshFingerprintPolicy, SshHostRecord } from "@/lib/ssh/types";

export const runtime = "nodejs";

/**
 * 支持在主机新建/编辑弹窗内直接测试尚未保存的表单配置：
 * 若传入 hostId 且未重新填写密码/私钥，自动回退读取已保存记录中的凭据。
 */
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

  const existingId =
    typeof body.hostId === "string" && body.hostId.trim() ? body.hostId.trim() : null;
  const existing = existingId ? getSshHostRecord(existingId) : null;

  const host = typeof body.host === "string" ? body.host.trim() : (existing?.host ?? "");
  const username =
    typeof body.username === "string" ? body.username.trim() : (existing?.username ?? "");
  const port =
    typeof body.port === "number" ? body.port : Number(body.port ?? existing?.port ?? 22);
  const authType: SshAuthType =
    body.authType === "privateKey"
      ? "privateKey"
      : body.authType === "password"
        ? "password"
        : (existing?.authType ?? "password");
  const fingerprintPolicy: SshFingerprintPolicy =
    body.fingerprintPolicy === "tofu"
      ? "tofu"
      : body.fingerprintPolicy === "strict"
        ? "strict"
        : (existing?.fingerprintPolicy ?? "strict");

  const rawPassword = typeof body.password === "string" ? body.password : "";
  const rawPrivateKey = typeof body.privateKey === "string" ? body.privateKey : "";
  const rawPassphrase = typeof body.passphrase === "string" ? body.passphrase : "";
  const trustedFingerprint =
    typeof body.trustedFingerprint === "string"
      ? body.trustedFingerprint.trim() || undefined
      : existing?.trustedFingerprint;

  if (!host || !username) {
    return NextResponse.json({ ok: false, error: "请先填写主机地址和用户名。" }, { status: 400 });
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return NextResponse.json(
      { ok: false, error: "SSH 端口必须在 1 ~ 65535 之间。" },
      { status: 400 },
    );
  }

  const password = authType === "password" ? rawPassword || existing?.password : undefined;
  const privateKey = authType === "privateKey" ? rawPrivateKey || existing?.privateKey : undefined;
  const passphrase = authType === "privateKey" ? rawPassphrase || existing?.passphrase : undefined;

  if (authType === "password" && !password) {
    return NextResponse.json({ ok: false, error: "请先填写 SSH 登录密码。" }, { status: 400 });
  }
  if (authType === "privateKey" && !privateKey) {
    return NextResponse.json({ ok: false, error: "请先填写 SSH 私钥内容。" }, { status: 400 });
  }

  const probeRecord: SshHostRecord = {
    id: existing?.id ?? "probe",
    name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : host,
    host,
    port,
    username,
    authType,
    password,
    privateKey,
    passphrase,
    trustedFingerprint,
    fingerprintPolicy,
    tags: [],
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: existing?.updatedAt ?? new Date().toISOString(),
  };

  const result = await testSshHostConnection(probeRecord);
  return NextResponse.json({ ok: true, result });
}
