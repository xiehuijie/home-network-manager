import { apiError } from "@/lib/api/handler";
import { createSseResponse } from "@/lib/api/sse";
import { sshSessionManager } from "@/lib/ssh/session-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ sessionId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { sessionId } = await context.params;
  const info = sshSessionManager.getSessionInfo(sessionId);
  if (!info) {
    return apiError("终端会话不存在或已关闭。", 404);
  }

  return createSseResponse({
    signal: request.signal,
    heartbeatMs: 20_000,
    onStart(writer) {
      const subscription = sshSessionManager.subscribe(sessionId, (evt) => {
        if (evt.type === "output") {
          writer.send("output", { data: evt.data });
        } else if (evt.type === "status") {
          writer.send("status", { status: evt.status, message: evt.message });
        } else if (evt.type === "closed") {
          writer.send("closed", { reason: evt.reason });
          writer.close();
        }
      });

      if (!subscription) {
        writer.send("closed", { reason: "终端会话已结束。" });
        writer.close();
        return;
      }

      writer.send("ready", {
        session: subscription.info,
        initialBuffer: subscription.initialBuffer,
      });

      return subscription.unsubscribe;
    },
  });
}
