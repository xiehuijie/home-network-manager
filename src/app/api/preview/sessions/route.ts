import { NextResponse } from "next/server";

import {
  buildLanEntryPath,
  resolveLanServiceUpstream,
  upstreamPolicyFromBindHost,
} from "@/lib/lan-proxy/resolve";
import {
  findLanServiceByOriginKey,
  getLanService,
  upsertAutoLanService,
} from "@/lib/lan-proxy/registry";
import { isLanServiceHost, normalizeLanServiceQuery } from "@/lib/lan-proxy/store";
import type { LanServiceRecord } from "@/lib/lan-proxy/types";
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

type PreviewTarget = {
  mode: PreviewProxyMode;
  hostId?: string;
  targetHost: string;
  targetPort: number;
  scheme: PreviewProxyScheme;
  initialPath: string;
  title?: string;
  serviceId?: string;
};

function readOptionalString(body: Record<string, unknown>, key: string): string | undefined {
  return typeof body[key] === "string" ? (body[key] as string) : undefined;
}

/**
 * 把注册表记录换算成一次预览转发目标。
 * 上游地址完全由注册表的上游策略决定，客户端只能覆盖端口、协议、路径与标题。
 */
function toTargetFromRecord(
  record: LanServiceRecord,
  body: Record<string, unknown>,
): PreviewTarget {
  const upstream = resolveLanServiceUpstream(record);
  const portRaw = body.targetPort;
  const targetPort = portRaw === undefined ? upstream.port : Math.trunc(Number(portRaw));
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new Error("目标服务端口无效（必须在 1 ~ 65535 之间）。");
  }
  const schemeRaw = body.scheme;
  const scheme: PreviewProxyScheme =
    schemeRaw === "https" || schemeRaw === "http" ? schemeRaw : upstream.scheme;
  const initialPath =
    typeof body.initialPath === "string"
      ? buildLanEntryPath({ initialPath: body.initialPath, query: record.query })
      : upstream.entryPath;

  return {
    mode: upstream.accessMode,
    hostId: upstream.hostId,
    targetHost: upstream.targetHost,
    targetPort,
    scheme,
    initialPath,
    title: readOptionalString(body, "title")?.trim() || record.name,
    serviceId: record.id,
  };
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * 「各处按需注册」的落地点：调用方带上来源标识即可幂等登记一条内网服务，
 * 随后按注册表解析上游，而不是接受客户端任意指定的地址。
 */
function registerOnDemand(body: Record<string, unknown>): LanServiceRecord | null {
  const originKey = readOptionalString(body, "lanServiceOriginKey")?.trim();
  if (!originKey) return null;

  const mode: PreviewProxyMode = body.mode === "direct" ? "direct" : "ssh";
  const hostId = readOptionalString(body, "hostId")?.trim();
  const targetHost = readOptionalString(body, "targetHost")?.trim() || "127.0.0.1";
  const bindHost = readOptionalString(body, "bindHost")?.trim();
  const existing = findLanServiceByOriginKey(originKey);
  // 与 lanServiceId 分支同语义：用户停用了代理开关后，按需注册路径也不能绕过
  if (existing && !existing.proxyEnabled) {
    throw new Error("该内网服务已停用反向代理，请先在「内网代理」页面启用。");
  }

  // 客户端没给出真实绑定地址时，沿用已登记记录里的策略，不擅自改写解析结果
  const upstreamHostPolicy = bindHost
    ? upstreamPolicyFromBindHost(bindHost)
    : (existing?.upstreamHostPolicy ??
      (LOOPBACK_HOSTS.has(targetHost.toLowerCase()) ? "endpoint" : "custom"));
  const customHost = upstreamHostPolicy === "custom" ? bindHost || targetHost : undefined;

  return upsertAutoLanService({
    originKey,
    name:
      readOptionalString(body, "lanServiceName")?.trim() ||
      readOptionalString(body, "title")?.trim() ||
      "内网服务",
    accessMode: mode,
    hostId,
    upstreamHostPolicy,
    customHost,
    port: Number(body.targetPort),
    scheme: body.scheme === "https" ? "https" : "http",
    initialPath: readOptionalString(body, "initialPath") ?? "/",
    query: normalizeLanServiceQuery(readOptionalString(body, "query")),
  });
}

/**
 * 创建内网服务预览访问入口：
 * - 若当前通过 HTTPS + 域名访问（如 https://home-net.geek213.cn），自动签发泛域名子域会话与一次性票据；
 * - 若当前通过 IP + 端口访问（内网环境），直接返回内网直连地址，无需经过代理与鉴权。
 *
 * 上游目标优先取自内网反向代理注册表（`lanServiceId` 或 `lanServiceOriginKey`），
 * 未携带注册表标识时保持原有的调用方直接指定目标的语义。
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

  try {
    const lanServiceId = readOptionalString(body, "lanServiceId")?.trim();
    let target: PreviewTarget;

    if (lanServiceId) {
      const record = getLanService(lanServiceId);
      if (!record) {
        return NextResponse.json(
          { ok: false, error: "未找到该内网服务记录，请刷新页面后重试。" },
          { status: 404 },
        );
      }
      if (!record.proxyEnabled) {
        return NextResponse.json(
          { ok: false, error: "该内网服务已停用反向代理，请先在「内网代理」页面启用。" },
          { status: 400 },
        );
      }
      target = toTargetFromRecord(record, body);
    } else {
      const registered = registerOnDemand(body);
      target = registered ? toTargetFromRecord(registered, body) : buildLegacyTarget(body);
    }

    const access = detectPreviewAccessContext(request);

    if (access.deliveryMode === "subdomain") {
      const proxyInfo = ensureWildcardProxyServerStarted();
      const created = createSubdomainPreviewSession({
        ...target,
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
        lanServiceId: target.serviceId,
      });
    }

    const direct = resolveDirectLanPreviewUrl(target);

    return NextResponse.json({
      ok: true,
      deliveryMode: "direct-lan" as const,
      previewUrl: direct.previewUrl,
      displayUrl: direct.previewUrl,
      subtitle: `内网直连 · ${direct.previewUrl}`,
      lanServiceId: target.serviceId,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "创建预览入口失败。" },
      { status: 400 },
    );
  }
}

/** 兼容尚未接入注册表的调用方：目标地址由请求体直接给出。 */
function buildLegacyTarget(body: Record<string, unknown>): PreviewTarget {
  const targetPort = Number(body.targetPort);
  const targetHost = readOptionalString(body, "targetHost")?.trim() || "127.0.0.1";
  // 该地址会进入 Location 响应头与隧道目的地址，注册表路径已由记录校验，这里同样不能放行任意串
  if (!isLanServiceHost(targetHost)) {
    throw new Error("目标地址无效（只能是 IP 或域名，不含协议、端口、路径或用户名）。");
  }
  return {
    mode: body.mode === "direct" ? "direct" : "ssh",
    hostId: readOptionalString(body, "hostId"),
    targetHost,
    targetPort,
    scheme: body.scheme === "https" ? "https" : "http",
    initialPath: readOptionalString(body, "initialPath") ?? "/",
    title: readOptionalString(body, "title"),
  };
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
