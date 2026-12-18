import { apiError } from "@/lib/api/handler";
import { createSseResponse } from "@/lib/api/sse";
import { softwareTaskManager } from "@/lib/software/task-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ taskId: string }>;
};

/**
 * 订阅指定后台任务的实时输出流（SSE）：
 * 连接建立时立即下发完整历史输出快照，若任务仍在运行则继续实时推送增量日志直到完成。
 */
export async function GET(request: Request, context: RouteContext) {
  const { taskId } = await context.params;
  const existing = softwareTaskManager.getTask(taskId);
  if (!existing) {
    return apiError("任务不存在或已关闭。", 404);
  }

  return createSseResponse({
    signal: request.signal,
    onStart(writer) {
      const sub = softwareTaskManager.subscribe(taskId, (evt) => {
        if (evt.type === "output") {
          writer.send("output", { data: evt.data });
        } else if (evt.type === "done") {
          writer.send("done", { ok: evt.ok, exitCode: evt.exitCode, status: evt.status });
          writer.close();
        }
      });

      if (!sub) {
        writer.close();
        return;
      }

      writer.send("snapshot", { task: sub.task });

      if (sub.task.status !== "running") {
        writer.send("done", {
          ok: sub.task.status === "success",
          exitCode: sub.task.exitCode,
          status: sub.task.status,
        });
        writer.close();
        sub.unsubscribe();
        return;
      }

      return sub.unsubscribe;
    },
  });
}
