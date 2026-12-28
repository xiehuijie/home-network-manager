import { NextResponse } from "next/server";

import { isSupportedDnsProvider } from "@/lib/services/dns-providers";
import {
  buildCertZipBuffer,
  importDdnsGoCredentialsFromHost,
  parseX509Metadata,
  startAcmeCertificateIssuance,
} from "@/lib/services/ssl-issuer";
import {
  deleteCertificateRecord,
  readCertFiles,
  readServicesWorkspace,
  setCertificateAutoRenew,
  upsertCertificateRecord,
} from "@/lib/services/store";
import type { DnsProviderCredentials, DnsProviderId } from "@/lib/services/types";
import { getServerSession } from "@/lib/session";

import { buildServicesApiPayload } from "@/lib/services/payload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const id = new URL(request.url).searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "缺少证书 ID。" }, { status: 400 });
  }

  const state = readServicesWorkspace();
  const cert = state.certificates.find((c) => c.id === id);
  if (!cert) {
    return NextResponse.json({ ok: false, error: "未找到指定的证书配置。" }, { status: 404 });
  }

  const files = readCertFiles(id);
  if (!files) {
    return NextResponse.json(
      { ok: false, error: "该证书尚未签发或未上传证书文件。" },
      { status: 404 },
    );
  }

  const zipBuffer = buildCertZipBuffer([
    { name: "fullchain.pem", content: files.certPem },
    { name: "privkey.pem", content: files.keyPem },
  ]);

  const rawBase = (cert.domains[0] || cert.name || cert.id)
    .replace(/^\*\./, "wildcard.")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const fileName = `${rawBase || cert.id}-ssl-cert.zip`;

  return new Response(new Uint8Array(zipBuffer), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "Cache-Control": "no-store",
    },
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

  try {
    // 1. 从远端主机 DDNS-Go 配置一键读取 DNS 凭证
    if (body.action === "import-ddns-go") {
      const hostId = typeof body.hostId === "string" ? body.hostId.trim() : "";
      if (!hostId) {
        return NextResponse.json(
          { ok: false, error: "请选择运行 DDNS-Go 的主机。" },
          { status: 400 },
        );
      }
      const profiles = await importDdnsGoCredentialsFromHost(hostId);
      return NextResponse.json({ ok: true, profiles });
    }

    // 2. 由当前 Node 后端异步启动 ACME DNS-01 单一签发（状态持久化并在后端维护）
    if (body.action === "issue") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) {
        return NextResponse.json({ ok: false, error: "缺少证书 ID。" }, { status: 400 });
      }
      const nextState = await startAcmeCertificateIssuance(id);
      return NextResponse.json(buildServicesApiPayload(nextState));
    }

    // 2.5 启用 / 禁用 ACME 证书到期前 7 日自动续签
    if (body.action === "toggle-auto-renew") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) {
        return NextResponse.json({ ok: false, error: "缺少证书 ID。" }, { status: 400 });
      }
      const nextState = setCertificateAutoRenew(id, Boolean(body.autoRenew));
      return NextResponse.json(buildServicesApiPayload(nextState));
    }

    // 3. 新增 / 编辑证书（ACME 或手动上传 PEM）
    const source = body.source === "manual" ? "manual" : "acme";
    const rawDomains = Array.isArray(body.domains)
      ? body.domains.map((d) => String(d))
      : typeof body.domains === "string"
        ? body.domains.split(/[,\s]+/)
        : [];

    const certPem = typeof body.certPem === "string" ? body.certPem.trim() : undefined;
    const keyPem = typeof body.keyPem === "string" ? body.keyPem.trim() : undefined;
    const parsedMeta = certPem ? parseX509Metadata(certPem) : {};

    let dnsProvider: DnsProviderId | undefined;
    let dnsCredentials: DnsProviderCredentials | undefined;
    if (isSupportedDnsProvider(body.dnsProvider)) {
      dnsProvider = body.dnsProvider;
      const accessKeyId = typeof body.accessKeyId === "string" ? body.accessKeyId.trim() : "";
      const accessKeySecret =
        typeof body.accessKeySecret === "string" ? body.accessKeySecret.trim() : "";
      const apiToken = typeof body.apiToken === "string" ? body.apiToken.trim() : "";
      if (
        apiToken ||
        (accessKeyId && accessKeySecret) ||
        (dnsProvider === "godaddy" && accessKeySecret)
      ) {
        dnsCredentials = {
          provider: dnsProvider,
          accessKeyId: accessKeyId || undefined,
          accessKeySecret: accessKeySecret || undefined,
          apiToken: apiToken || undefined,
        };
      }
    }

    const { state, cert } = upsertCertificateRecord({
      id: typeof body.id === "string" ? body.id : undefined,
      name: typeof body.name === "string" ? body.name : "",
      domains: rawDomains,
      source,
      email: typeof body.email === "string" ? body.email : undefined,
      dnsProvider,
      dnsCredentials,
      autoRenew: typeof body.autoRenew === "boolean" ? body.autoRenew : undefined,
      certPem,
      keyPem,
      status: source === "manual" && certPem && keyPem ? "valid" : undefined,
      issuer: parsedMeta.issuer,
      notBefore: parsedMeta.notBefore,
      notAfter: parsedMeta.notAfter,
      lastIssuedAt: source === "manual" && certPem && keyPem ? new Date().toISOString() : undefined,
    });

    return NextResponse.json({ ...buildServicesApiPayload(state), certId: cert.id });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "证书操作失败。" },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const id = new URL(request.url).searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "缺少证书 ID。" }, { status: 400 });
  }

  const state = deleteCertificateRecord(id);
  return NextResponse.json(buildServicesApiPayload(state));
}
