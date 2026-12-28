import { redirect } from "next/navigation";

import { getApiSession } from "@/lib/session";

import { PasswordChangeForm } from "./password-change-form";

/**
 * 首登强制改密页（setup 作用域会话的唯一落地页）。
 * 状态判定完全在服务端完成，不新增公开状态接口：
 * - 无会话 → 回登录页；
 * - 完整会话（已改密）→ 直接进设置页，无需重复改密；
 * - setup 会话 → 渲染改密表单。
 */
export default async function PasswordChangePage() {
  const session = await getApiSession();
  if (!session) {
    redirect("/login");
  }
  if ((session.scope ?? "full") === "full") {
    redirect("/settings");
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 py-6">
      <PasswordChangeForm />
    </div>
  );
}
