/**
 * 统一的 Server-Sent Events (SSE) 流式响应构造工具：
 * - 自动设置标准 SSE 响应头（禁用代理缓冲 X-Accel-Buffering: no）；
 * - 内置周期性心跳保活与 AbortSignal 断开清理；
 * - 统一 event + JSON data 编码，避免多个 SSE 路由重复手写样板代码。
 */

export interface SseWriter {
  /** 发送命名事件（event: <name>\ndata: <json>\n\n） */
  send: (event: string, data: unknown) => void;
  /** 发送默认消息（data: <json>\n\n） */
  sendData: (data: unknown) => void;
  /** 发送心跳注释（: ping\n\n） */
  ping: () => void;
  /** 安全关闭流（幂等） */
  close: () => void;
  readonly isClosed: boolean;
}

export interface CreateSseResponseOptions {
  /** 请求中止信号（如 request.signal） */
  signal?: AbortSignal;
  /** 心跳间隔毫秒数，默认 15000；设为 0 可关闭心跳 */
  heartbeatMs?: number;
  /** 流启动后的回调，可返回清理函数 */
  onStart: (writer: SseWriter) => void | (() => void) | Promise<void | (() => void)>;
}

export function createSseResponse(options: CreateSseResponseOptions): Response {
  const { signal, heartbeatMs = 15_000, onStart } = options;
  const encoder = new TextEncoder();
  let cleanup: (() => void) | undefined;
  let closed = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const safeEnqueue = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          closed = true;
        }
      };

      const finish = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        try {
          cleanup?.();
        } catch {
          // ignore cleanup error
        }
        cleanup = undefined;
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const writer: SseWriter = {
        send(event, data) {
          safeEnqueue(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        },
        sendData(data) {
          safeEnqueue(`data: ${JSON.stringify(data)}\n\n`);
        },
        ping() {
          safeEnqueue(": ping\n\n");
        },
        close: finish,
        get isClosed() {
          return closed;
        },
      };

      if (heartbeatMs > 0) {
        heartbeatTimer = setInterval(() => {
          writer.ping();
        }, heartbeatMs);
      }

      if (signal) {
        if (signal.aborted) {
          finish();
          return;
        }
        signal.addEventListener("abort", finish, { once: true });
      }

      try {
        const result = await onStart(writer);
        if (typeof result === "function") {
          cleanup = result;
          if (closed) {
            cleanup();
            cleanup = undefined;
          }
        }
      } catch (err) {
        writer.send("error", {
          error: err instanceof Error ? err.message : String(err),
        });
        finish();
      }
    },
    cancel() {
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      try {
        cleanup?.();
      } catch {
        // ignore
      }
      cleanup = undefined;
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
