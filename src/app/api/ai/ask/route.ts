import { NextResponse } from "next/server";

import { askAiAssistant, streamAiAssistant } from "@/lib/ai/provider-registry";
import type { AiSkillDomain } from "@/lib/ai/types";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 面向全站任意功能模块复用的统一 AI 调用端点（支持普通 JSON 返回与流式返回）。
 */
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

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    return NextResponse.json({ ok: false, error: "缺少提问内容 prompt。" }, { status: 400 });
  }

  const skill = typeof body.skill === "string" ? (body.skill as AiSkillDomain) : "general";
  const profileId = typeof body.profileId === "string" ? body.profileId : undefined;
  const context =
    body.context && typeof body.context === "object" && !Array.isArray(body.context)
      ? (body.context as Record<string, unknown>)
      : undefined;

  try {
    if (body.stream === true) {
      const streamResult = streamAiAssistant({ prompt, skill, profileId, context });
      return streamResult.toTextStreamResponse();
    }

    const answer = await askAiAssistant({ prompt, skill, profileId, context });
    return NextResponse.json({ ok: true, ...answer });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "AI 助手调用失败。" },
      { status: 400 },
    );
  }
}
