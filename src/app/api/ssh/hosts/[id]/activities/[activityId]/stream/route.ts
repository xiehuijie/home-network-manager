import { apiError } from "@/lib/api/handler";
import { createSseResponse } from "@/lib/api/sse";
import { sshActivityStore } from "@/lib/ssh/activity-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string; activityId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { id: hostId, activityId } = await context.params;
  const existing = sshActivityStore.getActivity(activityId);
  if (!existing || existing.hostId !== hostId) {
    return apiError("未找到指定的 SSH 会话记录。", 404);
  }

  return createSseResponse({
    signal: request.signal,
    onStart(writer) {
      const sub = sshActivityStore.subscribe(activityId, (evt) => {
        if (evt.type === "chunk") {
          writer.send("chunk", { data: evt.data });
        } else if (evt.type === "done") {
          writer.send("done", evt);
          writer.close();
        }
      });

      if (!sub) {
        writer.send("error", { message: "会话记录不存在。" });
        writer.close();
        return;
      }

      writer.send("snapshot", sub.detail);

      if (sub.detail.status !== "active") {
        writer.send("done", {
          status: sub.detail.status,
          exitCode: sub.detail.exitCode,
          error: sub.detail.error,
          endedAt: sub.detail.endedAt,
          durationMs: sub.detail.durationMs,
        });
        writer.close();
        sub.unsubscribe();
        return;
      }

      return sub.unsubscribe;
    },
  });
}
