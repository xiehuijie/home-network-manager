import { NextResponse } from "next/server";

import { getAppAboutInfo } from "@/lib/build-info";

export const runtime = "nodejs";

export async function GET() {
  const info = getAppAboutInfo();
  return NextResponse.json({ ok: true, info });
}
