import { NextResponse } from "next/server";

import {
  createSubdomainPreviewSession,
  deletePreviewSession,
  detectPreviewAccessContext,
  resolveDirectLanPreviewUrl,
  type PreviewProxyMode,
  type PreviewProxyScheme,
} from "@/lib/preview/proxy-session";
import { ensureWildcardProxyServerStarted } from "@/lib/preview/wildcard-proxy-server";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 创建内网服务预览访问入口：
 * - 若当前通过 HTTPS + 域名访问（如 https://home-net.geek213.cn），自动签发泛域名子域会话与一次性票据；
 * - 若当前通过 IP + 端口访问（内网环境），直接返回内网直连地址，无需经过代理与鉴权。
 */
export async function POST(request: Request) {
  const auth = await getServerSession();
  if (!auth) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const mode: PreviewProxyMode = body.mode === "direct" ? "direct" : "ssh";
  const scheme: PreviewProxyScheme = body.scheme === "https" ? "https" : "http";
  const title = typeof body.title === "string" ? body.title : undefined;
  const hostId = typeof body.hostId === "string" ? body.hostId : undefined;
  const targetHost = typeof body.targetHost === "string" ? body.targetHost : undefined;
  const targetPort = Number(body.targetPort);
  const initialPath = typeof body.initialPath === "string" ? body.initialPath : "/";

  try {
    const access = detectPreviewAccessContext(request);

    if (access.deliveryMode === "subdomain") {
      const proxyInfo = ensureWildcardProxyServerStarted();
      const created = createSubdomainPreviewSession({
        title,
        mode,
        hostId,
        targetHost,
        targetPort,
        scheme,
        initialPath,
        parentDomain: access.domain,
      });

      return NextResponse.json({
        ok: true,
        deliveryMode: "subdomain" as const,
        token: created.session.token,
        previewUrl: created.previewUrl,
        displayUrl: `https://${created.subdomainHost}${created.session.initialPath}`,
        subtitle: `泛域名安全隧道 · https://${created.subdomainHost}${created.session.initialPath}`,
        proxyPort: proxyInfo.port,
      });
    }

    const direct = resolveDirectLanPreviewUrl({
      title,
      mode,
      hostId,
      targetHost,
      targetPort,
      scheme,
      initialPath,
    });

    return NextResponse.json({
      ok: true,
      deliveryMode: "direct-lan" as const,
      previewUrl: direct.previewUrl,
      displayUrl: direct.previewUrl,
      subtitle: `内网直连 · ${direct.previewUrl}`,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "创建预览入口失败。" },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await getServerSession();
  if (!auth) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const url = new URL(request.url);
  const token = url.searchParams.get("token")?.trim();
  if (token) {
    deletePreviewSession(token);
  }
  return NextResponse.json({ ok: true });
}
