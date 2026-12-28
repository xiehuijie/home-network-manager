import { NextResponse } from "next/server";

import { resolveBucketKeys } from "@/lib/net/client-ip";
import { appendAuthAudit } from "@/lib/security/audit";
import { getApiSession, clearServerSessionCookie } from "@/lib/session";

export async function POST(request: Request) {
  const session = await getApiSession();
  if (session) {
    const keys = resolveBucketKeys(request.headers);
    appendAuthAudit("logout", { ipKey: keys.ipKey, detail: `scope=${session.scope ?? "full"}` });
  }
  await clearServerSessionCookie();
  return NextResponse.json({ ok: true, redirectTo: "/login" });
}
