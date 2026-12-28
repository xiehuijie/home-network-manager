import { NextResponse } from "next/server";

import {
  deleteAiProfile,
  readAiSettings,
  updateAiGlobalSettings,
  upsertAiProfile,
} from "@/lib/ai/store";
import { AI_PROVIDER_PRESETS, type AiProviderKind } from "@/lib/ai/types";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    settings: readAiSettings(),
    presets: AI_PROVIDER_PRESETS,
  });
}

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

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const provider = typeof body.provider === "string" ? (body.provider as AiProviderKind) : null;
  const model = typeof body.model === "string" ? body.model.trim() : "";

  if (!name || !provider || !model) {
    return NextResponse.json(
      { ok: false, error: "助手名称、服务运营商与模型名称均为必填项。" },
      { status: 400 },
    );
  }

  if (!AI_PROVIDER_PRESETS.some((p) => p.kind === provider)) {
    return NextResponse.json({ ok: false, error: "不支持的服务运营商类型。" }, { status: 400 });
  }

  const { settings, profile } = await upsertAiProfile({
    id: typeof body.id === "string" ? body.id : undefined,
    name,
    provider,
    model,
    apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
    baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
    temperature: typeof body.temperature === "number" ? body.temperature : undefined,
    maxOutputTokens: typeof body.maxOutputTokens === "number" ? body.maxOutputTokens : undefined,
    systemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt : undefined,
    enabled: typeof body.enabled === "boolean" ? body.enabled : true,
    setAsDefault: body.setAsDefault === true,
  });

  return NextResponse.json({ ok: true, settings, profile });
}

export async function PATCH(request: Request) {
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

  const settings = await updateAiGlobalSettings({
    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    defaultProfileId:
      typeof body.defaultProfileId === "string" || body.defaultProfileId === null
        ? (body.defaultProfileId as string | null)
        : undefined,
    globalSystemPrompt:
      typeof body.globalSystemPrompt === "string" ? body.globalSystemPrompt : undefined,
  });

  return NextResponse.json({ ok: true, settings });
}

export async function DELETE(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "缺少配置 ID。" }, { status: 400 });
  }

  const settings = await deleteAiProfile(id);
  return NextResponse.json({ ok: true, settings });
}
