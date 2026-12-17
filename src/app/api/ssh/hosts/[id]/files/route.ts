import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";

import { FileTransferError, sshFileTransfer } from "@/lib/ssh/file-transfer";
import { parseModeString, sanitizeEntryName } from "@/lib/ssh/file-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function toErrorResponse(err: unknown) {
  if (err instanceof FileTransferError) {
    return NextResponse.json(
      { ok: false, code: err.code, error: err.message },
      { status: err.statusCode },
    );
  }
  return NextResponse.json(
    {
      ok: false,
      code: "INTERNAL_ERROR",
      error: err instanceof Error ? err.message : "远端文件操作失败。",
    },
    { status: 500 },
  );
}

/**
 * GET /api/ssh/hosts/[id]/files?path=~
 * 列出指定主机上的远端目录结构。
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const dirPath = request.nextUrl.searchParams.get("path") ?? "~";

  try {
    const listing = await sshFileTransfer.listDirectory(id, dirPath);
    return NextResponse.json({ ok: true, listing });
  } catch (err) {
    return toErrorResponse(err);
  }
}

type FileMutationBody =
  | { action: "mkdir"; dir: string; name: string }
  | { action: "createFile"; dir: string; name: string; content?: string }
  | { action: "rename"; oldPath: string; newPath: string }
  | { action: "delete"; path: string; recursive?: boolean }
  | { action: "chmod"; path: string; mode: string | number };

/**
 * POST /api/ssh/hosts/[id]/files
 * 执行目录/文件变更：新建目录、新建空白文件、重命名/移动、删除、修改权限。
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  let body: FileMutationBody;
  try {
    body = (await request.json()) as FileMutationBody;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是有效的 JSON。" }, { status: 400 });
  }

  try {
    switch (body.action) {
      case "mkdir": {
        const safeName = sanitizeEntryName(body.name);
        const target = path.posix.join(body.dir || "/", safeName);
        const result = await sshFileTransfer.mkdir(id, target);
        return NextResponse.json({ ok: true, ...result });
      }
      case "createFile": {
        const safeName = sanitizeEntryName(body.name);
        const target = path.posix.join(body.dir || "/", safeName);
        const result = await sshFileTransfer.writeFileText(id, target, body.content ?? "", {
          reason: `新建文件 ${target}`,
        });
        return NextResponse.json({ ok: true, file: result });
      }
      case "rename": {
        if (!body.oldPath || !body.newPath) {
          return NextResponse.json({ ok: false, error: "缺少原路径或目标路径。" }, { status: 400 });
        }
        const result = await sshFileTransfer.rename(id, body.oldPath, body.newPath);
        return NextResponse.json({ ok: true, ...result });
      }
      case "delete": {
        if (!body.path) {
          return NextResponse.json({ ok: false, error: "缺少要删除的路径。" }, { status: 400 });
        }
        const result = await sshFileTransfer.deletePath(id, body.path, {
          recursive: Boolean(body.recursive),
        });
        return NextResponse.json({ ok: true, ...result });
      }
      case "chmod": {
        if (!body.path) {
          return NextResponse.json({ ok: false, error: "缺少目标路径。" }, { status: 400 });
        }
        const mode =
          typeof body.mode === "number" ? body.mode : parseModeString(String(body.mode ?? ""));
        const result = await sshFileTransfer.chmod(id, body.path, mode);
        return NextResponse.json({ ok: true, ...result });
      }
      default:
        return NextResponse.json({ ok: false, error: "不支持的文件操作类型。" }, { status: 400 });
    }
  } catch (err) {
    return toErrorResponse(err);
  }
}
