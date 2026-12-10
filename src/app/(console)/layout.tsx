import type { ReactNode } from "react";

import { requireServerSession } from "@/lib/session";

import { ConsoleShell } from "./console-shell";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  await requireServerSession();
  return <ConsoleShell>{children}</ConsoleShell>;
}
