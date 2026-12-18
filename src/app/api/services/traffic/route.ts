import { NextResponse } from "next/server";

import { collectTrafficLogsFromGateways } from "@/lib/services/gateway-service";
import { queryTrafficStats } from "@/lib/services/traffic-db";
import type { TrafficSortBy, TrafficSortDir, TrafficStatusGroupFilter } from "@/lib/services/types";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_STATUS_GROUPS = new Set<TrafficStatusGroupFilter>([
  "all",
  "2xx",
  "3xx",
  "4xx",
  "5xx",
]);
const ALLOWED_SORT_BY = new Set<TrafficSortBy>(["ts", "latency", "bytes"]);

export async function GET(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const serviceId = searchParams.get("serviceId")?.trim() || undefined;
  const hostId = searchParams.get("hostId")?.trim() || undefined;
  const rangeHours = Number(searchParams.get("rangeHours")) || 24;
  const search = searchParams.get("search")?.trim() || undefined;
  const page = Number(searchParams.get("page")) || 1;
  const pageSize = Number(searchParams.get("pageSize") ?? searchParams.get("limit")) || 20;

  const rawStatusGroup = searchParams.get("statusGroup") as TrafficStatusGroupFilter | null;
  const statusGroup =
    rawStatusGroup && ALLOWED_STATUS_GROUPS.has(rawStatusGroup) ? rawStatusGroup : "all";
  const rawSortBy = searchParams.get("sortBy") as TrafficSortBy | null;
  const sortBy = rawSortBy && ALLOWED_SORT_BY.has(rawSortBy) ? rawSortBy : "ts";
  const sortDir: TrafficSortDir = searchParams.get("sortDir") === "asc" ? "asc" : "desc";

  try {
    const stats = queryTrafficStats({
      serviceId,
      hostId,
      rangeHours,
      search,
      statusGroup,
      sortBy,
      sortDir,
      page,
      pageSize,
    });
    return NextResponse.json({ ok: true, stats });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "查询流量统计失败。" },
      { status: 400 },
    );
  }
}

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: {
    serviceId?: string;
    hostId?: string;
    rangeHours?: number;
    search?: string;
    statusGroup?: TrafficStatusGroupFilter;
    sortBy?: TrafficSortBy;
    sortDir?: TrafficSortDir;
    page?: number;
    pageSize?: number;
  } = {};
  try {
    body = (await request.json().catch(() => ({}))) as typeof body;
  } catch {
    // ignore
  }

  try {
    const collect = await collectTrafficLogsFromGateways();
    const stats = queryTrafficStats({
      serviceId: body.serviceId,
      hostId: body.hostId,
      rangeHours: body.rangeHours ?? 24,
      search: body.search,
      statusGroup: body.statusGroup,
      sortBy: body.sortBy,
      sortDir: body.sortDir,
      page: body.page ?? 1,
      pageSize: body.pageSize ?? 20,
    });
    return NextResponse.json({ ok: true, collect, stats });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "采集网关日志失败。" },
      { status: 400 },
    );
  }
}
