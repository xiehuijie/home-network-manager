import { NextResponse } from "next/server";
import { z } from "zod";

import {
  addAuthorizedKey,
  generateUserSshKeyPair,
  getHostSshConfig,
  removeAuthorizedKey,
  updateHostSshDaemonConfig,
} from "@/lib/host-config/ssh-config";
import type { UpdateSshDaemonConfigInput } from "@/lib/host-config/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

const postKeySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("generate-keypair"),
    user: z.string().min(1),
    algorithm: z.enum(["ed25519", "rsa-4096"]).default("ed25519"),
    comment: z.string().max(128).optional(),
    passphrase: z.string().max(256).optional(),
    autoAuthorize: z.boolean().optional(),
    syncToHostCredential: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("add-key"),
    user: z.string().min(1),
    publicKey: z.string().min(1),
  }),
]);

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const snapshot = await getHostSshConfig(id);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取 SSH 配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as UpdateSshDaemonConfigInput | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
    }
    const snapshot = await updateHostSshDaemonConfig(id, body);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "更新 SSH 服务配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") {
      return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
    }

    // 兼容旧格式：未传 action 时默认为 add-key
    const normalized = "action" in raw ? raw : { action: "add-key", ...raw };
    const parsed = postKeySchema.safeParse(normalized);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "请提供合法的用户名和密钥参数。" },
        { status: 400 },
      );
    }

    if (parsed.data.action === "generate-keypair") {
      const { snapshot, generated } = await generateUserSshKeyPair(id, {
        user: parsed.data.user,
        algorithm: parsed.data.algorithm,
        comment: parsed.data.comment,
        passphrase: parsed.data.passphrase,
        autoAuthorize: parsed.data.autoAuthorize,
        syncToHostCredential: parsed.data.syncToHostCredential,
      });
      return NextResponse.json({ ok: true, snapshot, generated });
    }

    const snapshot = await addAuthorizedKey(id, parsed.data.user, parsed.data.publicKey);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "操作 SSH 密钥失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as {
      user?: string;
      keyBody?: string;
    } | null;
    if (!body?.user || !body?.keyBody) {
      return NextResponse.json(
        { ok: false, error: "请提供目标用户名和待删除的公钥标识。" },
        { status: 400 },
      );
    }
    const snapshot = await removeAuthorizedKey(id, body.user, body.keyBody);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "移除 SSH 公钥失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
