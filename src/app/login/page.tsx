import { Suspense } from "react";
import { redirect } from "next/navigation";

import { sanitizeRedirectPath } from "@/lib/auth";
import { getServerSession } from "@/lib/session";

import { LoginForm } from "./login-form";

async function LoginGate({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const session = await getServerSession();
  if (session) {
    redirect("/dashboard");
  }

  const resolvedParams = await searchParams;
  const rawNext = Array.isArray(resolvedParams.next) ? resolvedParams.next[0] : resolvedParams.next;
  const nextPath = sanitizeRedirectPath(rawNext);

  return <LoginForm nextPath={nextPath} />;
}

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="relative flex min-h-dvh flex-1 items-center justify-center overflow-hidden bg-slate-100 px-4 py-12 dark:bg-slate-950">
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
        <Suspense
          fallback={
            <div className="h-80 w-full max-w-md animate-pulse rounded-[28px] bg-white/50 backdrop-blur-md dark:bg-white/10" />
          }
        >
          <LoginGate searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
