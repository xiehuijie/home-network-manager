import { redirect } from "next/navigation";

import { isAdminPasswordConfigured, sanitizeRedirectPath } from "@/lib/auth";
import { getServerSession } from "@/lib/session";

import { LoginClient } from "./login-client";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const session = await getServerSession();
  if (session) {
    redirect("/dashboard");
  }

  const resolvedParams = await searchParams;
  const rawNext = Array.isArray(resolvedParams.next) ? resolvedParams.next[0] : resolvedParams.next;
  const nextPath = sanitizeRedirectPath(rawNext);
  const passwordConfigured = isAdminPasswordConfigured();

  return (
    <main className="relative flex min-h-dvh flex-1 items-center justify-center overflow-hidden bg-linear-to-br from-sky-100 via-slate-100 to-slate-200 px-4 py-12 dark:bg-slate-950 dark:bg-none">
      {/* 液态玻璃折射背景色块：为 WebGL2 玻璃边缘折射与磨砂提供层次丰富的色彩底纹 */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-24 -left-20 size-96 rounded-full bg-sky-400/35 blur-3xl dark:bg-sky-500/25" />
        <div className="absolute top-1/3 -right-24 size-[28rem] rounded-full bg-indigo-400/30 blur-3xl dark:bg-indigo-500/20" />
        <div className="absolute -bottom-28 left-1/4 size-96 rounded-full bg-cyan-300/35 blur-3xl dark:bg-teal-500/20" />
        <div
          className="absolute inset-0 opacity-[0.18] dark:opacity-[0.12]"
          style={{
            backgroundImage: "radial-gradient(circle at 1px 1px, currentColor 1px, transparent 0)",
            backgroundSize: "28px 28px",
          }}
        />
      </div>

      <div className="relative z-10 flex w-full justify-center">
        <LoginClient nextPath={nextPath} passwordConfigured={passwordConfigured} />
      </div>
    </main>
  );
}
