import { NextResponse } from "next/server";

import {
  fetchGitHubLatestReleaseVersion,
  normalizeGitHubAccessInput,
  resolveGitHubUrl,
  type GitHubAccessSettingsInput,
} from "@/lib/github/access";

const SAMPLE_REPO = "jeessy2/ddns-go";

export async function POST(request: Request) {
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

  let candidateSettings;
  try {
    candidateSettings = normalizeGitHubAccessInput({
      mode: body.mode,
      mirrorPreset: body.mirrorPreset,
      customMirrorUrl: body.customMirrorUrl,
      customMirrorStyle: body.customMirrorStyle,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "GitHub 镜像配置格式无效。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }

  const startedAt = Date.now();
  const sampleVersion = await fetchGitHubLatestReleaseVersion(SAMPLE_REPO, {
    settings: candidateSettings,
    bypassCache: true,
    timeoutMs: 8000,
  });
  const latencyMs = Date.now() - startedAt;

  const sampleDownloadUrl = resolveGitHubUrl(
    `https://github.com/${SAMPLE_REPO}/releases/download/v${sampleVersion ?? "6.18.2"}/ddns-go_${sampleVersion ?? "6.18.2"}_linux_x86_64.tar.gz`,
    candidateSettings,
  );

  if (!sampleVersion) {
    return NextResponse.json(
      {
        ok: false,
        latencyMs,
        sampleDownloadUrl,
        error: "无法通过当前配置获取 GitHub Release 版本信息，请检查网络或切换其他镜像站。",
      },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    latencyMs,
    sampleRepo: SAMPLE_REPO,
    sampleVersion,
    sampleDownloadUrl,
  });
}
