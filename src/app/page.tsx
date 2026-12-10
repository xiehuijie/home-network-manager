import { Suspense } from "react";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session";

async function RootRedirect(): Promise<null> {
  const session = await getServerSession();
  if (session) {
    redirect("/dashboard");
  }
  redirect("/login");
}

export default function HomePage() {
  return (
    <Suspense fallback={null}>
      <RootRedirect />
    </Suspense>
  );
}
