import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { softwareTaskManager } from "@/lib/software/task-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ taskId: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { taskId } = await context.params;
  const task = softwareTaskManager.getTask(taskId);
  if (!task) {
    return NextResponse.json({ ok: false, error: "任务不存在或已关闭。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, task });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { taskId } = await context.params;
  const result = softwareTaskManager.dismissTask(taskId);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
