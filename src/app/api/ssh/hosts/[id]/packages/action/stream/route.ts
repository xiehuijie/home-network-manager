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
 * 流式执行软件安装/升级/卸载/服务控制，或系统适配器特有维护动作（通过 SSE 实时推送输出）。
 */
export async function POST(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  const state = hostSoftwareService.getHostState(id);
  if (!state.verified || !state.adapterId) {
    return NextResponse.json(
      { ok: false, error: "请先为主机配置并校验系统适配器，再执行维护操作。" },
      { status: 400 },
    );
  }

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

  let softwareId = "";
  let softwareAction: SoftwareActionKind | null = null;
  let systemActionId = "";
  let packageName = "";

  if (kind === "software") {
    softwareId = typeof body.softwareId === "string" ? body.softwareId.trim() : "";
    softwareAction =
      typeof body.action === "string" &&
      ALLOWED_SOFTWARE_ACTIONS.has(body.action as SoftwareActionKind)
        ? (body.action as SoftwareActionKind)
        : null;
    if (!softwareId || !softwareAction) {
      return NextResponse.json(
        { ok: false, error: "缺少有效的软件标识或操作类型。" },
        { status: 400 },
      );
    }
  } else if (kind === "system-pkg") {
    packageName = typeof body.packageName === "string" ? body.packageName.trim() : "";
    if (!packageName) {
      return NextResponse.json({ ok: false, error: "缺少系统软件包名称。" }, { status: 400 });
    }
  } else {
    systemActionId = typeof body.actionId === "string" ? body.actionId.trim() : "";
    if (!systemActionId) {
      return NextResponse.json({ ok: false, error: "缺少系统维护操作标识。" }, { status: 400 });
    }
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // ignore
        }
      };

      try {
        send("start", {
          kind,
          softwareId,
          action: softwareAction,
          actionId: systemActionId,
          packageName,
        });
        const result =
          kind === "software" && softwareAction
            ? await hostSoftwareService.streamSoftwareAction(
                id,
                softwareId,
                softwareAction,
                (chunk) => send("output", { data: chunk }),
                request.signal,
              )
            : kind === "system-pkg"
              ? await hostSoftwareService.streamSystemPackageUpgrade(
                  id,
                  packageName,
                  (chunk) => send("output", { data: chunk }),
                  request.signal,
                )
              : await hostSoftwareService.streamSystemAction(
                  id,
                  systemActionId,
                  (chunk) => send("output", { data: chunk }),
                  request.signal,
                );
        send("done", result);
      } catch (err) {
        send("output", {
          data: `\n[ERROR] ${err instanceof Error ? err.message : "命令执行失败"}\n`,
        });
        send("done", { ok: false, exitCode: 1 });
      } finally {
        try {
          controller.close();
        } catch {
          // ignore
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
