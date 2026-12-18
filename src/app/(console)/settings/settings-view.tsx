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
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { BackupRestorePanel } from "@/app/components/backup-restore-dialog";
import { confirmAction } from "../components/console-feedback";
import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { AboutPanel } from "./about-panel";

import {
  AI_PROVIDER_PRESETS,
  type AiAssistantProfile,
  type AiProviderKind,
  type AiSettingsConfig,
} from "@/lib/ai/types";
import type {
  GitHubAccessMode,
  GitHubAccessSettings,
  GitHubMirrorPreset,
  GitHubMirrorPresetId,
  GitHubMirrorStyle,
} from "@/lib/github/access";
import { applyThemePreference, getStoredThemePreference, type ThemePreference } from "@/lib/theme";

type SettingsSection = "appearance" | "network" | "security" | "backup" | "ai" | "about";

const SAMPLE_GITHUB_URL =
  "https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_x86_64.tar.gz";

const FALLBACK_GITHUB_PRESETS: readonly GitHubMirrorPreset[] = [
  {
    id: "gh-proxy",
    label: "gh-proxy.com",
    description: "前缀代理加速（https://gh-proxy.com/https://github.com/...）",
    baseUrl: "https://gh-proxy.com",
    style: "prefix",
  },
  {
    id: "bgithub",
    label: "bgithub.xyz",
    description: "GitHub 域名镜像（https://bgithub.xyz/...）",
    baseUrl: "https://bgithub.xyz",
    style: "replace-host",
  },
  {
    id: "ghfast",
    label: "ghfast.top",
    description: "前缀代理加速（https://ghfast.top/https://github.com/...）",
    baseUrl: "https://ghfast.top",
    style: "prefix",
  },
  {
    id: "kkgithub",
    label: "kkgithub.com",
    description: "GitHub 域名镜像（https://kkgithub.com/...）",
    baseUrl: "https://kkgithub.com",
    style: "replace-host",
  },
  {
    id: "custom",
    label: "自定义镜像站",
    description: "手动指定私有或第三方 GitHub 加速镜像地址",
    baseUrl: "",
    style: "prefix",
  },
];

function formatDownloadSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond >= 1024 * 1024) {
    return `${(bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
  }
  if (bytesPerSecond >= 1024) {
    return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  }
  return `${bytesPerSecond} B/s`;
}

function previewResolvedGitHubUrl(
  mode: GitHubAccessMode,
  presetId: GitHubMirrorPresetId,
  customUrl: string,
  customStyle: GitHubMirrorStyle,
  presets: readonly GitHubMirrorPreset[],
): string {
  if (mode !== "mirror") return SAMPLE_GITHUB_URL;
  const preset = presets.find((p) => p.id === presetId);
  const rawBase = presetId === "custom" ? customUrl : (preset?.baseUrl ?? "");
  const base = rawBase.trim().replace(/\/+$/, "");
  if (!base) return SAMPLE_GITHUB_URL;
  const style = presetId === "custom" ? customStyle : (preset?.style ?? "prefix");
  if (style === "prefix") {
    return `${base}/${SAMPLE_GITHUB_URL}`;
  }
  return SAMPLE_GITHUB_URL.replace(/^https:\/\/github\.com/i, base);
}

type PasswordStatusInfo = {
  configured: boolean;
  updatedAt: string | null;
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

  // 数据备份导出状态
  const [exportingBackup, setExportingBackup] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // 网络与镜像（GitHub 访问方式）状态
  const [githubPresets, setGithubPresets] =
    useState<readonly GitHubMirrorPreset[]>(FALLBACK_GITHUB_PRESETS);
  const [githubMode, setGithubMode] = useState<GitHubAccessMode>("direct");
  const [githubPreset, setGithubPreset] = useState<GitHubMirrorPresetId>("gh-proxy");
  const [githubCustomUrl, setGithubCustomUrl] = useState("");
  const [githubCustomStyle, setGithubCustomStyle] = useState<GitHubMirrorStyle>("prefix");
  const [loadingGithub, setLoadingGithub] = useState(true);
  const [savingGithub, setSavingGithub] = useState(false);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [githubSavedHint, setGithubSavedHint] = useState(false);
  const [testingGithub, setTestingGithub] = useState(false);
  const [githubTestResult, setGithubTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    bytesPerSecond?: number;
    error?: string;
  } | null>(null);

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

  const fetchGithubSettings = useCallback(async () => {
    setLoadingGithub(true);
    try {
      const res = await fetch("/api/settings/github");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        settings?: GitHubAccessSettings;
        presets?: GitHubMirrorPreset[];
      } | null;
      if (data?.ok && data.settings) {
        setGithubMode(data.settings.mode);
        setGithubPreset(data.settings.mirrorPreset);
        setGithubCustomUrl(data.settings.customMirrorUrl);
        setGithubCustomStyle(data.settings.customMirrorStyle);
      }
      if (data?.ok && Array.isArray(data.presets) && data.presets.length > 0) {
        setGithubPresets(data.presets);
      }
    } finally {
      setLoadingGithub(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
    void fetchPasswordStatus();
    void fetchGithubSettings();
  }, [fetchSettings, fetchPasswordStatus, fetchGithubSettings]);

  const githubUrlPreview = useMemo(
    () =>
      previewResolvedGitHubUrl(
        githubMode,
        githubPreset,
        githubCustomUrl,
        githubCustomStyle,
        githubPresets,
      ),
    [githubMode, githubPreset, githubCustomUrl, githubCustomStyle, githubPresets],
  );

  const persistGithubSettings = useCallback(
    async (next: {
      mode: GitHubAccessMode;
      mirrorPreset: GitHubMirrorPresetId;
      customMirrorUrl: string;
      customMirrorStyle: GitHubMirrorStyle;
    }) => {
      setGithubError(null);
      setGithubSavedHint(false);
      setSavingGithub(true);
      try {
        const res = await fetch("/api/settings/github", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          settings?: GitHubAccessSettings;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok || !data.settings) {
          setGithubError(data?.error ?? "保存 GitHub 访问配置失败。");
          return;
        }
        setGithubMode(data.settings.mode);
        setGithubPreset(data.settings.mirrorPreset);
        setGithubCustomUrl(data.settings.customMirrorUrl);
        setGithubCustomStyle(data.settings.customMirrorStyle);
        setGithubSavedHint(true);
        setTimeout(() => setGithubSavedHint(false), 2500);
      } finally {
        setSavingGithub(false);
      }
    },
    [],
  );

  async function handleSaveGithubSettings(event?: FormEvent) {
    event?.preventDefault();
    await persistGithubSettings({
      mode: githubMode,
      mirrorPreset: githubPreset,
      customMirrorUrl: githubCustomUrl,
      customMirrorStyle: githubCustomStyle,
    });
  }

  async function handleTestGithubAccess() {
    setGithubError(null);
    setGithubTestResult(null);
    setTestingGithub(true);
    try {
      const res = await fetch("/api/settings/github/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: githubMode,
          mirrorPreset: githubPreset,
          customMirrorUrl: githubCustomUrl,
          customMirrorStyle: githubCustomStyle,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        latencyMs?: number;
        bytesPerSecond?: number;
        error?: string;
      } | null;
      setGithubTestResult({
        ok: Boolean(res.ok && data?.ok),
        latencyMs: data?.latencyMs ?? 0,
        bytesPerSecond: data?.bytesPerSecond,
        error: data?.error,
      });
    } finally {
      setTestingGithub(false);
    }
  }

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

  async function handleExportBackup() {
    if (exportingBackup) return;
    setExportingBackup(true);
    setExportError(null);
    try {
      const res = await fetch(
        `/api/settings/backup/export?theme=${encodeURIComponent(themePref)}`,
        { method: "GET" },
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setExportError(data?.error ?? "导出全量备份失败，请重试。");
        return;
      }
      const disposition = res.headers.get("content-disposition") ?? "";
      const filenameMatch = /filename="([^"]+)"/i.exec(disposition);
      const filename = filenameMatch?.[1] ?? "home-network-backup.bin";

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      setExportError("网络请求异常，无法下载备份文件。");
    } finally {
      setExportingBackup(false);
    }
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
    if (
      !(await confirmAction(`确定删除 AI 助手配置「${profile.name}」吗？`, {
        title: "删除 AI 配置",
        confirmLabel: "删除",
      }))
    )
      return;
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
              { id: "network", title: "网络与镜像", desc: "GitHub 访问方式与加速镜像" },
              { id: "security", title: "账号与安全", desc: "修改管理员登录密码" },
              { id: "backup", title: "数据与备份", desc: "全量二进制导出与覆盖恢复" },
              { id: "ai", title: "AI 助手", desc: "服务商、密钥与模型网关" },
              { id: "about", title: "关于", desc: "版本、构建元数据与运行环境" },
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

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-900/10 bg-white/55 p-4 dark:border-white/10 dark:bg-white/[0.04]">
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
          ) : section === "network" ? (
            <GlassCard className="flex flex-col gap-5 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold tracking-tight">访问 GitHub 方式</h2>
                  <p className="mt-0.5 text-xs opacity-65">
                    统一控制项目内所有 GitHub 请求（软件安装、版本检测、面板与 GeoData
                    下载等）的访问路径。
                  </p>
                </div>

                {loadingGithub ? null : githubMode === "mirror" ? (
                  <GlassBadge tint={0.78} className="bg-sky-500 text-white">
                    {`镜像加速 · ${githubPresets.find((p) => p.id === githubPreset)?.label ?? githubPreset}`}
                  </GlassBadge>
                ) : (
                  <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                    直连 GitHub
                  </GlassBadge>
                )}
              </div>

              <form
                onSubmit={(e) => void handleSaveGithubSettings(e)}
                className="flex flex-col gap-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-slate-100/75 p-4 dark:bg-white/[0.04]">
                  <div>
                    <div className="text-xs font-medium">GitHub 访问模式</div>
                    <div className="mt-0.5 text-[11px] opacity-60">
                      {githubMode === "direct"
                        ? "直接访问 github.com / api.github.com，适合海外或已具备全局代理的环境"
                        : "通过选定的镜像站重写 GitHub 下载与版本检测地址，适合国内直连网络环境"}
                    </div>
                  </div>

                  <GlassTabs
                    aria-label="GitHub 访问模式"
                    size="sm"
                    value={githubMode}
                    onValueChange={(v) => {
                      setGithubMode(v as GitHubAccessMode);
                      setGithubTestResult(null);
                      setGithubError(null);
                    }}
                    options={[
                      { value: "direct", label: "直连 GitHub" },
                      { value: "mirror", label: "镜像站加速" },
                    ]}
                  />
                </div>

                {githubMode === "mirror" ? (
                  <div className="flex flex-col gap-3">
                    <div className="text-xs font-medium opacity-80">选择镜像站</div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {githubPresets.map((preset) => {
                        const selected = githubPreset === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => {
                              setGithubPreset(preset.id);
                              setGithubTestResult(null);
                              setGithubError(null);
                            }}
                            className={`flex flex-col rounded-2xl border p-3.5 text-left transition ${
                              selected
                                ? "border-sky-500/50 bg-sky-500/12 text-sky-900 dark:text-sky-100"
                                : "border-black/8 bg-black/[0.02] hover:bg-black/[0.04] dark:border-white/10 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-xs font-semibold">
                                {preset.label}
                              </span>
                              <span className="rounded-full bg-black/[0.06] px-2 py-0.5 text-[10px] opacity-75 dark:bg-white/10">
                                {preset.id === "custom"
                                  ? "自定义"
                                  : preset.style === "prefix"
                                    ? "前缀代理"
                                    : "域名镜像"}
                              </span>
                            </div>
                            <span className="mt-1 text-[11px] leading-relaxed opacity-65">
                              {preset.description}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {githubPreset === "custom" ? (
                      <div className="grid grid-cols-1 items-start gap-3 rounded-2xl bg-slate-100/75 p-4 sm:grid-cols-3 dark:bg-white/[0.04]">
                        <GlassSelect
                          label="代理方式"
                          aria-label="自定义镜像代理方式"
                          className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-medium! [&>*:first-child]:opacity-75! [&_[data-glass-host]]:h-10! [&_[data-glass-host]]:text-sm!"
                          value={githubCustomStyle}
                          onValueChange={(v) => {
                            if (v) setGithubCustomStyle(v as GitHubMirrorStyle);
                          }}
                          options={[
                            { value: "prefix", label: "前缀代理（/https://...）" },
                            { value: "replace-host", label: "域名替换（替换 github.com）" },
                          ]}
                        />

                        <label className="flex flex-col gap-1.5 sm:col-span-2">
                          <span className="text-xs font-medium opacity-75">自定义镜像站地址 *</span>
                          <GlassInput
                            type="url"
                            className="w-full! min-w-0 font-mono"
                            placeholder="https://gh-proxy.com 或 https://bgithub.xyz"
                            value={githubCustomUrl}
                            onValueChange={(val) => {
                              setGithubCustomUrl(val);
                              setGithubError(null);
                            }}
                            clearable={false}
                            required
                          />
                        </label>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="rounded-2xl bg-black/[0.03] px-4 py-3 text-xs dark:bg-white/[0.04]">
                  <div className="text-[11px] font-medium opacity-60">生效地址预览</div>
                  <div className="mt-1 break-all font-mono text-[11px] opacity-85">
                    {githubUrlPreview}
                  </div>
                </div>

                {githubError ? (
                  <div
                    role="alert"
                    className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
                  >
                    {githubError}
                  </div>
                ) : null}

                {githubTestResult ? (
                  <div
                    role="status"
                    className={`rounded-2xl border px-3.5 py-2 text-xs ${
                      githubTestResult.ok
                        ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200"
                        : "border-rose-500/30 bg-rose-500/12 text-rose-700 dark:text-rose-200"
                    }`}
                  >
                    {githubTestResult.ok
                      ? `连通正常 · 延时 ${githubTestResult.latencyMs} ms · 平均下载速度 ${formatDownloadSpeed(githubTestResult.bytesPerSecond ?? 0)}`
                      : `测速失败（延时 ${githubTestResult.latencyMs} ms）：${githubTestResult.error ?? "连通性测试失败"}`}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <GlassButton
                    type="submit"
                    material="tinted"
                    className="bg-sky-600 text-white"
                    disabled={savingGithub || loadingGithub}
                  >
                    {savingGithub ? "保存中…" : "保存配置"}
                  </GlassButton>
                  <GlassButton
                    type="button"
                    onClick={() => void handleTestGithubAccess()}
                    disabled={testingGithub || loadingGithub}
                  >
                    {testingGithub ? "测速中…" : "测速"}
                  </GlassButton>
                  {githubSavedHint ? (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400">
                      已保存并立即生效
                    </span>
                  ) : null}
                </div>
              </form>
            </GlassCard>
          ) : section === "security" ? (
            <GlassCard className="flex flex-col gap-5 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold tracking-tight">管理员密码</h2>
                  <p className="mt-0.5 text-xs opacity-65">
                    密码使用 scrypt
                    加盐哈希加密持久化至服务端数据目录，修改后其他设备的已登录会话将立即失效。
                  </p>
                </div>

                {loadingPasswordStatus ? null : passwordStatus?.configured ? (
                  <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                    已配置密码
                  </GlassBadge>
                ) : (
                  <GlassBadge tint={0.78} className="bg-amber-500 text-white">
                    未配置密码
                  </GlassBadge>
                )}
              </div>

              {passwordStatus?.configured && passwordStatus.updatedAt ? (
                <div className="rounded-2xl bg-black/[0.03] px-4 py-2.5 text-xs opacity-75 dark:bg-white/[0.04]">
                  上次修改时间：
                  <span className="font-mono">
                    {new Date(passwordStatus.updatedAt).toLocaleString("zh-CN", { hour12: false })}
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
                    placeholder="输入当前管理员密码"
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
                <code className="font-mono">auth.json</code>{" "}
                文件，刷新登录页后即可重新设置管理员密码并登录。
              </p>
            </GlassCard>
          ) : section === "backup" ? (
            <>
              <GlassCard className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold tracking-tight">导出全量配置备份</h2>
                    <p className="mt-0.5 text-xs opacity-65">
                      将控制台全部配置、证书私钥与完整 SQLite 数据库（SSH
                      会话历史、网关流量日志与采集偏移量）打包压缩为单文件{" "}
                      <code className="font-mono">*.bin</code> 二进制备份包，内置魔术头、版本号与
                      SHA-256 完整性校验。
                    </p>
                  </div>
                  <GlassBadge tint={0.72} className="bg-sky-500 text-white">
                    v1 · Gzip 二进制
                  </GlassBadge>
                </div>

                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
                  安全提示：备份包未加密，解压后包含所有 SSH 私钥与密码、WireGuard 密钥、SSL
                  证书私钥、DNS API 凭证、机场订阅链接与 AI
                  模型密钥，请妥善保管，切勿上传至公开仓库或公网分享链接。
                </div>

                {exportError ? (
                  <div
                    role="alert"
                    className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
                  >
                    {exportError}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <GlassButton
                    type="button"
                    material="tinted"
                    className="bg-sky-600 text-white"
                    onClick={() => void handleExportBackup()}
                    disabled={exportingBackup}
                  >
                    {exportingBackup ? "正在打包导出…" : "导出全量备份 (.bin)"}
                  </GlassButton>
                  <span className="text-[11px] opacity-60">
                    包含管理员登录密码哈希、SSH
                    主机、会话历史、组网、透明代理、服务网关、证书与系统设置
                  </span>
                </div>
              </GlassCard>

              <GlassCard className="flex flex-col gap-4 p-5">
                <div>
                  <h2 className="text-base font-semibold tracking-tight">导入备份并全量覆盖恢复</h2>
                  <p className="mt-0.5 text-xs opacity-65">
                    导入会清空当前实例已有的全部配置与历史数据并完全切换为备份包内容。导入前将自动预检结构与版本迁移路径，并要求二次确认及输入该备份包的管理员密码。
                  </p>
                </div>

                <BackupRestorePanel mode="overwrite" />
              </GlassCard>
            </>
          ) : section === "about" ? (
            <AboutPanel />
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
              className="w-full! min-w-0 font-mono"
              placeholder="sk-..."
              value={apiKey}
              onValueChange={setApiKey}
              clearable={false}
              required={currentPreset.requiresApiKey}
            />
          </label>

          <div className="flex min-w-0 flex-col gap-2 rounded-2xl border border-slate-900/10 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.04]">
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
