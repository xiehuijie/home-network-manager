import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshActivityStore } from "@/lib/ssh/activity-store";
import { getSshHostPublic } from "@/lib/ssh/store";
import type { SshActivityCategory, SshActivityStatus } from "@/lib/ssh/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  const host = getSshHostPublic(id);
  if (!host) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  const url = new URL(request.url);
  const category = (url.searchParams.get("category") ?? "all") as SshActivityCategory | "all";
  const status = (url.searchParams.get("status") ?? "all") as SshActivityStatus | "all";
  const search = url.searchParams.get("search") ?? undefined;
  const limitRaw = Number(url.searchParams.get("limit") ?? 50);
  const offsetRaw = Number(url.searchParams.get("offset") ?? 0);

  const result = sshActivityStore.listHostActivities(id, {
    category,
    status,
    search,
    limit: Number.isFinite(limitRaw) ? limitRaw : 50,
    offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
  });

  return NextResponse.json({
    ok: true,
    hostName: host.name,
    ...result,
  });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  const host = getSshHostPublic(id);
  if (!host) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  const deletedCount = sshActivityStore.clearHostHistory(id);
  return NextResponse.json({ ok: true, deletedCount });
}
