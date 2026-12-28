"use client";

import { Field, FieldLabel } from "@ui-sdk/react/field";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

import { GlassActionButton, GlassBadge, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";

import { BackupRestoreDialog } from "@/app/components/backup-restore-dialog";

type LoginFormProps = {
  nextPath: string;
  passwordConfigured: boolean;
};

const MIN_PENDING_MS = 850;
const MIN_PASSWORD_LENGTH = 8;
// 蓝色液态波纹色板：深蓝 -> 亮蓝 -> 天蓝 -> 浅蓝
const SWEEP_BLUE = ["#0b3fb8", "#0a6cff", "#5aa9ff", "#d6e9ff"] as const;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

export function LoginForm({ nextPath, passwordConfigured }: LoginFormProps) {
  const router = useRouter();
  const isSetupMode = !passwordConfigured;
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  // 两步验证第一因素通过后暂存的挑战令牌：非空时表单切换为动态码/恢复码输入
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
  const [mfaInput, setMfaInput] = useState("");
  const actionWrapRef = useRef<HTMLDivElement | null>(null);
  const targetRouteRef = useRef<string>(nextPath || "/dashboard");

  async function submitLogin(): Promise<string> {
    if (!password) {
      const msg = isSetupMode ? "请设置管理员密码。" : "请输入管理员密码。";
      setErrorMessage(msg);
      throw new Error(msg);
    }

    if (isSetupMode) {
      if (password.trim().length === 0) {
        const msg = "密码不能为空或仅包含空白字符。";
        setErrorMessage(msg);
        throw new Error(msg);
      }
      if (password.length < MIN_PASSWORD_LENGTH) {
        const msg = `密码长度至少需要 ${MIN_PASSWORD_LENGTH} 位。`;
        setErrorMessage(msg);
        throw new Error(msg);
      }
      if (password !== confirmPassword) {
        const msg = "两次输入的密码不一致，请重新确认。";
        setErrorMessage(msg);
        throw new Error(msg);
      }
    }

    setErrorMessage(null);
    const startedAt = performance.now();

    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        mode: isSetupMode ? "setup" : "login",
        password,
        ...(isSetupMode ? { confirmPassword } : {}),
        next: nextPath,
      }),
    });

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      redirectTo?: string;
      error?: string;
      mfaRequired?: boolean;
      challenge?: string;
    } | null;

    // 确保加载状态持续足够时间，输错密码时不会瞬间闪退报错
    const elapsed = performance.now() - startedAt;
    if (elapsed < MIN_PENDING_MS) {
      await sleep(MIN_PENDING_MS - elapsed);
    }

    if (!response.ok || !data?.ok) {
      const msg =
        data?.error ??
        (isSetupMode ? "配置管理员密码失败，请重试。" : "登录验证失败，请检查管理员密码。");
      setErrorMessage(msg);
      throw new Error(msg);
    }

    // 口令只是第一因素：拿到挑战令牌后切换到第二因素面板，此分支绝不导航
    if (data.mfaRequired && data.challenge) {
      setMfaChallenge(data.challenge);
      setMfaInput("");
      setPassword("");
      return "/login";
    }

    const target = data.redirectTo ?? "/dashboard";
    targetRouteRef.current = target;
    router.prefetch(target);
    return target;
  }

  /** 第二因素：6 位动态码按 `code` 提交，带连字符的按恢复码提交（用后即废） */
  async function submitMfa(): Promise<string> {
    const value = mfaInput.trim();
    if (!value) {
      const msg = "请输入验证器动态码或恢复码。";
      setErrorMessage(msg);
      throw new Error(msg);
    }

    setErrorMessage(null);
    const isRecoveryCode = value.includes("-");
    const response = await fetch("/api/auth/mfa", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        challenge: mfaChallenge,
        ...(isRecoveryCode ? { recoveryCode: value } : { code: value }),
      }),
    });

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      redirectTo?: string;
      error?: string;
      code?: string;
    } | null;

    if (!response.ok || !data?.ok) {
      // 挑战过期只能回到第一因素重做，留在原地重试没有意义
      if (data?.code === "challenge_invalid") {
        setMfaChallenge(null);
      }
      const msg = data?.error ?? "两步验证失败，请重试。";
      setErrorMessage(msg);
      throw new Error(msg);
    }

    const target = data.redirectTo ?? "/dashboard";
    targetRouteRef.current = target;
    router.prefetch(target);
    return target;
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    actionWrapRef.current?.querySelector("button")?.click();
  }

  function clearErrorIfNeeded() {
    if (errorMessage) {
      setErrorMessage(null);
      setResetKey((prev) => prev + 1);
    }
  }

  // 第二因素面板：口令校验通过后整卡替换，避免同屏出现两套提交目标
  if (mfaChallenge) {
    return (
      <GlassCard className="w-full max-w-md p-8 sm:p-10">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <GlassBadge tint={0.78} className="bg-violet-500 text-white">
                TWO FACTOR
              </GlassBadge>
              <span className="font-mono text-xs tracking-wider opacity-60">HOME NET · SSH</span>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">两步验证</h1>
            <p className="text-sm leading-relaxed opacity-75">
              管理员密码已验证。请输入验证器 App 的 6 位动态码；手机不在身边时，直接粘贴启用 2FA
              时保存的恢复码（形如 xxxxx-xxxxx-xxxxx-xxxxx，用后即废）。
            </p>
          </div>

          <form onSubmit={handleFormSubmit} className="flex flex-col gap-5">
            <Field name="mfaCode" invalid={Boolean(errorMessage)} className="flex flex-col gap-2">
              <FieldLabel className="text-xs font-medium tracking-wide uppercase opacity-75">
                动态码 / 恢复码
              </FieldLabel>
              <GlassInput
                name="mfaCode"
                size="lg"
                className="w-full"
                placeholder="123456 或 xxxxx-xxxxx-xxxxx-xxxxx"
                autoComplete="one-time-code"
                autoFocus
                required
                value={mfaInput}
                onValueChange={(val) => {
                  setMfaInput(val);
                  clearErrorIfNeeded();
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

            <div ref={actionWrapRef} className="flex items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setMfaChallenge(null);
                  setMfaInput("");
                  setErrorMessage(null);
                  setResetKey((prev) => prev + 1);
                }}
                className="text-xs font-medium text-sky-700 underline-offset-4 transition hover:underline dark:text-sky-300"
              >
                返回重新输入密码
              </button>
              <GlassActionButton
                size="lg"
                material="tinted"
                className="bg-[#0a6cff] text-white"
                pendingLabel="验证中"
                successLabel="已解锁"
                errorLabel="重新验证"
                resetKey={resetKey}
                onAction={submitMfa}
                sweep={{
                  from: "center",
                  colors: SWEEP_BLUE,
                  change: async () => {
                    router.replace(targetRouteRef.current);
                    router.refresh();
                    await sleep(120);
                  },
                }}
              >
                验证并进入
              </GlassActionButton>
            </div>
          </form>
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard className="w-full max-w-md p-8 sm:p-10">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <GlassBadge
              tint={0.78}
              className={isSetupMode ? "bg-amber-500 text-white" : "bg-sky-500 text-white"}
            >
              {isSetupMode ? "INITIAL SETUP" : "LOCKED"}
            </GlassBadge>
            <span className="font-mono text-xs tracking-wider opacity-60">HOME NET · SSH</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">家庭网络控制中心</h1>
          <p className="text-sm leading-relaxed opacity-75">
            {mfaChallenge
              ? "管理员密码已验证，请输入验证器动态码或一次性恢复码完成登录。"
              : isSetupMode
                ? "尚未配置管理员密码，请先设置一个密码以完成初始化并登录控制台。"
                : "请输入管理员密码以解锁控制台。"}
          </p>
        </div>

        <form onSubmit={handleFormSubmit} className="flex flex-col gap-5">
          <Field name="password" invalid={Boolean(errorMessage)} className="flex flex-col gap-2">
            <FieldLabel className="text-xs font-medium tracking-wide uppercase opacity-75">
              {isSetupMode ? `设置管理员密码（至少 ${MIN_PASSWORD_LENGTH} 位）` : "管理员密码"}
            </FieldLabel>
            <GlassInput
              type="password"
              name="password"
              size="lg"
              className="w-full"
              placeholder={isSetupMode ? "输入新的管理员访问密码…" : "输入管理员访问密码…"}
              autoComplete={isSetupMode ? "new-password" : "current-password"}
              autoFocus
              required
              clearLabel="清空密码"
              start={<LockIcon />}
              value={password}
              onValueChange={(val) => {
                setPassword(val);
                clearErrorIfNeeded();
              }}
            />
          </Field>

          {isSetupMode ? (
            <Field
              name="confirmPassword"
              invalid={Boolean(errorMessage)}
              className="flex flex-col gap-2"
            >
              <FieldLabel className="text-xs font-medium tracking-wide uppercase opacity-75">
                确认管理员密码
              </FieldLabel>
              <GlassInput
                type="password"
                name="confirmPassword"
                size="lg"
                className="w-full"
                placeholder="再次输入管理员密码…"
                autoComplete="new-password"
                required
                clearLabel="清空确认密码"
                start={<LockIcon />}
                value={confirmPassword}
                onValueChange={(val) => {
                  setConfirmPassword(val);
                  clearErrorIfNeeded();
                }}
              />
            </Field>
          ) : null}

          {errorMessage ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200"
            >
              {errorMessage}
            </div>
          ) : null}

          <div ref={actionWrapRef} className="flex justify-end pt-1">
            <GlassActionButton
              size="lg"
              material="tinted"
              className="bg-[#0a6cff] text-white"
              pendingLabel={isSetupMode ? "配置中" : "验证中"}
              successLabel={isSetupMode ? "已配置" : "已解锁"}
              errorLabel={isSetupMode ? "重新提交" : "重新验证"}
              resetKey={resetKey}
              onAction={submitLogin}
              sweep={{
                from: "center",
                colors: SWEEP_BLUE,
                change: async () => {
                  router.replace(targetRouteRef.current);
                  router.refresh();
                  // 给 Next.js 路由渲染与 View Transition 留出短暂衔接窗口
                  await sleep(120);
                },
              }}
            >
              {isSetupMode ? "配置密码并登录" : "解锁进入"}
            </GlassActionButton>
          </div>
        </form>

        {isSetupMode ? (
          <div className="border-t border-black/8 pt-4 text-center dark:border-white/10">
            <button
              type="button"
              onClick={() => setRestoreDialogOpen(true)}
              className="text-xs font-medium text-sky-700 underline-offset-4 transition hover:underline dark:text-sky-300"
            >
              已有备份数据包（*.bin）？从备份直接恢复并初始化
            </button>
          </div>
        ) : null}
      </div>

      {isSetupMode ? (
        <BackupRestoreDialog
          open={restoreDialogOpen}
          onOpenChange={setRestoreDialogOpen}
          mode="initial-setup"
        />
      ) : null}
    </GlassCard>
  );
}
