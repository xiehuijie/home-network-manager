import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { testSshHostConnection } from "@/lib/ssh/client";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  const record = getSshHostRecord(id);
  if (!record) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  const result = await testSshHostConnection(record);
  return NextResponse.json({ ok: true, result });
}
