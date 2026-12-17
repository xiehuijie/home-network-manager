import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { NextResponse, type NextRequest } from "next/server";

import { FileTransferError, sshFileTransfer } from "@/lib/ssh/file-transfer";
import { sanitizeEntryName } from "@/lib/ssh/file-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/ssh/hosts/[id]/files/upload?dir=/path&name=file.bin&asRoot=0
 * 零拷贝二进制流式上传：
 * - 直接将 HTTP 请求体流式写入远端临时文件，边传输边计算 SHA-256；
 * - 若客户端通过 `X-Content-SHA256` 携带摘要，服务端自动校验一致性后再原子重命名落盘；
 * - 避免将大文件完整缓存在服务端内存或 Base64 膨胀。
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const dir = request.nextUrl.searchParams.get("dir") ?? "~";
  const rawName = request.nextUrl.searchParams.get("name");
  const asRoot = request.nextUrl.searchParams.get("asRoot") === "1";

  if (!rawName) {
    return NextResponse.json({ ok: false, error: "缺少文件名参数 name。" }, { status: 400 });
  }

  let safeName: string;
  try {
    safeName = sanitizeEntryName(rawName);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "文件名无效。" },
      { status: 400 },
    );
  }

  if (!request.body) {
    return NextResponse.json({ ok: false, error: "上传内容为空。" }, { status: 400 });
  }

  const expectedSha256 = request.headers.get("x-content-sha256")?.trim() || undefined;
  const targetPath = dir === "~" ? `~/${safeName}` : path.posix.join(dir, safeName);

  try {
    const nodeStream = Readable.fromWeb(request.body as unknown as NodeWebReadableStream);
    const result = await sshFileTransfer.uploadStream(id, targetPath, nodeStream, {
      expectedSha256,
      asRoot,
      reason: `网页端上传文件 ${targetPath}`,
    });
    return NextResponse.json({ ok: true, file: result });
  } catch (err) {
    if (err instanceof FileTransferError) {
      return NextResponse.json(
        { ok: false, code: err.code, error: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      {
        ok: false,
        code: "UPLOAD_FAILED",
        error: err instanceof Error ? err.message : "上传文件失败。",
      },
      { status: 500 },
    );
  }
}
