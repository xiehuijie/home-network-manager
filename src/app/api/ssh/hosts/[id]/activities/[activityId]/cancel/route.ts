import { NextResponse, type NextRequest } from "next/server";

import { sshActivityStore } from "@/lib/ssh/activity-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/ssh/hosts/[id]/activities/[activityId]/cancel
 * 提前强制终止正在执行的 SSH 任务或活跃会话，并在历史中保留「已终止」记录。
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string; activityId: string }> },
) {
  const { id, activityId } = await context.params;
  const existing = sshActivityStore.getActivity(activityId);
  if (!existing || existing.hostId !== id) {
    return NextResponse.json({ ok: false, error: "未找到对应的 SSH 会话记录。" }, { status: 404 });
  }

  let reason = "由用户在 SSH 会话日志中手动终止";
  try {
    const body = (await request.json()) as { reason?: string };
    if (body?.reason && typeof body.reason === "string" && body.reason.trim()) {
      reason = body.reason.trim().slice(0, 200);
    }
  } catch {
    // body 可选
  }

  const result = await sshActivityStore.cancelActivity(activityId, reason);
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error ?? "无法终止该会话。", activity: result.detail },
      { status: 400 },
    );
  }

  return NextResponse.json({ ok: true, activity: result.detail });
}
