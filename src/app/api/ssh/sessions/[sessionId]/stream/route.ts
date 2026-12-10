import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshSessionManager } from "@/lib/ssh/session-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ sessionId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { sessionId } = await context.params;
  const info = sshSessionManager.getSessionInfo(sessionId);
  if (!info) {
    return NextResponse.json({ ok: false, error: "终端会话不存在或已关闭。" }, { status: 404 });
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const sendEvent = (event: string, data: unknown) => {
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

      const subscription = sshSessionManager.subscribe(sessionId, (evt) => {
        if (evt.type === "output") {
          sendEvent("output", { data: evt.data });
        } else if (evt.type === "status") {
          sendEvent("status", { status: evt.status, message: evt.message });
        } else if (evt.type === "closed") {
          sendEvent("closed", { reason: evt.reason });
          cleanup();
        }
      });

      if (!subscription) {
        sendEvent("closed", { reason: "终端会话已结束。" });
        cleanup();
        return;
      }

      unsubscribe = subscription.unsubscribe;

      sendEvent("ready", {
        session: subscription.info,
        initialBuffer: subscription.initialBuffer,
      });

      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 20_000);

      request.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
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
