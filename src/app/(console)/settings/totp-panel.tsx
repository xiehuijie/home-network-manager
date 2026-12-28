"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useState } from "react";

import { confirmAction } from "../components/console-feedback";

type MfaStatus = {
  enabled: boolean;
  bypassedByFile: boolean;
  recoveryRemaining: number;
  recoveryTotal: number;
  enabledAt: string | null;
};

type TotpSetup = {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
};

type ApiError = { ok?: false; error?: string };

async function readJson<T>(response: Response): Promise<T | ApiError> {
  const data = (await response.json().catch(() => null)) as T | ApiError | null;
  if (!response.ok || !data || (data as ApiError).ok === false) {
    return {
      error:
        (data as ApiError | null)?.error ??
        (response.status === 429 ? "操作过于频繁，请稍后重试。" : "两步验证操作失败。"),
    };
  }
  return data;
}

function isErrorPayload(payload: object): payload is ApiError {
  return "error" in payload && typeof (payload as ApiError).error === "string";
}

/**
 * 两步验证（TOTP）管理面板。
 * 二维码与密钥只在「setup → enable」这一段内存里存在，服务端不留存未确认的候选密钥。
 */
export function TotpPanel() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [confirmCode, setConfirmCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    const response = await fetch("/api/settings/totp");
    const payload = await readJson<{ ok: true; status: MfaStatus }>(response);
    if (isErrorPayload(payload)) {
      setErrorMessage(payload.error ?? null);
      return;
    }
    setStatus(payload.status);
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function startSetup() {
    setErrorMessage(null);
    setBusy(true);
    const response = await fetch("/api/settings/totp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "setup" }),
    });
    const payload = await readJson<TotpSetup>(response);
    setBusy(false);
    if (isErrorPayload(payload)) {
      setErrorMessage(payload.error ?? null);
      return;
    }
    setSetup(payload);
    setConfirmCode("");
  }

  async function enableTotp() {
    if (!setup) {
      return;
    }
    setErrorMessage(null);
    setBusy(true);
    const response = await fetch("/api/settings/totp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "enable", secret: setup.secret, code: confirmCode.trim() }),
    });
    const payload = await readJson<{ ok: true; recoveryCodes: string[] }>(response);
    setBusy(false);
    if (isErrorPayload(payload)) {
      setErrorMessage(payload.error ?? null);
      return;
    }
    setSetup(null);
    setConfirmCode("");
    setRecoveryCodes(payload.recoveryCodes);
    await loadStatus();
  }

  async function disableTotp() {
    if (!disablePassword) {
      setErrorMessage("请输入当前管理员密码。");
      return;
    }
    if (!disableCode.trim()) {
      setErrorMessage("请输入验证器动态码或一次性恢复码。");
      return;
    }
    const confirmed = await confirmAction(
      "启用与关闭都会使其他设备的登录会话失效，需要重新登录。",
      { title: "关闭两步验证", confirmLabel: "确认关闭", destructive: true },
    );
    if (!confirmed) {
      return;
    }

    setErrorMessage(null);
    setBusy(true);
    const isRecoveryCode = disableCode.includes("-");
    const response = await fetch("/api/settings/totp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "disable",
        password: disablePassword,
        ...(isRecoveryCode ? { recoveryCode: disableCode.trim() } : { code: disableCode.trim() }),
      }),
    });
    const payload = await readJson<{ ok: true; status: MfaStatus }>(response);
    setBusy(false);
    if (isErrorPayload(payload)) {
      setErrorMessage(payload.error ?? null);
      return;
    }
    setStatus(payload.status);
    setDisablePassword("");
    setDisableCode("");
  }

  return (
    <div className="flex flex-col gap-4 border-t border-black/6 pt-4 dark:border-white/8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold tracking-tight">两步验证（TOTP）</h3>
          <p className="mt-0.5 text-xs opacity-65">
            登录时在校验管理员密码之后追加一次验证器动态码，被盗口令不再等于被盗控制台。
          </p>
        </div>
        {status?.enabled ? (
          <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
            已启用
          </GlassBadge>
        ) : (
          <GlassBadge tint={0.78} className="bg-amber-500 text-white">
            未启用
          </GlassBadge>
        )}
      </div>

      {status?.bypassedByFile ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/35 bg-rose-500/12 px-4 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200"
        >
          检测到数据目录中的 <code className="font-mono">MFA_DISABLED</code>{" "}
          逃生文件，两步验证当前被整体跳过。完成账号找回后请立即删除该文件。
        </div>
      ) : null}

      {status?.enabled && status.recoveryTotal > 0 ? (
        <div className="rounded-2xl bg-black/[0.03] px-4 py-2.5 text-xs opacity-75 dark:bg-white/[0.04]">
          恢复码剩余 <span className="font-mono">{status.recoveryRemaining}</span> /{" "}
          <span className="font-mono">{status.recoveryTotal}</span>
          {status.enabledAt
            ? ` · 启用时间 ${new Date(status.enabledAt).toLocaleString("zh-CN", { hour12: false })}`
            : ""}
          {status.recoveryRemaining === 0 ? " · 已全部消耗，建议重新启用以生成新一批恢复码" : ""}
        </div>
      ) : null}

      {recoveryCodes ? (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-sky-500/30 bg-sky-500/10 px-4 py-3">
          <p className="text-xs font-medium">
            请立即妥善保存以下一次性恢复码，本页面关闭后无法再次查看：
          </p>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-xs">
            {recoveryCodes.map((code) => (
              <span key={code}>{code}</span>
            ))}
          </div>
          <div className="flex justify-end">
            <GlassButton
              size="sm"
              onClick={() => {
                void navigator.clipboard?.writeText(recoveryCodes.join("\n"));
                setRecoveryCodes(null);
              }}
            >
              复制并知道了
            </GlassButton>
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200"
        >
          {errorMessage}
        </div>
      ) : null}

      {!status?.enabled && !setup ? (
        <div className="flex justify-end">
          <GlassButton
            size="sm"
            material="tinted"
            onClick={() => void startSetup()}
            disabled={busy}
          >
            {busy ? "生成中…" : "启用两步验证"}
          </GlassButton>
        </div>
      ) : null}

      {!status?.enabled && setup ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={setup.qrDataUrl}
              alt="两步验证二维码"
              className="size-36 rounded-2xl border border-black/8 bg-white p-2 dark:border-white/12"
            />
            <div className="flex min-w-0 flex-col gap-1 text-xs">
              <span className="opacity-70">无法扫码时手动输入密钥：</span>
              <code className="break-all font-mono">{setup.secret}</code>
              <span className="break-all font-mono opacity-55">{setup.otpauthUri}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-52 flex-1 flex-col gap-1.5">
              <span className="text-xs font-medium opacity-75">验证器 6 位动态码 *</span>
              <GlassInput
                inputMode="numeric"
                autoComplete="one-time-code"
                className="w-full! min-w-0"
                placeholder="123456"
                value={confirmCode}
                onValueChange={setConfirmCode}
              />
            </label>
            <GlassButton
              size="sm"
              material="tinted"
              onClick={() => void enableTotp()}
              disabled={busy || confirmCode.trim().length < 6}
            >
              {busy ? "验证中…" : "确认启用"}
            </GlassButton>
            <GlassButton
              size="sm"
              tint={0.55}
              onClick={() => {
                setSetup(null);
                setConfirmCode("");
              }}
              disabled={busy}
            >
              取消
            </GlassButton>
          </div>
        </div>
      ) : null}

      {status?.enabled ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs opacity-65">
            关闭需要当前密码，并附一个有效动态码或尚未消耗的恢复码；仅凭密码无法降级回单因素。
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-52 flex-1 flex-col gap-1.5">
              <span className="text-xs font-medium opacity-75">当前密码 *</span>
              <GlassInput
                type="password"
                autoComplete="current-password"
                className="w-full! min-w-0"
                placeholder="输入当前管理员密码"
                value={disablePassword}
                onValueChange={setDisablePassword}
              />
            </label>
            <label className="flex min-w-52 flex-1 flex-col gap-1.5">
              <span className="text-xs font-medium opacity-75">动态码 / 恢复码 *</span>
              <GlassInput
                autoComplete="one-time-code"
                className="w-full! min-w-0"
                placeholder="123456 或 xxxxx-xxxxx-xxxxx-xxxxx"
                value={disableCode}
                onValueChange={setDisableCode}
              />
            </label>
            <GlassButton size="sm" onClick={() => void disableTotp()} disabled={busy}>
              {busy ? "处理中…" : "关闭两步验证"}
            </GlassButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
