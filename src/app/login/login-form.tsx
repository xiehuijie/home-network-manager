"use client";

import { Field, FieldLabel } from "@ui-sdk/react/field";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { GlassActionButton, GlassBadge, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";

type LoginFormProps = {
  nextPath: string;
};

function LockIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      className="size-4 opacity-70"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <rect x="4.5" y="9" width="11" height="8" rx="2.2" />
      <path d="M6.8 9V6.5a3.2 3.2 0 0 1 6.4 0V9" strokeLinecap="round" />
    </svg>
  );
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);

  async function submitLogin(): Promise<string> {
    if (!password) {
      const msg = "请输入管理员密码。";
      setErrorMessage(msg);
      throw new Error(msg);
    }

    setErrorMessage(null);

    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        password,
        next: nextPath,
      }),
    });

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      redirectTo?: string;
      error?: string;
    } | null;

    if (!response.ok || !data?.ok) {
      const msg = data?.error ?? "登录验证失败，请检查管理员密码。";
      setErrorMessage(msg);
      throw new Error(msg);
    }

    const target = data.redirectTo ?? "/dashboard";
    router.replace(target);
    router.refresh();
    return target;
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitLogin().catch(() => {
      setResetKey((prev) => prev + 1);
    });
  }

  return (
    <GlassCard className="w-full max-w-md p-8 sm:p-10">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <GlassBadge tint={0.78} className="bg-sky-500 text-white">
              LOCKED
            </GlassBadge>
            <span className="font-mono text-xs tracking-wider opacity-60">HOME NET · SSH</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">家庭网络控制中心</h1>
          <p className="text-sm leading-relaxed opacity-75">
            受保护的私有网络配置与运行状态面板。请输入环境变量预设的管理员密码以解锁会话。
          </p>
        </div>

        <form onSubmit={handleFormSubmit} className="flex flex-col gap-5">
          <Field name="password" invalid={Boolean(errorMessage)} className="flex flex-col gap-2">
            <FieldLabel className="text-xs font-medium tracking-wide uppercase opacity-75">
              管理员密码
            </FieldLabel>
            <GlassInput
              type="password"
              name="password"
              size="lg"
              className="w-full"
              placeholder="输入管理员访问密码…"
              autoComplete="current-password"
              autoFocus
              required
              clearLabel="清空密码"
              start={<LockIcon />}
              value={password}
              onValueChange={(val) => {
                setPassword(val);
                if (errorMessage) {
                  setErrorMessage(null);
                }
              }}
            />
          </Field>

          {errorMessage ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="pt-1 flex justify-end">
            <GlassActionButton
              material="tinted"
              className="bg-sky-600 text-white"
              pendingLabel="验证中"
              successLabel="已解锁"
              errorLabel="重新验证"
              resetKey={resetKey}
              onAction={submitLogin}
            >
              解锁进入
            </GlassActionButton>
          </div>
        </form>
      </div>
    </GlassCard>
  );
}
