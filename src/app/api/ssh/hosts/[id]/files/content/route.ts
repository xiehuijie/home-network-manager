import { NextResponse, type NextRequest } from "next/server";

import { FileTransferError, sshFileTransfer } from "@/lib/ssh/file-transfer";
import { MAX_TEXT_EDIT_BYTES, parseModeString } from "@/lib/ssh/file-types";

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
      error: err instanceof Error ? err.message : "读写文件内容失败。",
    },
    { status: 500 },
  );
}

/**
 * GET /api/ssh/hosts/[id]/files/content?path=...&allowTruncated=0&asRoot=0
 * 读取远端文件元数据及文本内容（供 Monaco 编辑器与预览使用）。
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const filePath = request.nextUrl.searchParams.get("path");
  if (!filePath) {
    return NextResponse.json({ ok: false, error: "缺少文件路径参数 path。" }, { status: 400 });
  }

  const allowTruncated = request.nextUrl.searchParams.get("allowTruncated") === "1";
  const asRoot = request.nextUrl.searchParams.get("asRoot") === "1";

  try {
    const file = await sshFileTransfer.readFileText(id, filePath, {
      maxBytes: MAX_TEXT_EDIT_BYTES,
      allowTruncated,
      asRoot,
    });
    return NextResponse.json({ ok: true, file });
  } catch (err) {
    return toErrorResponse(err);
  }
}

type WriteContentBody = {
  path: string;
  content: string;
  asRoot?: boolean;
  expectedMtime?: number;
  force?: boolean;
  mode?: string | number;
};

/**
 * PUT /api/ssh/hosts/[id]/files/content
 * 原子保存远端文本文件（返回写入后的 SHA-256 与 mtime）。
 */
export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  let body: WriteContentBody;
  try {
    body = (await request.json()) as WriteContentBody;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是有效的 JSON。" }, { status: 400 });
  }

  if (!body.path || typeof body.content !== "string") {
    return NextResponse.json({ ok: false, error: "缺少 path 或 content 字段。" }, { status: 400 });
  }

  try {
    const mode =
      body.mode === undefined
        ? undefined
        : typeof body.mode === "number"
          ? body.mode
          : parseModeString(body.mode);

    const result = await sshFileTransfer.writeFileText(id, body.path, body.content, {
      asRoot: Boolean(body.asRoot),
      expectedMtime: body.expectedMtime,
      force: Boolean(body.force),
      mode,
      reason: `在线编辑保存 ${body.path}`,
    });
    return NextResponse.json({ ok: true, file: result });
  } catch (err) {
    return toErrorResponse(err);
  }
}
