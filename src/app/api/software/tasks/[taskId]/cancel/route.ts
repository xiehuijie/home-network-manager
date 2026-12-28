import { NextResponse } from "next/server";

import { softwareTaskManager } from "@/lib/software/task-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/software/tasks/[taskId]/cancel
 * 强制终止正在运行的安装/卸载/升级/维护任务，并中断底层 SSH 通道。
 */
export async function POST(_request: Request, context: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await context.params;
  const result = softwareTaskManager.cancelTask(taskId);
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error ?? "终止任务失败。", task: result.task },
      { status: 400 },
    );
  }
  return NextResponse.json({ ok: true, task: result.task });
}
