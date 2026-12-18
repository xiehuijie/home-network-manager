import { NextResponse, type NextRequest } from "next/server";

import { exportFullBackupBinary } from "@/lib/backup/service";
import { getServerSession } from "@/lib/session";
import type { ThemePreference } from "@/lib/theme";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseThemeParam(raw: string | null): ThemePreference | undefined {
  if (raw === "system" || raw === "light" || raw === "dark") {
    return raw;
  }
  return undefined;
}

export async function GET(request: NextRequest) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问，请先登录。" }, { status: 401 });
  }

  try {
    const theme = parseThemeParam(request.nextUrl.searchParams.get("theme"));
    const { buffer, filename } = exportFullBackupBinary({ theme });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(buffer.byteLength),
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "导出全量备份失败。" },
      { status: 500 },
    );
  }
}
