import { NextResponse, type NextRequest } from "next/server";

import { isAdminPasswordConfigured } from "@/lib/auth";
import { importFullBackupBinary } from "@/lib/backup/service";
import { MAX_BACKUP_UPLOAD_BYTES } from "@/lib/backup/types";
import { getServerSession, setServerSessionCookie } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIN_FAIL_DELAY_MS = 350;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function POST(request: NextRequest) {
  // 一旦系统已配置过管理员密码，必须经过管理员登录鉴权；仅允许未初始化空实例免登录恢复
  if (isAdminPasswordConfigured()) {
    const session = await getServerSession();
    if (!session) {
      return NextResponse.json({ ok: false, error: "未授权访问，请先登录。" }, { status: 401 });
    }
  }

  const startedAt = Date.now();

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    const rawPassword = formData.get("password");
    const rawConfirm = formData.get("confirmOverwrite");
    const rawIncludeAux = formData.get("includeAuxiliary");
    const password = typeof rawPassword === "string" ? rawPassword : "";
    const confirmRaw = (typeof rawConfirm === "string" ? rawConfirm : "").toLowerCase();
    const includeAuxRaw = (
      typeof rawIncludeAux === "string" ? rawIncludeAux : "true"
    ).toLowerCase();

    if (!(file instanceof File) || file.size <= 0) {
      return NextResponse.json(
        { ok: false, error: "请先选择要导入的 .bin 备份文件。" },
        { status: 400 },
      );
    }
    if (file.size > MAX_BACKUP_UPLOAD_BYTES) {
      return NextResponse.json(
        { ok: false, error: "备份文件体积超出 128 MB 上限。" },
        { status: 400 },
      );
    }

    const confirmOverwrite = confirmRaw === "true" || confirmRaw === "1" || confirmRaw === "yes";
    const includeAuxiliary = !(includeAuxRaw === "false" || includeAuxRaw === "0");

    const buffer = Buffer.from(await file.arrayBuffer());
    const result = importFullBackupBinary(buffer, {
      password,
      confirmOverwrite,
      includeAuxiliary,
    });

    // 基于刚刚恢复的新 auth.json（已轮换 sessionVersion）为当前已通过验密的浏览器直接签发新登录态 Cookie
    await setServerSessionCookie();

    return NextResponse.json({ ok: true, result });
  } catch (err) {
    // 验密或导入失败时增加最小延迟，缓解密码暴力探测
    const elapsed = Date.now() - startedAt;
    if (elapsed < MIN_FAIL_DELAY_MS) {
      await sleep(MIN_FAIL_DELAY_MS - elapsed);
    }

    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "配置导入失败。" },
      { status: 400 },
    );
  }
}
