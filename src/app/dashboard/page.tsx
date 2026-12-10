import { requireServerSession } from "@/lib/session";

import { DashboardClient } from "./dashboard-client";

export default async function DashboardPage() {
  await requireServerSession();

  return (
    <main className="relative flex min-h-dvh flex-1 flex-col overflow-hidden bg-slate-100 px-6 py-8 dark:bg-slate-950">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-28 left-12 size-96 rounded-full bg-sky-400/25 blur-3xl dark:bg-sky-500/20" />
        <div className="absolute right-0 bottom-0 size-[30rem] rounded-full bg-indigo-400/20 blur-3xl dark:bg-indigo-500/15" />
      </div>

      <DashboardClient />
    </main>
  );
}
