import { NextResponse } from "next/server";

import { startDeployJob } from "@/lib/deploy/deploy-job-manager";
import { buildMeshApiPayload } from "@/lib/mesh/config-builder";
import { verifyMeshNodes } from "@/lib/mesh/service";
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
  if ((hostIds ?? current.nodes.map((n) => n.hostId)).length === 0) {
    return NextResponse.json({ ok: false, error: "请先选择需要检测的组网节点。" }, { status: 400 });
  }

  const { alreadyRunning } = startDeployJob("mesh:verify", async () => {
    const nextState = await verifyMeshNodes(hostIds);
    const allReady = nextState.nodes.every((n) => nextState.capabilities[n.hostId]?.ok);
    return {
      ok: allReady,
      summary: "已完成设备选择与 WireGuard 环境检测，未填写的网卡与网段已自动填充。",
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
