import { NextResponse } from "next/server";
import QRCode from "qrcode";

import { buildClientWireGuardConfig, buildMeshApiPayload } from "@/lib/mesh/config-builder";
import { deleteMeshClient, readMeshWorkspace } from "@/lib/mesh/store";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ clientId: string }>;
};

/**
 * 获取指定漫游客户端的 WireGuard `.conf` 文本与高清二维码 DataURL，方便手机/平板扫码一键接入。
 */
export async function GET(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { clientId } = await context.params;
  const state = readMeshWorkspace();
  const client = state.clients.find((c) => c.id === clientId);
  if (!client) {
    return NextResponse.json({ ok: false, error: "未找到指定的漫游客户端。" }, { status: 404 });
  }

  try {
    const { config, hubNode, linkMode, peerNodes } = buildClientWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      client,
      state.clients,
    );
    const qrDataUrl = await QRCode.toDataURL(config, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 320,
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    });

    return NextResponse.json({
      ok: true,
      client,
      hubNodeName: hubNode.name,
      linkMode,
      peerNodeNames: peerNodes.map((node) => node.name || node.hostId),
      config,
      qrDataUrl,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "生成客户端配置失败。" },
      { status: 400 },
    );
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { clientId } = await context.params;
  const state = deleteMeshClient(clientId);

  return NextResponse.json({
    ok: true,
    state,
    ...buildMeshApiPayload(state),
  });
}
