import { NextResponse } from "next/server";

import { startDeployJob } from "@/lib/deploy/deploy-job-manager";
import { buildMeshApiPayload } from "@/lib/mesh/config-builder";
import { testMeshConnectivity } from "@/lib/mesh/service";
import { readMeshWorkspace } from "@/lib/mesh/store";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const current = readMeshWorkspace();
  const enabledClientCount = current.clients.filter((c) => c.enabled).length;
  if (current.nodes.length === 0 || (current.nodes.length < 2 && enabledClientCount === 0)) {
    return NextResponse.json(
      {
        ok: false,
        error: "至少需要 2 台组网节点，或 1 台节点搭配已启用的漫游客户端才能执行互联互通测试。",
      },
      { status: 400 },
    );
  }

  const { alreadyRunning } = startDeployJob("mesh:test", async () => {
    const nextState = await testMeshConnectivity();
    const overallOk = Boolean(nextState.lastTest?.overallOk);
    const roamingClients = nextState.lastTest?.roamingClients ?? [];
    const onlineRoamingCount = roamingClients.filter(
      (c) => c.reachable || c.handshakeOnline,
    ).length;
    const roamingSuffix =
      roamingClients.length > 0
        ? `（漫游设备在线 ${onlineRoamingCount}/${roamingClients.length} 台）`
        : "";
    return {
      ok: overallOk,
      summary: overallOk
        ? `全网互联互通测试通过，各节点隧道与局域网均已连通${roamingSuffix}。`
        : `测试完成，部分链路异常，请查看互联拓扑测试报告${roamingSuffix}。`,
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
