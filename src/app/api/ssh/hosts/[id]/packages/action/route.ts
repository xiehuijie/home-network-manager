import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { hostSoftwareService } from "@/lib/software/service";
import type { SoftwareActionKind } from "@/lib/software/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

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
 * 同步执行单次软件或系统操作，返回完整输出及最新后端缓存状态。
 */
export async function POST(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  let body: {
    kind?: unknown;
    softwareId?: unknown;
    action?: unknown;
    actionId?: unknown;
    packageName?: unknown;
  };
  try {
    body = (await request.json()) as {
      kind?: unknown;
      softwareId?: unknown;
      action?: unknown;
      actionId?: unknown;
      packageName?: unknown;
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const kind =
    body.kind === "system" ? "system" : body.kind === "system-pkg" ? "system-pkg" : "software";
  let output = "";

  try {
    const result =
      kind === "software"
        ? await (async () => {
            const softwareId = typeof body.softwareId === "string" ? body.softwareId.trim() : "";
            const action =
              typeof body.action === "string" &&
              ALLOWED_SOFTWARE_ACTIONS.has(body.action as SoftwareActionKind)
                ? (body.action as SoftwareActionKind)
                : null;
            if (!softwareId || !action) {
              throw new Error("缺少有效的软件标识或操作类型。");
            }
            return hostSoftwareService.streamSoftwareAction(id, softwareId, action, (chunk) => {
              output += chunk;
            });
          })()
        : kind === "system-pkg"
          ? await (async () => {
              const packageName =
                typeof body.packageName === "string" ? body.packageName.trim() : "";
              if (!packageName) {
                throw new Error("缺少系统软件包名称。");
              }
              return hostSoftwareService.streamSystemPackageUpgrade(id, packageName, (chunk) => {
                output += chunk;
              });
            })()
          : await (async () => {
              const actionId = typeof body.actionId === "string" ? body.actionId.trim() : "";
              if (!actionId) {
                throw new Error("缺少系统维护操作标识。");
              }
              return hostSoftwareService.streamSystemAction(id, actionId, (chunk) => {
                output += chunk;
              });
            })();

    return NextResponse.json({
      ok: true,
      result: { ...result, output },
      state: hostSoftwareService.getHostState(id),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "执行软件维护操作失败。" },
      { status: 400 },
    );
  }
}
