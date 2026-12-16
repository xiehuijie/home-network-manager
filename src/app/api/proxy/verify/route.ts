import { NextResponse } from "next/server";

import { startDeployJob } from "@/lib/deploy/deploy-job-manager";
import { buildProxyApiPayload } from "@/lib/proxy/payload";
import { verifyProxyNodes } from "@/lib/proxy/proxy-service";
import { readTransparentProxyWorkspace } from "@/lib/proxy/store";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { hostIds?: unknown } = {};
  try {
    body = (await request.json()) as { hostIds?: unknown };
  } catch {
    body = {};
  }

  const hostIds = Array.isArray(body.hostIds)
    ? body.hostIds.filter((x): x is string => typeof x === "string")
    : undefined;

  const current = readTransparentProxyWorkspace();
  const effectiveIds = hostIds && hostIds.length > 0 ? hostIds : current.targetHostIds;
  if (effectiveIds.length === 0) {
    return NextResponse.json(
      { ok: false, error: "请先勾选至少一台需要检测的透明代理节点。" },
      { status: 400 },
    );
  }

  const { alreadyRunning } = startDeployJob("proxy:verify", async () => {
    const { capabilities } = await verifyProxyNodes(effectiveIds);
    const caps = Object.values(capabilities);
    const ready = caps.filter((c) => c.ok).length;
    return {
      ok: ready === caps.length,
      summary:
        ready === caps.length
          ? `环境检测完成：全部 ${ready} 台目标节点均已就绪。`
          : `环境检测完成：${ready}/${caps.length} 台就绪，未安装 Mihomo 的节点请前往「软件管理」一键安装。`,
    };
  });

  return NextResponse.json({
    ...buildProxyApiPayload(readTransparentProxyWorkspace()),
    alreadyRunning,
  });
}
