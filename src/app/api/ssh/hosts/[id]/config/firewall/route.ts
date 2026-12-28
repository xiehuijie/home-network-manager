import { NextResponse } from "next/server";

import {
  addHostFirewallRule,
  deleteHostFirewallRule,
  getHostFirewallSnapshot,
  toggleHostFirewall,
} from "@/lib/host-config/firewall";
import type { AddFirewallRuleInput, DeleteFirewallRuleInput } from "@/lib/host-config/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const snapshot = await getHostFirewallSnapshot(id);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取防火墙状态失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as
      | { op: "toggle"; enable: boolean }
      | ({ op: "add" } & AddFirewallRuleInput)
      | null;

    if (!body || !("op" in body)) {
      return NextResponse.json({ ok: false, error: "缺少操作类型。" }, { status: 400 });
    }

    if (body.op === "toggle") {
      const snapshot = await toggleHostFirewall(id, Boolean(body.enable));
      return NextResponse.json({ ok: true, snapshot });
    }
    if (body.op === "add") {
      const snapshot = await addHostFirewallRule(id, body);
      return NextResponse.json({ ok: true, snapshot });
    }
    return NextResponse.json({ ok: false, error: "不支持的操作。" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "执行防火墙操作失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as DeleteFirewallRuleInput | null;
    if (!body) {
      return NextResponse.json({ ok: false, error: "缺少待删除规则参数。" }, { status: 400 });
    }
    const snapshot = await deleteHostFirewallRule(id, body);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "删除防火墙规则失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
