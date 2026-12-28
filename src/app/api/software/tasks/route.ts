import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { type CreateSoftwareTaskInput, softwareTaskManager } from "@/lib/software/task-manager";
import type { SoftwareActionKind } from "@/lib/software/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_SOFTWARE_ACTIONS = new Set<SoftwareActionKind>([
  "install",
  "reinstall",
  "upgrade",
  "uninstall",
  "svc-start",
  "svc-stop",
  "svc-restart",
  "svc-enable",
  "svc-disable",
]);

/**
 * 获取后端当前运行中及尚未关闭的全部软件/系统维护任务（页面刷新或跨浏览器打开均可恢复）。
 */
export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    tasks: softwareTaskManager.listTasks(),
  });
}

/**
 * 在服务端创建并后台启动一个受管软件或系统维护任务（不随前端页面刷新中断）。
 */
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

  const hostId = typeof body.hostId === "string" ? body.hostId.trim() : "";
  const hostName = typeof body.hostName === "string" ? body.hostName.trim() : undefined;
  const title = typeof body.title === "string" ? body.title.trim() : "";

  const kind =
    body.kind === "system"
      ? "system"
      : body.kind === "system-pkg"
        ? "system-pkg"
        : body.kind === "software-extra"
          ? "software-extra"
          : body.kind === "mesh-deploy" ||
              body.kind === "services-deploy" ||
              body.kind === "proxy-deploy"
            ? body.kind
            : "software";

  const isDeployKind =
    kind === "mesh-deploy" || kind === "services-deploy" || kind === "proxy-deploy";

  if ((!isDeployKind && !hostId) || !title) {
    return NextResponse.json({ ok: false, error: "缺少主机标识或任务标题。" }, { status: 400 });
  }

  let input: CreateSoftwareTaskInput;
  if (isDeployKind) {
    const hostIds = Array.isArray(body.hostIds)
      ? body.hostIds.filter((x): x is string => typeof x === "string")
      : undefined;
    input = { kind, hostId: hostId || kind, hostName, title, hostIds };
  } else if (kind === "software") {
    const softwareId = typeof body.softwareId === "string" ? body.softwareId.trim() : "";
    const action =
      typeof body.action === "string" &&
      ALLOWED_SOFTWARE_ACTIONS.has(body.action as SoftwareActionKind)
        ? (body.action as SoftwareActionKind)
        : null;
    if (!softwareId || !action) {
      return NextResponse.json(
        { ok: false, error: "缺少有效的软件标识或操作类型。" },
        { status: 400 },
      );
    }
    input = { kind: "software", hostId, hostName, title, softwareId, action };
  } else if (kind === "software-extra") {
    const softwareId = typeof body.softwareId === "string" ? body.softwareId.trim() : "";
    const extraActionId = typeof body.extraActionId === "string" ? body.extraActionId.trim() : "";
    if (!softwareId || !extraActionId) {
      return NextResponse.json(
        { ok: false, error: "缺少有效的软件标识或专属操作 ID。" },
        { status: 400 },
      );
    }
    input = { kind: "software-extra", hostId, hostName, title, softwareId, extraActionId };
  } else if (kind === "system-pkg") {
    const packageName = typeof body.packageName === "string" ? body.packageName.trim() : "";
    if (!packageName) {
      return NextResponse.json({ ok: false, error: "缺少系统软件包名称。" }, { status: 400 });
    }
    input = { kind: "system-pkg", hostId, hostName, title, packageName };
  } else {
    const actionId = typeof body.actionId === "string" ? body.actionId.trim() : "";
    if (!actionId) {
      return NextResponse.json({ ok: false, error: "缺少系统维护操作标识。" }, { status: 400 });
    }
    input = { kind: "system", hostId, hostName, title, actionId };
  }

  try {
    const task = softwareTaskManager.createTask(input);
    return NextResponse.json({ ok: true, task });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "创建后台任务失败。" },
      { status: 400 },
    );
  }
}
