import { NextResponse } from "next/server";

import {
  addAuthorizedKey,
  getHostSshConfig,
  removeAuthorizedKey,
  updateHostSshDaemonConfig,
} from "@/lib/host-config/ssh-config";
import type { UpdateSshDaemonConfigInput } from "@/lib/host-config/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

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
    const body = (await request.json().catch(() => null)) as {
      user?: string;
      publicKey?: string;
    } | null;
    if (!body?.user || !body?.publicKey) {
      return NextResponse.json(
        { ok: false, error: "请提供目标用户名和 SSH 公钥内容。" },
        { status: 400 },
      );
    }
    const snapshot = await addAuthorizedKey(id, body.user, body.publicKey);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "添加 SSH 公钥失败。";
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
