import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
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
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { taskId } = await context.params;
  const existing = softwareTaskManager.getTask(taskId);
  if (!existing) {
    return NextResponse.json({ ok: false, error: "任务不存在或已关闭。" }, { status: 404 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe = () => {};

      const cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };

      const sub = softwareTaskManager.subscribe(taskId, (evt) => {
        if (evt.type === "output") {
          send("output", { data: evt.data });
        } else if (evt.type === "done") {
          send("done", { ok: evt.ok, exitCode: evt.exitCode, status: evt.status });
          cleanup();
        }
      });

      if (!sub) {
        cleanup();
        return;
      }

      unsubscribe = sub.unsubscribe;
      send("snapshot", { task: sub.task });

      if (sub.task.status !== "running") {
        send("done", {
          ok: sub.task.status === "success",
          exitCode: sub.task.exitCode,
          status: sub.task.status,
        });
        cleanup();
        return;
      }

      request.signal.addEventListener("abort", cleanup, { once: true });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
