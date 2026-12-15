import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { isValidSystemAdapterId } from "@/lib/software/registry";
import { hostSoftwareService } from "@/lib/software/service";
import type { SystemAdapterId } from "@/lib/software/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * 探测并校验目标主机与系统级管理适配器的绑定关系，通过后在后端持久化。
 */
export async function POST(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  let body: { adapterId?: unknown; autoDetect?: unknown } = {};
  try {
    body = (await request.json().catch(() => ({}))) as {
      adapterId?: unknown;
      autoDetect?: unknown;
    };
  } catch {
    // ignore
  }

  try {
    const adapterId: SystemAdapterId | undefined =
      typeof body.adapterId === "string" && isValidSystemAdapterId(body.adapterId)
        ? body.adapterId
        : undefined;

    const result = await hostSoftwareService.verifyAdapter(id, {
      adapterId,
      autoDetect: body.autoDetect === true,
    });

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "校验主机系统适配器失败。",
      },
      { status: 400 },
    );
  }
}
