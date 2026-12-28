import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";

import { FileTransferError, sshFileTransfer } from "@/lib/ssh/file-transfer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAFE_INLINE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-icon",
  "image/avif",
  "application/pdf",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/flac",
  "audio/mp4",
  "audio/aac",
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

function encodeRfc5987Filename(filename: string): string {
  return encodeURIComponent(filename)
    .replaceAll("'", "%27")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("*", "%2A");
}

/**
 * GET /api/ssh/hosts/[id]/files/download?path=...&inline=0
 * 零拷贝流式下载或安全内联预览（仅允许安全媒体类型内联，阻断同源 XSS）。
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const filePath = request.nextUrl.searchParams.get("path");
  if (!filePath) {
    return NextResponse.json({ ok: false, error: "缺少文件路径参数 path。" }, { status: 400 });
  }
  const wantInline = request.nextUrl.searchParams.get("inline") === "1";

  try {
    const dl = await sshFileTransfer.createDownloadStream(id, filePath);

    request.signal.addEventListener(
      "abort",
      () => {
        dl.cleanup();
      },
      { once: true },
    );

    const canInline = wantInline && SAFE_INLINE_MIMES.has(dl.mimeType);
    const encodedName = encodeRfc5987Filename(dl.filename);
    const asciiFallback = dl.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");

    const headers = new Headers();
    headers.set("Content-Type", canInline ? dl.mimeType : "application/octet-stream");
    headers.set(
      "Content-Disposition",
      `${canInline ? "inline" : "attachment"}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
    );
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "private, no-store");
    if (canInline) {
      headers.set(
        "Content-Security-Policy",
        "default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'unsafe-inline'; sandbox",
      );
    }
    if (dl.size !== undefined && Number.isFinite(dl.size)) {
      headers.set("Content-Length", String(dl.size));
    }

    const webStream = Readable.toWeb(dl.stream) as ReadableStream<Uint8Array>;
    return new Response(webStream, { status: 200, headers });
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
        code: "DOWNLOAD_FAILED",
        error: err instanceof Error ? err.message : "下载文件失败。",
      },
      { status: 500 },
    );
  }
}
