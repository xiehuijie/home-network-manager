import { NextResponse } from "next/server";
import type { ZodType } from "zod";

/**
 * 统一的 API JSON 解析、Zod Schema 校验与标准响应构造工具。
 */

export function apiOk<T extends Record<string, unknown>>(payload?: T, status = 200): NextResponse {
  return NextResponse.json({ ok: true, ...payload }, { status });
}

export function apiError(
  message: string,
  status = 400,
  extra?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json({ ok: false, error: message, ...extra }, { status });
}

export type ParsedJsonResult<T> = { ok: true; data: T } | { ok: false; response: NextResponse };

/**
 * 解析请求 JSON 并使用 Zod Schema 校验，自动返回统一的中文错误响应。
 */
export async function parseJsonBody<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<ParsedJsonResult<T>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: apiError("请求体不是合法的 JSON 格式。", 400) };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const pathPrefix =
      firstIssue && firstIssue.path.length > 0 ? `${firstIssue.path.join(".")}: ` : "";
    const message = firstIssue ? `${pathPrefix}${firstIssue.message}` : "请求参数校验失败。";
    return { ok: false, response: apiError(message, 400) };
  }

  return { ok: true, data: parsed.data };
}
