import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { testSshHostConnection } from "@/lib/ssh/client";
import { normalizeSshEndpoints, primarySshEndpoint } from "@/lib/ssh/endpoints";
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

  const endpointId = typeof body.endpointId === "string" ? body.endpointId.trim() : "";
  const rawFormEndpoints = Array.isArray(body.endpoints) ? body.endpoints : [];
  const selectedFormEndpoint =
    (typeof body.endpoint === "object" && body.endpoint !== null ? body.endpoint : undefined) ??
    (endpointId
      ? rawFormEndpoints.find(
          (item) =>
            typeof item === "object" &&
            item !== null &&
            (item as { id?: unknown }).id === endpointId,
        )
      : undefined);
  const savedEndpoint =
    (endpointId ? existing?.endpoints.find((endpoint) => endpoint.id === endpointId) : undefined) ??
    (existing ? primarySshEndpoint(existing.endpoints) : undefined);

  let testedEndpoints: SshHostRecord["endpoints"];
  try {
    if (selectedFormEndpoint && typeof selectedFormEndpoint === "object") {
      const value = selectedFormEndpoint as Record<string, unknown>;
      testedEndpoints = normalizeSshEndpoints([
        {
          id: typeof value.id === "string" ? value.id : undefined,
          label: typeof value.label === "string" ? value.label : undefined,
          host: typeof value.host === "string" ? value.host : "",
          port: typeof value.port === "number" ? value.port : Number(value.port ?? 22),
          scope: value.scope === "public" ? "public" : value.scope === "lan" ? "lan" : undefined,
          enabled: true,
        },
      ]);
    } else if (typeof body.host === "string" && body.host.trim()) {
      testedEndpoints = normalizeSshEndpoints([
        {
          id: savedEndpoint?.id,
          host: body.host,
          port:
            typeof body.port === "number"
              ? body.port
              : Number(body.port ?? savedEndpoint?.port ?? 22),
          scope: savedEndpoint?.scope,
          enabled: true,
        },
      ]);
    } else if (savedEndpoint) {
      testedEndpoints = [savedEndpoint];
    } else {
      throw new Error("请至少填写一个 SSH 入口地址。");
    }
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "SSH 入口配置无效。" },
      { status: 400 },
    );
  }

  const testedEndpoint = testedEndpoints[0];
  const host = testedEndpoint.host;
  const username =
    typeof body.username === "string" ? body.username.trim() : (existing?.username ?? "");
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

  if (!username) {
    return NextResponse.json({ ok: false, error: "请先填写用户名。" }, { status: 400 });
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
    endpoints: [{ ...testedEndpoint, enabled: true }],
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
