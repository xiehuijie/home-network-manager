import { NextResponse } from "next/server";

import { buildMeshApiPayload } from "@/lib/mesh/config-builder";
import {
  pruneOrphanedMeshHosts,
  rotateMeshNodeKeys,
  saveMeshGlobalAndNodes,
  syncSelectedMeshNodes,
} from "@/lib/mesh/store";
import type {
  MeshGlobalConfig,
  MeshNodeConfig,
  MeshRoamingConfig,
  MeshWorkspaceState,
} from "@/lib/mesh/types";
import { getServerSession } from "@/lib/session";
import { listSshHostRecords } from "@/lib/ssh/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function buildWorkspaceResponse(state: MeshWorkspaceState) {
  return { ok: true, state, ...buildMeshApiPayload(state) };
}

export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }
  const validHostIds = new Set(listSshHostRecords().map((h) => h.id));
  return NextResponse.json(buildWorkspaceResponse(pruneOrphanedMeshHosts(validHostIds)));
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
    if (body.action === "sync-nodes") {
      const hostIds = Array.isArray(body.hostIds)
        ? body.hostIds.filter((x): x is string => typeof x === "string")
        : [];
      const state = syncSelectedMeshNodes(hostIds);
      return NextResponse.json(buildWorkspaceResponse(state));
    }

    if (body.action === "rotate-node-key" && typeof body.hostId === "string") {
      const state = rotateMeshNodeKeys(body.hostId);
      return NextResponse.json(buildWorkspaceResponse(state));
    }

    return NextResponse.json({ ok: false, error: "不支持的操作类型。" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "操作失败。" },
      { status: 400 },
    );
  }
}

export async function PUT(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: {
    global?: Partial<MeshGlobalConfig>;
    roaming?: Partial<MeshRoamingConfig>;
    nodes?: MeshNodeConfig[];
  };
  try {
    body = (await request.json()) as {
      global?: Partial<MeshGlobalConfig>;
      roaming?: Partial<MeshRoamingConfig>;
      nodes?: MeshNodeConfig[];
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  try {
    const state = saveMeshGlobalAndNodes({
      global: body.global,
      roaming: body.roaming,
      nodes: body.nodes,
    });
    return NextResponse.json(buildWorkspaceResponse(state));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存组网配置失败。" },
      { status: 400 },
    );
  }
}
