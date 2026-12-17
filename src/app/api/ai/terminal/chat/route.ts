import { NextResponse } from "next/server";

import type { ApprovalPolicy } from "@/lib/ai/command-safety";
import {
  runAiTerminalTurn,
  type AiTerminalChatMessageInput,
  type AiTerminalHistoryCommand,
  type AiTerminalSseEvent,
} from "@/lib/ai/terminal-agent";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) {
    return NextResponse.json({ ok: false, error: "缺少关联的终端会话 ID。" }, { status: 400 });
  }

  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  const messages: AiTerminalChatMessageInput[] = rawMessages
    .filter(
      (m): m is { role: "user" | "assistant"; content: string; commands?: unknown } =>
        Boolean(m) &&
        typeof m === "object" &&
        ((m as { role?: unknown }).role === "user" ||
          (m as { role?: unknown }).role === "assistant") &&
        typeof (m as { content?: unknown }).content === "string",
    )
    .map((m) => {
      const commands: AiTerminalHistoryCommand[] | undefined = Array.isArray(m.commands)
        ? m.commands
            .filter(
              (c): c is Record<string, unknown> =>
                Boolean(c) &&
                typeof c === "object" &&
                typeof (c as { command?: unknown }).command === "string",
            )
            .map((c) => ({
              toolCallId: typeof c.toolCallId === "string" ? c.toolCallId : undefined,
              command: String(c.command),
              reason: typeof c.reason === "string" ? c.reason : undefined,
              status:
                c.status === "rejected"
                  ? "rejected"
                  : c.status === "failed"
                    ? "failed"
                    : "completed",
              exitCode:
                typeof c.exitCode === "number" || c.exitCode === null ? c.exitCode : undefined,
              output: typeof c.output === "string" ? c.output : undefined,
              rejectedReason: typeof c.rejectedReason === "string" ? c.rejectedReason : undefined,
            }))
        : undefined;
      return {
        role: m.role,
        content: m.content,
        ...(commands && commands.length > 0 ? { commands } : {}),
      };
    });

  if (messages.length === 0) {
    return NextResponse.json({ ok: false, error: "缺少对话消息内容。" }, { status: 400 });
  }

  const profileId =
    typeof body.profileId === "string" && body.profileId.trim() ? body.profileId.trim() : undefined;
  const approvalPolicy: ApprovalPolicy =
    body.approvalPolicy === "danger-only" ? "danger-only" : "strict";

  const encoder = new TextEncoder();
  const abortController = new AbortController();

  request.signal.addEventListener(
    "abort",
    () => {
      abortController.abort();
    },
    { once: true },
  );

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const sendEvent = (event: AiTerminalSseEvent) => {
        if (closed) return;
        try {
          const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(payload));
        } catch {
          closed = true;
        }
      };

      const closeStream = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      void runAiTerminalTurn({
        sessionId,
        messages,
        profileId,
        approvalPolicy,
        signal: abortController.signal,
        emit: sendEvent,
      })
        .catch((err) => {
          if (!abortController.signal.aborted) {
            sendEvent({
              type: "error",
              message: err instanceof Error ? err.message : "AI 终端执行异常。",
            });
          }
        })
        .finally(() => {
          closeStream();
        });
    },
    cancel() {
      abortController.abort();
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
