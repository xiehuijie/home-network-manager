import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshActivityStore } from "@/lib/ssh/activity-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string; activityId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id: hostId, activityId } = await context.params;
  const existing = sshActivityStore.getActivity(activityId);
  if (!existing || existing.hostId !== hostId) {
    return NextResponse.json({ ok: false, error: "未找到指定的 SSH 会话记录。" }, { status: 404 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe: (() => void) | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      const sub = sshActivityStore.subscribe(activityId, (evt) => {
        if (evt.type === "chunk") {
          send("chunk", { data: evt.data });
        } else if (evt.type === "done") {
          send("done", evt);
          cleanup();
        }
      });

      if (!sub) {
        send("error", { message: "会话记录不存在。" });
        cleanup();
        return;
      }

      unsubscribe = sub.unsubscribe;
      send("snapshot", sub.detail);

      if (sub.detail.status !== "active") {
        send("done", {
          status: sub.detail.status,
          exitCode: sub.detail.exitCode,
          error: sub.detail.error,
          endedAt: sub.detail.endedAt,
          durationMs: sub.detail.durationMs,
        });
        cleanup();
        return;
      }

      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          cleanup();
        }
      }, 15_000);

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
