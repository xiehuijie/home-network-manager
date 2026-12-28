"use client";

import { Field, FieldLabel } from "@ui-sdk/react/field";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

import { GlassActionButton, GlassBadge, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";

type LoginFormProps = {
  nextPath: string;
};

type LoginStep = "password" | "mfa";

type LoginResponse = {
  ok?: boolean;
  error?: string;
  code?: string;
  redirectTo?: string;
  retryAfterSeconds?: number;
  mfaRequired?: boolean;
  challenge?: string;
  expiresIn?: number;
  mustChangePassword?: boolean;
};

const MIN_PENDING_MS = 850;
// 蓝色液态波纹色板：深蓝 -> 亮蓝 -> 天蓝 -> 浅蓝
const SWEEP_BLUE = ["#0b3fb8", "#0a6cff", "#5aa9ff", "#d6e9ff"] as const;

const WEAK_PASSWORD_HELP =
  "初始管理员密码命中常见弱口令清单，服务端已拒绝登录。请编辑部署环境中的 .env / .env.local，将 INITIAL_ADMIN_PASSWORD 更换为高强度密码并重启后重试（仅限受信内网临时调试时可设置 ALLOW_WEAK_INITIAL_PASSWORD=true）。";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** step 切换时用于中止 GlassActionButton 的成功波纹（此时不应触发整页跳转） */
class StepAdvance extends Error {}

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

function ShieldIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      className="size-4 opacity-70"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <path
        d="M10 3l5.5 2v4.2c0 3.4-2.2 5.9-5.5 7.8-3.3-1.9-5.5-4.4-5.5-7.8V5L10 3z"
        strokeLinejoin="round"
      />
      <path d="M7.8 10l1.6 1.7 3-3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const [step, setStep] = useState<LoginStep>("password");
  const [password, setPassword] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const actionWrapRef = useRef<HTMLDivElement | null>(null);
  const targetRouteRef = useRef<string>(nextPath || "/dashboard");

  async function postLogin(endpoint: string, payload: Record<string, unknown>) {
    setErrorMessage(null);
    const startedAt = performance.now();

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const data = (await response.json().catch(() => null)) as LoginResponse | null;

    // 确保加载状态持续足够时间，输错密码时不会瞬间闪退报错
    const elapsed = performance.now() - startedAt;
    if (elapsed < MIN_PENDING_MS) {
      await sleep(MIN_PENDING_MS - elapsed);
    }

    return { data, ok: response.ok };
  }

  /** 统一把后端错误码翻译为中文提示；返回 false 表示已被特殊处理（如挑战过期退回第一步） */
  function handleLoginError(data: LoginResponse | null, ok: boolean): string {
    if (data?.code === "rate_limited") {
      const seconds = data.retryAfterSeconds ?? 60;
      return `尝试次数过多，账户临时锁定，请在 ${seconds} 秒后重试。`;
    }
    if (data?.code === "weak_initial_password") {
      return WEAK_PASSWORD_HELP;
    }
    if (data?.code === "challenge_invalid") {
      // 挑战过期/已销毁：退回密码步骤重新走完整登录
      setStep("password");
      setChallenge(null);
      setMfaCode("");
      setRecoveryCode("");
      setRecoveryOpen(false);
      setResetKey((prev) => prev + 1);
      return data.error ?? "验证会话已过期，请重新登录。";
    }
    if (!ok || !data?.ok) {
      return data?.error ?? "验证失败，请重试。";
    }
    return "";
  }

  async function submitPassword(): Promise<string> {
    if (!password) {
      const msg = "请输入管理员密码。";
      setErrorMessage(msg);
      throw new Error(msg);
    }

    const { data, ok } = await postLogin("/api/auth/login", { password, next: nextPath });

    if (ok && data?.mfaRequired && data.challenge) {
      // 密码仅是第一因素：进入 2FA 步骤，中止本次成功波纹并重建按钮
      setChallenge(data.challenge);
      setStep("mfa");
      setResetKey((prev) => prev + 1);
      throw new StepAdvance();
    }

    const msg = handleLoginError(data, ok);
    if (msg) {
      setErrorMessage(msg);
      throw new Error(msg);
    }

    const target = data?.redirectTo ?? "/dashboard";
    targetRouteRef.current = target;
    router.prefetch(target);
    return target;
  }

  async function submitMfa(): Promise<string> {
    const trimmedCode = mfaCode.trim();
    const trimmedRecovery = recoveryCode.trim();
    if (!trimmedCode && !trimmedRecovery) {
      const msg = "请输入验证器中的 6 位动态码，或展开使用恢复码。";
      setErrorMessage(msg);
      throw new Error(msg);
    }
    if (!challenge) {
      const msg = "验证会话已丢失，请重新登录。";
      setStep("password");
      setResetKey((prev) => prev + 1);
      setErrorMessage(msg);
      throw new Error(msg);
    }

    const { data, ok } = await postLogin("/api/auth/mfa", {
      challenge,
      code: trimmedCode || undefined,
      recoveryCode: trimmedRecovery || undefined,
    });

    const msg = handleLoginError(data, ok);
    if (msg) {
      setErrorMessage(msg);
      throw new Error(msg);
    }

    const target = data?.redirectTo ?? "/dashboard";
    targetRouteRef.current = target;
    router.prefetch(target);
    return target;
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    actionWrapRef.current?.querySelector("button")?.click();
  }

  const isMfaStep = step === "mfa";

  return (
    <GlassCard className="w-full max-w-md p-8 sm:p-10">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <GlassBadge
              tint={0.78}
              className={isMfaStep ? "bg-indigo-500 text-white" : "bg-sky-500 text-white"}
            >
              {isMfaStep ? "STEP 2 / 2" : "LOCKED"}
            </GlassBadge>
            <span className="font-mono text-xs tracking-wider opacity-60">HOME NET · SSH</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {isMfaStep ? "两步验证" : "家庭网络控制中心"}
          </h1>
          <p className="text-sm leading-relaxed opacity-75">
            {isMfaStep
              ? "请输入身份验证器 App 中的 6 位动态码以完成解锁。"
              : "请输入管理员密码以解锁控制台。"}
          </p>
        </div>

        <form onSubmit={handleFormSubmit} className="flex flex-col gap-5">
          {isMfaStep ? (
            <>
              <Field name="totp" invalid={Boolean(errorMessage)} className="flex flex-col gap-2">
                <FieldLabel className="text-xs font-medium tracking-wide uppercase opacity-75">
                  动态验证码
                </FieldLabel>
                <GlassInput
                  type="text"
                  name="totp"
                  size="lg"
                  className="w-full font-mono tracking-[0.4em]"
                  placeholder="000000"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                  clearLabel="清空验证码"
                  start={<ShieldIcon />}
                  value={mfaCode}
                  onValueChange={(val) => {
                    setMfaCode(val.replace(/\D/g, "").slice(0, 6));
                    if (errorMessage) {
                      setErrorMessage(null);
                      setResetKey((prev) => prev + 1);
                    }
                  }}
                />
              </Field>

              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  className="self-start text-xs font-medium text-sky-600 underline-offset-4 hover:underline dark:text-sky-400"
                  onClick={() => {
                    setRecoveryOpen((prev) => !prev);
                    if (errorMessage) setErrorMessage(null);
                  }}
                >
                  {recoveryOpen ? "收起恢复码输入" : "手机不在身边？使用恢复码"}
                </button>
                {recoveryOpen ? (
                  <Field name="recovery" className="flex flex-col gap-2">
                    <FieldLabel className="text-xs font-medium tracking-wide uppercase opacity-75">
                      恢复码
                    </FieldLabel>
                    <GlassInput
                      type="text"
                      name="recovery"
                      className="w-full font-mono"
                      placeholder="xxxxx-xxxxx-xxxxx-xxxxx"
                      autoComplete="one-time-code"
                      clearLabel="清空恢复码"
                      value={recoveryCode}
                      onValueChange={(val) => {
                        setRecoveryCode(val);
                        if (errorMessage) {
                          setErrorMessage(null);
                          setResetKey((prev) => prev + 1);
                        }
                      }}
                    />
                  </Field>
                ) : null}
              </div>
            </>
          ) : (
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
                    setResetKey((prev) => prev + 1);
                  }
                }}
              />
            </Field>
          )}

          {errorMessage ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs font-medium leading-relaxed text-rose-700 dark:text-rose-200"
            >
              {errorMessage}
            </div>
          ) : null}

          <div ref={actionWrapRef} className="flex justify-end pt-1">
            <GlassActionButton
              key={isMfaStep ? "mfa" : "password"}
              size="lg"
              material="tinted"
              className="bg-[#0a6cff] text-white"
              pendingLabel={isMfaStep ? "验证中" : "验证中"}
              successLabel={isMfaStep ? "已解锁" : "已解锁"}
              errorLabel={isMfaStep ? "重新验证" : "重新验证"}
              resetKey={resetKey}
              onAction={isMfaStep ? submitMfa : submitPassword}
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
              {isMfaStep ? "完成验证" : "解锁进入"}
            </GlassActionButton>
          </div>

          {isMfaStep ? (
            <button
              type="button"
              className="self-start text-[11px] opacity-60 hover:opacity-90"
              onClick={() => {
                setStep("password");
                setChallenge(null);
                setMfaCode("");
                setRecoveryCode("");
                setRecoveryOpen(false);
                setErrorMessage(null);
                setResetKey((prev) => prev + 1);
              }}
            >
              ← 返回重新输入密码
            </button>
          ) : null}
        </form>
      </div>
    </GlassCard>
  );
}
