/**
 * 统一的前端 SSE（EventSource 与 POST ReadableStream）订阅工具。
 */

export interface SubscribeEventSourceOptions {
  url: string;
  events: Record<string, (data: unknown) => void>;
  onError?: () => void;
}

/**
 * 封装原生 EventSource 的命名事件 JSON 反序列化与统一销毁。
 */
export function subscribeEventSource(options: SubscribeEventSourceOptions): () => void {
  const source = new EventSource(options.url);
  const listeners: Array<[string, EventListener]> = [];

  for (const [eventName, handler] of Object.entries(options.events)) {
    const listener: EventListener = (rawEvent) => {
      try {
        const msg = rawEvent as MessageEvent<string>;
        const parsed: unknown = msg.data ? JSON.parse(msg.data) : null;
        handler(parsed);
      } catch {
        // ignore malformed event payload
      }
    };
    source.addEventListener(eventName, listener);
    listeners.push([eventName, listener]);
  }

  if (options.onError) {
    source.onerror = () => {
      options.onError?.();
    };
  }

  return () => {
    for (const [eventName, listener] of listeners) {
      source.removeEventListener(eventName, listener);
    }
    source.close();
  };
}

/**
 * 消费 POST 返回的 `text/event-stream` ReadableStream，按 `\n\n` 帧边界解析 `data:` JSON 负载。
 */
export async function consumeFetchSse<TEvent>(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: TEvent) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processFrame = (frame: string) => {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) return;
    const raw = dataLines.join("\n").trim();
    if (!raw || raw === "[DONE]") return;
    try {
      onEvent(JSON.parse(raw) as TEvent);
    } catch {
      // ignore malformed JSON chunk
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIndex = buffer.indexOf("\n\n");
      while (sepIndex >= 0) {
        const frame = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);
        processFrame(frame);
        sepIndex = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processFrame(buffer);
    }
  } finally {
    reader.releaseLock();
  }
}
