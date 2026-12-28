import { NextResponse, type NextRequest } from "next/server";

import { isAdminPasswordConfigured } from "@/lib/auth";
import { inspectBackupBinary } from "@/lib/backup/service";
import { MAX_BACKUP_UPLOAD_BYTES } from "@/lib/backup/types";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function extractUploadedBuffer(request: NextRequest): Promise<Buffer> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new Error("请先选择要上传的 .bin 备份文件。");
    }
    if (file.size <= 0) {
      throw new Error("上传的备份文件为空。");
    }
    if (file.size > MAX_BACKUP_UPLOAD_BYTES) {
      throw new Error("备份文件体积超出 128 MB 上限。");
    }
    return Buffer.from(await file.arrayBuffer());
  }

  const arr = await request.arrayBuffer();
  if (arr.byteLength <= 0) {
    throw new Error("上传的备份文件为空。");
  }
  if (arr.byteLength > MAX_BACKUP_UPLOAD_BYTES) {
    throw new Error("备份文件体积超出 128 MB 上限。");
  }
  return Buffer.from(arr);
}

export async function POST(request: NextRequest) {
  // 一旦系统已配置过管理员密码，必须经过管理员登录鉴权；仅允许未初始化空实例免登录预检恢复
  if (isAdminPasswordConfigured()) {
    const session = await getServerSession();
    if (!session) {
      return NextResponse.json({ ok: false, error: "未授权访问，请先登录。" }, { status: 401 });
    }
  }

  try {
    const buffer = await extractUploadedBuffer(request);
    const report = inspectBackupBinary(buffer);
    return NextResponse.json({ ok: true, report });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "备份文件解析失败。" },
      { status: 400 },
    );
  }
}
