import { NextResponse } from "next/server";

import { testAiAssistantProfile } from "@/lib/ai/provider-registry";
import { readAiSettings } from "@/lib/ai/store";
import { AI_PROVIDER_PRESETS, type AiAssistantProfile, type AiProviderKind } from "@/lib/ai/types";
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

  // 支持直接传 profileId 测试已保存配置，也支持在表单编辑时传临时字段即时测试
  if (typeof body.profileId === "string" && !body.provider) {
    const settings = readAiSettings();
    const saved = settings.profiles.find((p) => p.id === body.profileId);
    if (!saved) {
      return NextResponse.json({ ok: false, error: "未找到该 AI 配置。" }, { status: 404 });
    }
    const result = await testAiAssistantProfile(saved);
    return NextResponse.json({ ok: true, result });
  }

  const provider = typeof body.provider === "string" ? (body.provider as AiProviderKind) : null;
  const model = typeof body.model === "string" ? body.model.trim() : "";

  if (!provider || !AI_PROVIDER_PRESETS.some((p) => p.kind === provider)) {
    return NextResponse.json({ ok: false, error: "请选择有效的服务运营商。" }, { status: 400 });
  }
  if (!model) {
    return NextResponse.json({ ok: false, error: "请先填写模型名称。" }, { status: 400 });
  }

  const now = new Date().toISOString();
  const tempProfile: AiAssistantProfile = {
    id: "probe",
    name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : "Probe",
    provider,
    model,
    apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
    baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
    temperature: typeof body.temperature === "number" ? body.temperature : 0,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };

  const result = await testAiAssistantProfile(tempProfile);
  return NextResponse.json({ ok: true, result });
}
