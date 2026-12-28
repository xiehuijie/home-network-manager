"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox } from "@home-network/liquid-glass/controls/Checkbox";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from "@home-network/liquid-glass/glass-dropdown-menu";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { BorderBeam } from "@home-network/magic-ui/border-beam";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

import {
  AI_PROVIDER_PRESETS,
  type AiAssistantProfile,
  type AiProviderKind,
  type AiSettingsConfig,
} from "@/lib/ai/types";
import { applyThemePreference, getStoredThemePreference, type ThemePreference } from "@/lib/theme";

type SettingsSection = "appearance" | "security" | "ai";

type PasswordStatusInfo = {
  source: "custom" | "initial" | "unconfigured";
  updatedAt: string | null;
  mustChangePassword?: boolean;
  weakPasswordRejected?: boolean;
};

type MfaStatusInfo = {
  enabled: boolean;
  bypassedByFile: boolean;
  recoveryRemaining: number;
  recoveryTotal: number;
  enabledAt: string | null;
};

type TotpSetupInfo = {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
};

function MoreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="size-4">
      <circle cx="4.5" cy="10" r="1.4" />
      <circle cx="10" cy="10" r="1.4" />
      <circle cx="15.5" cy="10" r="1.4" />
    </svg>
  );
}

export function SettingsView() {
  const router = useRouter();
  const [section, setSection] = useState<SettingsSection>("appearance");
  const [themePref, setThemePref] = useState<ThemePreference>(() => getStoredThemePreference());

  const [settings, setSettings] = useState<AiSettingsConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [globalPrompt, setGlobalPrompt] = useState("");
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [globalSavedHint, setGlobalSavedHint] = useState(false);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<AiAssistantProfile | null>(null);

  // AI 弹窗表单状态
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<AiProviderKind>("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [temperature, setTemperature] = useState("0.3");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [setAsDefault, setSetAsDefault] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    reply?: string;
    error?: string;
  } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [cardTestMap, setCardTestMap] = useState<
    Record<string, { loading: boolean; ok?: boolean; latencyMs?: number; message?: string }>
  >({});

  // 账号与安全（管理员密码）状态
  const [passwordStatus, setPasswordStatus] = useState<PasswordStatusInfo | null>(null);
  const [loadingPasswordStatus, setLoadingPasswordStatus] = useState(true);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  // 两步验证（TOTP）状态
  const [mfaStatus, setMfaStatus] = useState<MfaStatusInfo | null>(null);
  const [loadingMfaStatus, setLoadingMfaStatus] = useState(true);
  const [mfaStage, setMfaStage] = useState<"idle" | "setup" | "recovery">("idle");
  const [totpSetup, setTotpSetup] = useState<TotpSetupInfo | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaNotice, setMfaNotice] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [disableRecoveryCode, setDisableRecoveryCode] = useState("");

  const fetchPasswordStatus = useCallback(async () => {
    setLoadingPasswordStatus(true);
    try {
      const res = await fetch("/api/settings/security");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: PasswordStatusInfo;
      } | null;
      if (data?.ok && data.status) {
        setPasswordStatus(data.status);
      }
    } finally {
      setLoadingPasswordStatus(false);
    }
  }, []);

  const fetchMfaStatus = useCallback(async () => {
    setLoadingMfaStatus(true);
    try {
      const res = await fetch("/api/settings/totp");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: MfaStatusInfo;
      } | null;
      if (data?.ok && data.status) {
        setMfaStatus(data.status);
      }
    } finally {
      setLoadingMfaStatus(false);
    }
  }, []);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/settings/ai");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        settings?: AiSettingsConfig;
      } | null;
      if (data?.ok && data.settings) {
        setSettings(data.settings);
        setGlobalPrompt(data.settings.globalSystemPrompt);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
    void fetchPasswordStatus();
    void fetchMfaStatus();
  }, [fetchSettings, fetchPasswordStatus, fetchMfaStatus]);

  const currentPreset =
    AI_PROVIDER_PRESETS.find((p) => p.kind === provider) ?? AI_PROVIDER_PRESETS[0];

  const providerOptions = useMemo(
    () =>
      AI_PROVIDER_PRESETS.map((preset) => ({
        value: preset.kind,
        label: preset.label,
      })),
    [],
  );

  async function handleUpdatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (updatingPassword) return;
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword) {
      setPasswordError("请输入当前管理员密码。");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("新密码长度至少需要 8 位。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("两次输入的新密码不一致。");
      return;
    }

    setUpdatingPassword(true);
    try {
      const res = await fetch("/api/settings/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: PasswordStatusInfo;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.status) {
        setPasswordError(data?.error ?? "修改密码失败，请稍后重试。");
        return;
      }
      setPasswordStatus(data.status);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSuccess("管理员密码已更新，当前会话已自动续期，其他设备的旧会话已失效。");
    } catch {
      setPasswordError("网络请求失败，请检查服务端连接。");
    } finally {
      setUpdatingPassword(false);
    }
  }

  function handleThemeChange(nextTheme: ThemePreference) {
    setThemePref(nextTheme);
    applyThemePreference(nextTheme);
  }

  function resetMfaWizard() {
    setMfaStage("idle");
    setTotpSetup(null);
    setTotpConfirmCode("");
    setRecoveryCodes([]);
    setMfaError(null);
  }

  async function postTotp(payload: Record<string, unknown>) {
    const res = await fetch("/api/settings/totp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      code?: string;
      retryAfterSeconds?: number;
      secret?: string;
      otpauthUri?: string;
      qrDataUrl?: string;
      recoveryCodes?: string[];
      status?: MfaStatusInfo;
    } | null;
    if (!res.ok || !data?.ok) {
      if (data?.code === "rate_limited") {
        throw new Error(`操作过于频繁，请在 ${data.retryAfterSeconds ?? 60} 秒后重试。`);
      }
      throw new Error(data?.error ?? "两步验证操作失败，请稍后重试。");
    }
    return data;
  }

  async function handleMfaCopy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(label);
      setTimeout(() => setCopiedText(null), 2000);
    } catch {
      setMfaError("无法访问剪贴板，请手动复制。");
    }
  }

  async function handleStartMfaSetup() {
    if (mfaBusy) return;
    setMfaBusy(true);
    setMfaError(null);
    setMfaNotice(null);
    try {
      const data = await postTotp({ action: "setup" });
      setTotpSetup({
        secret: data.secret ?? "",
        otpauthUri: data.otpauthUri ?? "",
        qrDataUrl: data.qrDataUrl ?? "",
      });
      setMfaStage("setup");
    } catch (error) {
      setMfaError(error instanceof Error ? error.message : "生成验证器密钥失败。");
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleConfirmMfaEnable() {
    if (mfaBusy || !totpSetup) return;
    if (!/^\d{6}$/.test(totpConfirmCode.trim())) {
      setMfaError("请输入验证器 App 中的 6 位动态码。");
      return;
    }
    setMfaBusy(true);
    setMfaError(null);
    try {
      const data = await postTotp({
        action: "enable",
        secret: totpSetup.secret,
        code: totpConfirmCode.trim(),
      });
      setRecoveryCodes(data.recoveryCodes ?? []);
      setMfaStage("recovery");
      setTotpConfirmCode("");
      void fetchMfaStatus();
    } catch (error) {
      setMfaError(error instanceof Error ? error.message : "启用两步验证失败。");
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleFinishMfaWizard() {
    resetMfaWizard();
    setMfaNotice("两步验证已启用，其他设备的会话需要重新登录。");
    // 启用 2FA 会轮换会话版本，刷新服务端布局数据以对齐本设备新 Cookie
    router.refresh();
  }

  async function handleDisableMfa() {
    if (mfaBusy) return;
    if (!disablePassword) {
      setMfaError("请输入当前管理员密码。");
      return;
    }
    if (!disableCode.trim() && !disableRecoveryCode.trim()) {
      setMfaError("请提供验证器动态码或恢复码，仅凭密码不能关闭两步验证。");
      return;
    }
    setMfaBusy(true);
    setMfaError(null);
    setMfaNotice(null);
    try {
      await postTotp({
        action: "disable",
        password: disablePassword,
        code: disableCode.trim() || undefined,
        recoveryCode: disableRecoveryCode.trim() || undefined,
      });
      setDisablePassword("");
      setDisableCode("");
      setDisableRecoveryCode("");
      setMfaNotice("两步验证已关闭，其他设备的旧会话已失效。");
      void fetchMfaStatus();
    } catch (error) {
      setMfaError(error instanceof Error ? error.message : "关闭两步验证失败。");
    } finally {
      setMfaBusy(false);
    }
  }

  function openCreateDialog() {
    const first = AI_PROVIDER_PRESETS[0];
    setEditingProfile(null);
    setName("");
    setProvider(first.kind);
    setBaseUrl(first.defaultBaseUrl ?? "");
    setApiKey("");
    setModel(first.suggestedModels[0] ?? "");
    setTemperature("0.3");
    setSystemPrompt("");
    setSetAsDefault((settings?.profiles.length ?? 0) === 0);
    setTestResult(null);
    setFormError(null);
    setDialogOpen(true);
  }

  function openEditDialog(profile: AiAssistantProfile) {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.kind === profile.provider);
    setEditingProfile(profile);
    setName(profile.name);
    setProvider(profile.provider);
    setBaseUrl(profile.baseUrl ?? preset?.defaultBaseUrl ?? "");
    setApiKey(profile.apiKey ?? "");
    setModel(profile.model);
    setTemperature(String(profile.temperature ?? 0.3));
    setSystemPrompt(profile.systemPrompt ?? "");
    setSetAsDefault(settings?.defaultProfileId === profile.id);
    setTestResult(null);
    setFormError(null);
    setDialogOpen(true);
  }

  function handleProviderChange(nextKind: AiProviderKind) {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.kind === nextKind);
    setProvider(nextKind);
    setBaseUrl(preset?.defaultBaseUrl ?? "");
    if (!editingProfile && preset?.suggestedModels[0]) {
      setModel(preset.suggestedModels[0]);
    }
    setTestResult(null);
  }

  async function handleSaveGlobal(patch?: Partial<AiSettingsConfig>) {
    setSavingGlobal(true);
    setGlobalSavedHint(false);
    try {
      const res = await fetch("/api/settings/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: patch?.enabled ?? settings?.enabled ?? true,
          defaultProfileId:
            patch?.defaultProfileId !== undefined
              ? patch.defaultProfileId
              : settings?.defaultProfileId,
          globalSystemPrompt:
            patch?.globalSystemPrompt !== undefined ? patch.globalSystemPrompt : globalPrompt,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        settings?: AiSettingsConfig;
      } | null;
      if (data?.ok && data.settings) {
        setSettings(data.settings);
        setGlobalPrompt(data.settings.globalSystemPrompt);
        setGlobalSavedHint(true);
        setTimeout(() => setGlobalSavedHint(false), 2000);
      }
    } finally {
      setSavingGlobal(false);
    }
  }

  async function handleInlineTest() {
    if (testing) return;
    if (!model.trim()) {
      setFormError("请先填写或选择模型名称。");
      return;
    }
    setTesting(true);
    setFormError(null);
    setTestResult(null);
    try {
      const res = await fetch("/api/settings/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          provider,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          temperature: Number(temperature) || 0,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: { ok: boolean; latencyMs: number; reply?: string; error?: string };
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.result) {
        setFormError(data?.error ?? "测试请求失败。");
        return;
      }
      setTestResult(data.result);
    } finally {
      setTesting(false);
    }
  }

  async function handleTestSavedCard(profileId: string) {
    setCardTestMap((prev) => ({ ...prev, [profileId]: { loading: true } }));
    try {
      const res = await fetch("/api/settings/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: { ok: boolean; latencyMs: number; reply?: string; error?: string };
      } | null;
      if (data?.ok && data.result) {
        setCardTestMap((prev) => ({
          ...prev,
          [profileId]: {
            loading: false,
            ok: data.result!.ok,
            latencyMs: data.result!.latencyMs,
            message: data.result!.ok ? data.result!.reply : data.result!.error,
          },
        }));
      } else {
        setCardTestMap((prev) => ({
          ...prev,
          [profileId]: { loading: false, ok: false, message: "测试请求失败" },
        }));
      }
    } catch {
      setCardTestMap((prev) => ({
        ...prev,
        [profileId]: { loading: false, ok: false, message: "网络异常" },
      }));
    }
  }

  async function handleSubmitProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingProfile) return;
    setSavingProfile(true);
    setFormError(null);
    try {
      const res = await fetch("/api/settings/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingProfile?.id,
          name: name.trim(),
          provider,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          temperature: Number(temperature) || 0.3,
          systemPrompt: systemPrompt.trim(),
          enabled: editingProfile?.enabled ?? true,
          setAsDefault,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        settings?: AiSettingsConfig;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.settings) {
        setFormError(data?.error ?? "保存失败。");
        return;
      }
      setSettings(data.settings);
      setDialogOpen(false);
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleDeleteProfile(profile: AiAssistantProfile) {
    if (!window.confirm(`确定删除 AI 助手配置「${profile.name}」吗？`)) return;
    const res = await fetch(`/api/settings/ai?id=${encodeURIComponent(profile.id)}`, {
      method: "DELETE",
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      settings?: AiSettingsConfig;
    } | null;
    if (data?.ok && data.settings) {
      setSettings(data.settings);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">系统设置</h1>
        <p className="text-xs opacity-65">管理控制台外观主题、AI 助手服务商以及系统偏好。</p>
      </div>

      {/* 左侧分组导航 + 右侧配置内容区（可横向自然扩展至安全、通知、备份等模块） */}
      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-12">
        <GlassCard className="flex flex-col gap-1.5 p-3 md:col-span-3">
          {(
            [
              { id: "appearance", title: "外观与主题", desc: "浅色 / 深色 / 跟随系统" },
              { id: "security", title: "账号与安全", desc: "管理员密码与两步验证" },
              { id: "ai", title: "AI 助手", desc: "服务商、密钥与模型网关" },
            ] as const
          ).map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex flex-col rounded-2xl px-3.5 py-2.5 text-left transition ${
                  active
                    ? "bg-sky-500/14 text-sky-800 dark:text-sky-200"
                    : "opacity-75 hover:bg-black/[0.04] hover:opacity-100 dark:hover:bg-white/[0.06]"
                }`}
              >
                <span className="text-xs font-semibold">{item.title}</span>
                <span className="mt-0.5 text-[11px] opacity-65">{item.desc}</span>
              </button>
            );
          })}
        </GlassCard>

        <div className="flex flex-col gap-5 md:col-span-9">
          {section === "appearance" ? (
            <GlassCard className="flex flex-col gap-4 p-5">
              <div>
                <h2 className="text-base font-semibold tracking-tight">外观与主题</h2>
                <p className="mt-0.5 text-xs opacity-65">
                  切换控制台的明暗外观；「跟随系统」会自动响应操作系统的深浅色模式。
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-black/[0.03] p-4 dark:bg-white/[0.04]">
                <div>
                  <div className="text-xs font-medium">界面色彩模式</div>
                  <div className="mt-0.5 text-[11px] opacity-60">
                    当前选择：
                    {themePref === "system"
                      ? "跟随系统"
                      : themePref === "dark"
                        ? "深色模式"
                        : "浅色模式"}
                  </div>
                </div>

                <GlassTabs
                  aria-label="界面色彩模式"
                  size="sm"
                  value={themePref}
                  onValueChange={(v) => handleThemeChange(v as ThemePreference)}
                  options={[
                    { value: "system", label: "跟随系统" },
                    { value: "light", label: "浅色" },
                    { value: "dark", label: "深色" },
                  ]}
                />
              </div>
            </GlassCard>
          ) : section === "security" ? (
            <>
              <GlassCard className="flex flex-col gap-5 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold tracking-tight">管理员密码</h2>
                    <p className="mt-0.5 text-xs opacity-65">
                      环境变量仅用于首次启动的初始密码；在此修改后，新密码会加密持久化至服务端数据目录，初始密码随之失效。
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {passwordStatus?.weakPasswordRejected ? (
                      <GlassBadge tint={0.78} className="bg-rose-500 text-white">
                        初始密码过弱 · 登录已被拒绝
                      </GlassBadge>
                    ) : null}
                    {loadingPasswordStatus ? null : passwordStatus?.source === "custom" ? (
                      <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                        已自定义密码
                      </GlassBadge>
                    ) : (
                      <GlassBadge tint={0.78} className="bg-amber-500 text-white">
                        使用初始密码 · 建议修改
                      </GlassBadge>
                    )}
                  </div>
                </div>

                {passwordStatus?.source === "custom" && passwordStatus.updatedAt ? (
                  <div className="rounded-2xl bg-black/[0.03] px-4 py-2.5 text-xs opacity-75 dark:bg-white/[0.04]">
                    上次修改时间：
                    <span className="font-mono">
                      {new Date(passwordStatus.updatedAt).toLocaleString("zh-CN", {
                        hour12: false,
                      })}
                    </span>
                  </div>
                ) : null}

                <form
                  onSubmit={(e) => void handleUpdatePassword(e)}
                  className="flex max-w-md flex-col gap-3.5"
                >
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium opacity-75">当前密码 *</span>
                    <GlassInput
                      type="password"
                      autoComplete="current-password"
                      className="w-full! min-w-0"
                      placeholder="输入当前管理员密码（或初始密码）"
                      value={currentPassword}
                      onValueChange={setCurrentPassword}
                      clearable={false}
                      required
                    />
                  </label>

                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium opacity-75">新密码（至少 8 位）*</span>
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

                  {passwordError ? (
                    <div
                      role="alert"
                      className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
                    >
                      {passwordError}
                    </div>
                  ) : null}

                  {passwordSuccess ? (
                    <div
                      role="status"
                      className="rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-3.5 py-2 text-xs text-emerald-800 dark:text-emerald-200"
                    >
                      {passwordSuccess}
                    </div>
                  ) : null}

                  <div className="pt-1">
                    <GlassButton
                      type="submit"
                      material="tinted"
                      className="bg-sky-600 text-white"
                      disabled={updatingPassword}
                    >
                      {updatingPassword ? "更新中…" : "更新管理员密码"}
                    </GlassButton>
                  </div>
                </form>

                <p className="border-t border-black/6 pt-3 text-[11px] leading-relaxed opacity-60 dark:border-white/8">
                  忘记密码重置方式：删除服务器持久化目录中的{" "}
                  <code className="font-mono">auth.json</code> 文件即可立即恢复使用环境变量{" "}
                  <code className="font-mono">INITIAL_ADMIN_PASSWORD</code> 中的初始密码登录。
                </p>
              </GlassCard>

              {/* 两步验证（TOTP）卡片 */}
              <GlassCard className="flex flex-col gap-5 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold tracking-tight">两步验证</h2>
                    <p className="mt-0.5 text-xs opacity-65">
                      基于 TOTP 的登录第二因素（兼容 Google Authenticator / Aegis / 1Password
                      等验证器 App）。 启用后即使密码泄露，攻击者也无法仅凭口令登录。
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {mfaStatus?.bypassedByFile ? (
                      <GlassBadge tint={0.78} className="bg-rose-500 text-white">
                        逃生舱生效中 · MFA_DISABLED
                      </GlassBadge>
                    ) : null}
                    {loadingMfaStatus ? null : mfaStatus?.enabled ? (
                      <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                        {`已启用 · 恢复码剩余 ${mfaStatus.recoveryRemaining}/${mfaStatus.recoveryTotal}`}
                      </GlassBadge>
                    ) : (
                      <GlassBadge tint={0.78} className="bg-slate-500 text-white">
                        未启用
                      </GlassBadge>
                    )}
                  </div>
                </div>

                {mfaStatus?.bypassedByFile ? (
                  <div
                    role="alert"
                    className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs leading-relaxed text-rose-700 dark:text-rose-200"
                  >
                    检测到数据目录中存在 <code className="font-mono">MFA_DISABLED</code>{" "}
                    文件，两步验证当前被整体跳过。这是手机与全部恢复码都丢失时的应急逃生舱，
                    请仅临时使用，处理完毕后立即删除该文件恢复双因素保护。
                  </div>
                ) : null}

                {mfaNotice ? (
                  <div
                    role="status"
                    className="rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-3.5 py-2 text-xs text-emerald-800 dark:text-emerald-200"
                  >
                    {mfaNotice}
                  </div>
                ) : null}

                {mfaStage === "idle" && !mfaStatus?.enabled ? (
                  <div className="flex items-center gap-2">
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className="bg-sky-600 text-white"
                      disabled={mfaBusy}
                      onClick={() => void handleStartMfaSetup()}
                    >
                      {mfaBusy ? "生成中…" : "启用两步验证"}
                    </GlassButton>
                    <span className="text-[11px] opacity-60">需要先在上方完成管理员密码修改</span>
                  </div>
                ) : null}

                {mfaStage === "setup" && totpSetup ? (
                  <div className="flex flex-col gap-4 rounded-2xl bg-black/[0.03] p-4 dark:bg-white/[0.04]">
                    <div className="flex flex-wrap items-start gap-4">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={totpSetup.qrDataUrl}
                        alt="验证器二维码"
                        className="size-40 shrink-0 rounded-xl bg-white p-2"
                      />
                      <div className="flex min-w-0 flex-col gap-2">
                        <span className="text-xs font-medium">
                          1. 使用验证器 App 扫码或粘贴密钥
                        </span>
                        <div className="flex min-w-0 items-center gap-2">
                          <code className="min-w-0 flex-1 break-all rounded-lg bg-black/[0.06] px-2.5 py-1.5 font-mono text-[11px] dark:bg-white/[0.08]">
                            {totpSetup.secret}
                          </code>
                          <GlassButton
                            size="sm"
                            className="h-8! shrink-0 px-3!"
                            onClick={() => void handleMfaCopy(totpSetup.secret, "secret")}
                          >
                            {copiedText === "secret" ? "已复制" : "复制"}
                          </GlassButton>
                        </div>
                        <span className="text-[11px] opacity-60">
                          2. 输入 App 当前显示的 6 位动态码以确认启用
                        </span>
                        <GlassInput
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          className="w-full! max-w-[12rem] min-w-0 font-mono tracking-[0.3em]"
                          placeholder="000000"
                          value={totpConfirmCode}
                          onValueChange={(val) =>
                            setTotpConfirmCode(val.replace(/\D/g, "").slice(0, 6))
                          }
                          clearable={false}
                        />
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <GlassButton
                        size="sm"
                        material="tinted"
                        className="bg-emerald-600 text-white"
                        disabled={mfaBusy}
                        onClick={() => void handleConfirmMfaEnable()}
                      >
                        {mfaBusy ? "确认中…" : "确认启用"}
                      </GlassButton>
                      <GlassButton size="sm" disabled={mfaBusy} onClick={resetMfaWizard}>
                        取消
                      </GlassButton>
                    </div>
                  </div>
                ) : null}

                {mfaStage === "recovery" ? (
                  <div className="flex flex-col gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                        请立即保存以下恢复码（仅此一次展示）
                      </span>
                      <GlassButton
                        size="sm"
                        className="h-8! px-3!"
                        onClick={() => void handleMfaCopy(recoveryCodes.join("\n"), "recovery")}
                      >
                        {copiedText === "recovery" ? "已复制" : "全部复制"}
                      </GlassButton>
                    </div>
                    <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {recoveryCodes.map((code) => (
                        <li
                          key={code}
                          className="rounded-lg bg-black/[0.05] px-2.5 py-1.5 font-mono text-[11px] dark:bg-white/[0.08]"
                        >
                          {code}
                        </li>
                      ))}
                    </ul>
                    <div>
                      <GlassButton
                        size="sm"
                        material="tinted"
                        className="bg-sky-600 text-white"
                        onClick={handleFinishMfaWizard}
                      >
                        我已妥善保存
                      </GlassButton>
                    </div>
                  </div>
                ) : null}

                {mfaStatus?.enabled && mfaStage === "idle" ? (
                  <div className="flex max-w-md flex-col gap-3.5 border-t border-black/6 pt-4 dark:border-white/8">
                    <span className="text-xs font-medium opacity-75">
                      关闭两步验证（需当前密码 + 有效动态码或恢复码）
                    </span>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-[11px] font-medium opacity-70">当前管理员密码 *</span>
                      <GlassInput
                        type="password"
                        autoComplete="current-password"
                        className="w-full! min-w-0"
                        placeholder="输入管理员密码"
                        value={disablePassword}
                        onValueChange={setDisablePassword}
                        clearable={false}
                      />
                    </label>
                    <div className="flex flex-col gap-1.5 sm:flex-row sm:gap-3">
                      <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span className="text-[11px] font-medium opacity-70">动态码</span>
                        <GlassInput
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          className="w-full! min-w-0 font-mono"
                          placeholder="000000"
                          value={disableCode}
                          onValueChange={(val) =>
                            setDisableCode(val.replace(/\D/g, "").slice(0, 6))
                          }
                          clearable={false}
                        />
                      </label>
                      <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span className="text-[11px] font-medium opacity-70">或恢复码</span>
                        <GlassInput
                          type="text"
                          className="w-full! min-w-0 font-mono"
                          placeholder="xxxxx-xxxxx-xxxxx-xxxxx"
                          value={disableRecoveryCode}
                          onValueChange={setDisableRecoveryCode}
                          clearable={false}
                        />
                      </label>
                    </div>
                    <div>
                      <GlassButton
                        size="sm"
                        className="bg-rose-600 text-white"
                        disabled={mfaBusy}
                        onClick={() => void handleDisableMfa()}
                      >
                        {mfaBusy ? "处理中…" : "关闭两步验证"}
                      </GlassButton>
                    </div>
                  </div>
                ) : null}

                {mfaError ? (
                  <div
                    role="alert"
                    className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
                  >
                    {mfaError}
                  </div>
                ) : null}

                <p className="text-[11px] leading-relaxed opacity-60">
                  丢失手机且恢复码耗尽时：在服务器数据目录中创建{" "}
                  <code className="font-mono">MFA_DISABLED</code>{" "}
                  文件可临时跳过两步验证（登录后请尽快删除该文件并重新绑定）。
                </p>
              </GlassCard>
            </>
          ) : (
            <>
              {/* AI 助手局部顶部操作 */}
              <GlassCard className="flex flex-wrap items-center justify-between gap-4 p-5">
                <div>
                  <h2 className="text-base font-semibold tracking-tight">AI 助手配置</h2>
                  <p className="mt-0.5 text-xs opacity-65">
                    配置模型服务商、API Key 与默认模型，供各运维模块按需调用。
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {settings ? (
                    <GlassButton
                      size="sm"
                      onClick={() => void handleSaveGlobal({ enabled: !settings.enabled })}
                    >
                      {settings.enabled ? "已启用" : "已停用"}
                    </GlassButton>
                  ) : null}
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="bg-sky-600 text-white"
                    onClick={openCreateDialog}
                  >
                    + 添加模型服务
                  </GlassButton>
                </div>
              </GlassCard>

              {loading ? (
                <div className="h-44 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
              ) : !settings || settings.profiles.length === 0 ? (
                <GlassCard className="flex flex-col items-center justify-center gap-3 p-8 text-center">
                  <span className="font-mono text-xs tracking-widest uppercase opacity-50">
                    AI Gateway
                  </span>
                  <h3 className="text-sm font-medium">尚未配置任何 AI 模型</h3>
                  <p className="max-w-md text-xs leading-relaxed opacity-70">
                    支持 OpenAI、Anthropic Claude、Google
                    Gemini、DeepSeek、硅基流动、OpenRouter、本地 Ollama 或任意 OpenAI 兼容服务。
                  </p>
                </GlassCard>
              ) : (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {settings.profiles.map((profile) => {
                    const isDefault = settings.defaultProfileId === profile.id;
                    const preset = AI_PROVIDER_PRESETS.find((p) => p.kind === profile.provider);
                    const testInfo = cardTestMap[profile.id];

                    return (
                      <div key={profile.id} className="relative overflow-hidden rounded-[28px]">
                        <GlassCard className="relative flex h-full flex-col gap-3 p-5">
                          {isDefault ? (
                            <BorderBeam
                              size={160}
                              duration={9}
                              colorFrom="#38bdf8"
                              colorTo="#818cf8"
                            />
                          ) : null}

                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate text-sm font-semibold">{profile.name}</h3>
                                {isDefault ? (
                                  <GlassBadge tint={0.78} className="bg-sky-500 text-white">
                                    DEFAULT
                                  </GlassBadge>
                                ) : null}
                              </div>
                              <p className="mt-1 truncate font-mono text-[11px] opacity-70">
                                {preset?.label ?? profile.provider} · {profile.model}
                              </p>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <GlassButton
                                size="sm"
                                disabled={testInfo?.loading}
                                onClick={() => void handleTestSavedCard(profile.id)}
                              >
                                {testInfo?.loading ? "测试中…" : "测试"}
                              </GlassButton>

                              <GlassDropdownMenu>
                                <GlassDropdownMenuTrigger
                                  aria-label={`${profile.name} 操作`}
                                  className="h-8 w-8 px-0 text-xs"
                                >
                                  <MoreIcon />
                                </GlassDropdownMenuTrigger>
                                <GlassDropdownMenuContent align="end">
                                  {!isDefault ? (
                                    <GlassDropdownMenuItem
                                      className="font-medium text-sky-600 dark:text-sky-400"
                                      onSelect={() =>
                                        void handleSaveGlobal({ defaultProfileId: profile.id })
                                      }
                                    >
                                      设为默认 AI 助手
                                    </GlassDropdownMenuItem>
                                  ) : null}
                                  <GlassDropdownMenuItem onSelect={() => openEditDialog(profile)}>
                                    编辑配置
                                  </GlassDropdownMenuItem>
                                  <GlassDropdownMenuSeparator />
                                  <GlassDropdownMenuItem
                                    className="text-rose-600 dark:text-rose-400"
                                    onSelect={() => void handleDeleteProfile(profile)}
                                  >
                                    删除配置
                                  </GlassDropdownMenuItem>
                                </GlassDropdownMenuContent>
                              </GlassDropdownMenu>
                            </div>
                          </div>

                          <div className="truncate rounded-xl bg-black/[0.03] px-3 py-2 font-mono text-[11px] opacity-70 dark:bg-white/[0.04]">
                            {profile.baseUrl || preset?.defaultBaseUrl || "官方默认端点"} ·{" "}
                            {profile.apiKey ? "已设密钥" : "免密钥"}
                          </div>

                          {testInfo && !testInfo.loading ? (
                            <div
                              className={`rounded-xl border px-3 py-1.5 text-xs ${
                                testInfo.ok
                                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100"
                                  : "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200"
                              }`}
                            >
                              {testInfo.ok
                                ? `响应正常 (${testInfo.latencyMs}ms)：${testInfo.message}`
                                : `连接失败：${testInfo.message}`}
                            </div>
                          ) : null}
                        </GlassCard>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 全局系统提示词 */}
              <GlassCard className="flex flex-col gap-3 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">全局系统提示词 (System Prompt)</h3>
                    <p className="text-[11px] opacity-65">
                      后续接入的日志审计、软件包排障、终端辅助模块均会自动继承此设定。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {globalSavedHint ? (
                      <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        已保存
                      </span>
                    ) : null}
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className="bg-sky-600 text-white"
                      disabled={savingGlobal}
                      onClick={() => void handleSaveGlobal()}
                    >
                      {savingGlobal ? "保存中…" : "保存"}
                    </GlassButton>
                  </div>
                </div>

                <textarea
                  rows={3}
                  value={globalPrompt}
                  onChange={(e) => setGlobalPrompt(e.target.value)}
                  className="block w-full resize-none rounded-2xl border border-black/10 bg-white/60 px-3.5 py-2.5 text-xs leading-relaxed outline-none focus:border-sky-500/60 dark:border-white/12 dark:bg-black/35"
                />
              </GlassCard>
            </>
          )}
        </div>
      </div>

      {/* 新增/编辑 AI 服务商弹窗（使用全站共通可拖动弹窗） */}
      <DraggableGlassDialog
        open={dialogOpen}
        onOpenChange={(next) => {
          if (!next) setDialogOpen(false);
        }}
        title={editingProfile ? `编辑 AI 助手 · ${editingProfile.name}` : "添加 AI 助手服务"}
        widthClassName="w-[min(38rem,calc(100vw-2rem))]"
        maxHeightClassName="max-h-[88dvh]"
        bodyClassName="px-5 py-3.5 overflow-x-hidden"
        footer={
          <div className="flex items-center justify-end gap-2.5">
            <GlassButton type="button" onClick={() => setDialogOpen(false)}>
              取消
            </GlassButton>
            <GlassButton
              type="submit"
              form="ai-profile-form"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={savingProfile}
            >
              {savingProfile ? "保存中…" : "保存配置"}
            </GlassButton>
          </div>
        }
      >
        <form
          id="ai-profile-form"
          onSubmit={(e) => void handleSubmitProfile(e)}
          className="flex min-w-0 flex-col gap-3.5"
        >
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className="text-xs font-medium opacity-75">配置名称 *</span>
              <GlassInput
                className="w-full! min-w-0"
                placeholder="例如：主力 DeepSeek / 本地 Ollama"
                value={name}
                onValueChange={setName}
                clearable={false}
                required
              />
            </label>

            <GlassSelect
              label="服务运营商 *"
              placeholder="选择服务商"
              className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-medium! [&>*:first-child]:opacity-75! [&_[data-glass-host]]:h-10! [&_[data-glass-host]]:text-sm!"
              value={provider}
              options={providerOptions}
              onValueChange={(val) => {
                if (val) handleProviderChange(val as AiProviderKind);
              }}
            />
          </div>

          <p className="-mt-1 text-[11px] opacity-60">{currentPreset.description}</p>

          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-12">
            <label className="flex min-w-0 flex-col gap-1.5 sm:col-span-8">
              <span className="text-xs font-medium opacity-75">
                API Base URL {currentPreset.requiresBaseUrl ? "*" : "（可自定义反代网关）"}
              </span>
              <GlassInput
                className="w-full! min-w-0 font-mono"
                placeholder={currentPreset.defaultBaseUrl || "https://your-gateway.example.com/v1"}
                value={baseUrl}
                onValueChange={setBaseUrl}
                clearable={false}
                required={currentPreset.requiresBaseUrl}
              />
            </label>

            <label className="flex min-w-0 flex-col gap-1.5 sm:col-span-4">
              <span className="text-xs font-medium opacity-75">采样温度 (0~2)</span>
              <GlassInput
                type="number"
                step="0.1"
                min={0}
                max={2}
                className="w-full! min-w-0"
                value={temperature}
                onValueChange={setTemperature}
                clearable={false}
              />
            </label>
          </div>

          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">
              API Key {currentPreset.requiresApiKey ? "*" : "（本地免鉴权可留空）"}
            </span>
            <GlassInput
              type="password"
              className="w-full! min-w-0 font-mono"
              placeholder="sk-..."
              value={apiKey}
              onValueChange={setApiKey}
              clearable={false}
              required={currentPreset.requiresApiKey}
            />
          </label>

          <div className="flex min-w-0 flex-col gap-2 rounded-2xl bg-black/[0.03] p-3 dark:bg-white/[0.04]">
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="text-xs font-medium opacity-75">模型 ID (Model) *</span>
                <GlassInput
                  className="w-full! min-w-0 font-mono"
                  placeholder="输入或点击下方常用模型名称"
                  value={model}
                  onValueChange={setModel}
                  clearable={false}
                  required
                />
              </label>
              <GlassButton
                type="button"
                size="sm"
                className="h-10! shrink-0 px-4!"
                disabled={testing}
                onClick={() => void handleInlineTest()}
              >
                {testing ? "调用测试中…" : "测试模型响应"}
              </GlassButton>
            </div>

            {currentPreset.suggestedModels.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] opacity-55">常用推荐：</span>
                {currentPreset.suggestedModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModel(m)}
                    className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] transition ${
                      model === m
                        ? "bg-sky-500/20 font-medium text-sky-700 dark:text-sky-300"
                        : "bg-black/[0.05] opacity-75 hover:opacity-100 dark:bg-white/[0.08]"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            ) : null}

            {testResult ? (
              <div
                className={`mt-1 rounded-xl border px-3 py-2 text-xs ${
                  testResult.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200"
                }`}
              >
                {testResult.ok
                  ? `测试通过 (${testResult.latencyMs}ms) · 模型回复：${testResult.reply}`
                  : `调用失败 (${testResult.latencyMs}ms)：${testResult.error}`}
              </div>
            ) : null}
          </div>

          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">附加角色提示词（可选）</span>
            <GlassInput
              className="w-full! min-w-0"
              placeholder="仅对该模型生效的额外指令补充"
              value={systemPrompt}
              onValueChange={setSystemPrompt}
              clearable={false}
            />
          </label>

          <Checkbox
            checked={setAsDefault}
            onChange={(checked) => setSetAsDefault(checked === true)}
            label="设为全站默认 AI 助手"
          />

          {formError ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
            >
              {formError}
            </div>
          ) : null}
        </form>
      </DraggableGlassDialog>
    </div>
  );
}
