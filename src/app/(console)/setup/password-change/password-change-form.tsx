"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { GlassBadge, GlassButton, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";

type SecurityPostResponse = {
  ok?: boolean;
  error?: string;
  code?: string;
  retryAfterSeconds?: number;
  redirectTo?: string;
  status?: { source?: string };
};

/**
 * 强制改密表单：setup 作用域会话下唯一可用的凭据操作。
 * 成功后服务端已轮换 sessionVersion 并重签本浏览器 Cookie，
 * 因此直接跳转仪表盘即可无缝接管完整会话。
 */
export function PasswordChangeForm() {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!currentPassword) {
      setErrorMessage("请输入当前管理员密码（初始密码）。");
      return;
    }
    if (newPassword.length < 8) {
      setErrorMessage("新密码长度至少需要 8 位。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage("两次输入的新密码不一致。");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/settings/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      const data = (await res.json().catch(() => null)) as SecurityPostResponse | null;
      if (!res.ok || !data?.ok) {
        if (data?.code === "rate_limited") {
          setErrorMessage(`修改尝试过于频繁，请在 ${data.retryAfterSeconds ?? 60} 秒后重试。`);
        } else {
          setErrorMessage(data?.error ?? "修改密码失败，请稍后重试。");
        }
        return;
      }
      setSuccessMessage("管理员密码已更新，正在进入控制台…");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      const target = data.redirectTo ?? "/dashboard";
      router.replace(target);
      router.refresh();
    } catch {
      setErrorMessage("网络请求失败，请检查服务端连接。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <GlassCard className="flex flex-col gap-5 p-6 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-2">
          <GlassBadge tint={0.78} className="w-fit bg-amber-500 text-white">
            需要完成初始设置
          </GlassBadge>
          <h1 className="text-xl font-semibold tracking-tight">修改管理员密码</h1>
          <p className="text-xs leading-relaxed opacity-70">
            当前仍在使用环境变量中的初始密码。初始口令通常来自部署模板，不具备抗公网爆破能力；
            修改后新密码将以 scrypt 哈希持久化到服务端数据目录，环境变量初始密码即刻失效，
            在完成修改之前控制台功能保持受限。
          </p>
        </div>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">当前密码（初始密码）*</span>
          <GlassInput
            type="password"
            autoComplete="current-password"
            className="w-full! min-w-0"
            placeholder="输入环境变量中配置的初始管理员密码"
            value={currentPassword}
            onValueChange={setCurrentPassword}
            clearable={false}
            autoFocus
            required
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">
            新密码（至少 8 位，避免常见弱口令）*
          </span>
          <GlassInput
            type="password"
            autoComplete="new-password"
            className="w-full! min-w-0"
            placeholder="输入新的管理员密码"
            value={newPassword}
            onValueChange={setNewPassword}
            clearable={false}
            required
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">确认新密码 *</span>
          <GlassInput
            type="password"
            autoComplete="new-password"
            className="w-full! min-w-0"
            placeholder="再次输入新密码"
            value={confirmPassword}
            onValueChange={setConfirmPassword}
            clearable={false}
            required
          />
        </label>

        {errorMessage ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
          >
            {errorMessage}
          </div>
        ) : null}

        {successMessage ? (
          <div
            role="status"
            className="rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-3.5 py-2 text-xs text-emerald-800 dark:text-emerald-200"
          >
            {successMessage}
          </div>
        ) : null}

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            className="text-[11px] opacity-60 hover:opacity-90"
            onClick={() => {
              void fetch("/api/auth/logout", { method: "POST" }).finally(() => {
                router.replace("/login");
                router.refresh();
              });
            }}
          >
            退出登录
          </button>
          <GlassButton
            type="submit"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={submitting}
          >
            {submitting ? "更新中…" : "修改并进入控制台"}
          </GlassButton>
        </div>
      </form>
    </GlassCard>
  );
}
