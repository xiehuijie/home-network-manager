import { NextResponse } from "next/server";

import { applyHostNetworkSafely, getHostNetworkSnapshot } from "@/lib/host-config/network";
import type { NetworkSafeApplyInput } from "@/lib/host-config/types";
import { getSshHostPublic, getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const snapshot = await getHostNetworkSnapshot(id);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取网络配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as NetworkSafeApplyInput | null;
    if (!body || typeof body.probeHost !== "string") {
      return NextResponse.json({ ok: false, error: "请提供连通性探测地址。" }, { status: 400 });
    }
    const result = await applyHostNetworkSafely(id, body);
    const updatedHost = result.hostAddressSynced ? getSshHostPublic(id) : undefined;
    return NextResponse.json({ ok: result.ok, result, host: updatedHost });
  } catch (error) {
    const message = error instanceof Error ? error.message : "应用网络配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
