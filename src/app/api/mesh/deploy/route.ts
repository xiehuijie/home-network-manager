import { NextResponse } from "next/server";

import { startDeployJob } from "@/lib/deploy/deploy-job-manager";
import { buildMeshApiPayload } from "@/lib/mesh/config-builder";
import { deployMeshConfig } from "@/lib/mesh/service";
import { readMeshWorkspace } from "@/lib/mesh/store";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let hostIds: string[] | undefined;
  try {
    const body = (await request.json().catch(() => ({}))) as { hostIds?: unknown };
    if (Array.isArray(body.hostIds)) {
      hostIds = body.hostIds.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // ignore
  }

  const current = readMeshWorkspace();
  if (current.nodes.length === 0) {
    return NextResponse.json(
      { ok: false, error: "请先选择并配置组网节点后再下发。" },
      { status: 400 },
    );
  }

  const { alreadyRunning } = startDeployJob("mesh", async () => {
    const nextState = await deployMeshConfig(hostIds);
    const overallOk = Boolean(nextState.lastDeploy?.overallOk);
    return {
      ok: overallOk,
      summary: overallOk
        ? "已将 WireGuard 配置下发至全部节点并启动隧道。"
        : "部分节点下发失败，请查看页面底部的下发日志。",
    };
  });

  const latest = readMeshWorkspace();
  return NextResponse.json({
    ok: true,
    alreadyRunning,
    state: latest,
    ...buildMeshApiPayload(latest),
  });
}
