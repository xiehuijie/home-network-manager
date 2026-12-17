import { NextResponse } from "next/server";

import {
  normalizeGitHubAccessInput,
  resolveGitHubUrl,
  type GitHubAccessSettingsInput,
} from "@/lib/github/access";

// 使用体积约 1.5~2MB 的稳定 Release 静态资产进行真实测速，最多采样 2MB 或 4 秒即停止
const SPEED_TEST_RAW_URL =
  "https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip";
const CONNECT_TIMEOUT_MS = 8_000;
const DOWNLOAD_SAMPLE_TIMEOUT_MS = 4_000;
const DOWNLOAD_SAMPLE_MAX_BYTES = 2 * 1024 * 1024;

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

  const targetUrl = resolveGitHubUrl(SPEED_TEST_RAW_URL, candidateSettings);
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "home-network-console",
      },
      signal: controller.signal,
    });
    clearTimeout(connectTimer);

    const latencyMs = Math.max(1, Date.now() - startedAt);

    if (!res.ok) {
      controller.abort();
      return NextResponse.json(
        {
          ok: false,
          latencyMs,
          error: `远端返回 HTTP ${res.status}，请检查网络或更换镜像站。`,
        },
        { status: 502 },
      );
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("text/html")) {
      controller.abort();
      return NextResponse.json(
        {
          ok: false,
          latencyMs,
          error: "目标地址返回了网页而非下载文件，该镜像站可能暂不可用或拼接方式不匹配。",
        },
        { status: 502 },
      );
    }

    const downloadStartedAt = Date.now();
    let downloadedBytes = 0;

    if (res.body) {
      const reader = res.body.getReader();
      try {
        while (true) {
          if (
            downloadedBytes >= DOWNLOAD_SAMPLE_MAX_BYTES ||
            Date.now() - downloadStartedAt >= DOWNLOAD_SAMPLE_TIMEOUT_MS
          ) {
            controller.abort();
            break;
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            downloadedBytes += value.byteLength;
          }
        }
      } catch {
        // 达到采样上限或采样时长后主动中止流属于正常行为
      } finally {
        reader.releaseLock();
      }
    } else {
      const buf = await res.arrayBuffer();
      downloadedBytes = buf.byteLength;
    }

    const downloadMs = Math.max(1, Date.now() - downloadStartedAt);

    if (downloadedBytes <= 0) {
      return NextResponse.json(
        {
          ok: false,
          latencyMs,
          error: "未接收到有效下载数据，请更换镜像站后重试。",
        },
        { status: 502 },
      );
    }

    const bytesPerSecond = Math.round((downloadedBytes * 1000) / downloadMs);

    return NextResponse.json({
      ok: true,
      latencyMs,
      bytesPerSecond,
      downloadedBytes,
      durationMs: downloadMs,
    });
  } catch (error) {
    clearTimeout(connectTimer);
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const isAbort = error instanceof Error && error.name === "AbortError";
    return NextResponse.json(
      {
        ok: false,
        latencyMs,
        error: isAbort
          ? "连接超时，无法访问当前配置的 GitHub 地址。"
          : "连接失败，请检查网络环境或切换其他镜像站。",
      },
      { status: 502 },
    );
  }
}
