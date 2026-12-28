import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { isValidSystemAdapterId } from "@/lib/software/registry";
import { hostSoftwareService } from "@/lib/software/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * 读取后端缓存的主机软件管理状态（零远端 SSH 调用，在所有浏览器与标签页间保持完全一致）。
 */
export async function GET(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  const state = hostSoftwareService.getHostState(id);
  const adapters = hostSoftwareService.listAdapters();

  return NextResponse.json({
    ok: true,
    state,
    adapters,
  });
}

/**
 * 触发后端向目标主机刷新状态缓存，或切换该主机绑定的系统级适配器。
 */
export async function POST(request: Request, context: RouteContext) {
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

  try {
    if (body.action === "refresh") {
      const softwareId =
        typeof body.softwareId === "string" && body.softwareId.trim()
          ? body.softwareId.trim()
          : undefined;
      const state = await hostSoftwareService.refreshHostSoftware(id, { softwareId });
      return NextResponse.json({
        ok: true,
        state,
        adapters: hostSoftwareService.listAdapters(),
      });
    }

    if (typeof body.adapterId === "string") {
      const adapterId = body.adapterId.trim();
      if (!isValidSystemAdapterId(adapterId)) {
        return NextResponse.json({ ok: false, error: "不支持的系统管理适配器。" }, { status: 400 });
      }
      const state = await hostSoftwareService.selectAdapter(id, adapterId);
      return NextResponse.json({
        ok: true,
        state,
        adapters: hostSoftwareService.listAdapters(),
      });
    }

    return NextResponse.json({ ok: false, error: "缺少有效的操作参数。" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "更新主机软件状态失败。",
      },
      { status: 400 },
    );
  }
}
