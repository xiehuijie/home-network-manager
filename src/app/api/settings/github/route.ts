import { NextResponse } from "next/server";

import {
  GITHUB_MIRROR_PRESETS,
  getGitHubAccessSettings,
  saveGitHubAccessSettings,
  type GitHubAccessSettingsInput,
} from "@/lib/github/access";

export async function GET() {
  return NextResponse.json({
    ok: true,
    settings: getGitHubAccessSettings(),
    presets: GITHUB_MIRROR_PRESETS,
  });
}

export async function PUT(request: Request) {
  let body: Partial<GitHubAccessSettingsInput>;
  try {
    body = (await request.json()) as Partial<GitHubAccessSettingsInput>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  if (body.mode !== "direct" && body.mode !== "mirror") {
    return NextResponse.json(
      { ok: false, error: "请选择有效的 GitHub 访问方式（direct 或 mirror）。" },
      { status: 400 },
    );
  }

  try {
    const settings = saveGitHubAccessSettings({
      mode: body.mode,
      mirrorPreset: body.mirrorPreset,
      customMirrorUrl: body.customMirrorUrl,
      customMirrorStyle: body.customMirrorStyle,
    });
    return NextResponse.json({ ok: true, settings });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存 GitHub 访问配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
