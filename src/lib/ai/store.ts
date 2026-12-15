import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { AiAssistantProfile, AiProviderKind, AiSettingsConfig } from "./types";

const DEFAULT_GLOBAL_SYSTEM_PROMPT =
  "你是一名精通家庭网络架构、Linux/Debian/OpenWrt 运维、SSH 安全审计与容器化服务的资深网络工程师助手。请给出准确、简洁、可直接落地执行的中文建议。";

function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

function getAiSettingsPath(): string {
  return join(getDataDir(), "ai-settings.json");
}

export function getDefaultAiSettings(): AiSettingsConfig {
  return {
    enabled: true,
    defaultProfileId: null,
    globalSystemPrompt: DEFAULT_GLOBAL_SYSTEM_PROMPT,
    profiles: [],
  };
}

export function readAiSettings(): AiSettingsConfig {
  const filePath = getAiSettingsPath();
  if (!existsSync(filePath)) {
    return getDefaultAiSettings();
  }
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<AiSettingsConfig>;
    const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
    const defaultProfileId =
      typeof parsed.defaultProfileId === "string" &&
      profiles.some((p) => p.id === parsed.defaultProfileId)
        ? parsed.defaultProfileId
        : (profiles[0]?.id ?? null);

    return {
      enabled: parsed.enabled ?? true,
      defaultProfileId,
      globalSystemPrompt:
        typeof parsed.globalSystemPrompt === "string" && parsed.globalSystemPrompt.trim()
          ? parsed.globalSystemPrompt
          : DEFAULT_GLOBAL_SYSTEM_PROMPT,
      profiles,
    };
  } catch {
    return getDefaultAiSettings();
  }
}

export function writeAiSettings(config: AiSettingsConfig): AiSettingsConfig {
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true });
  const filePath = getAiSettingsPath();
  const tempPath = `${filePath}.tmp`;

  const validDefault =
    config.defaultProfileId && config.profiles.some((p) => p.id === config.defaultProfileId)
      ? config.defaultProfileId
      : (config.profiles.find((p) => p.enabled)?.id ?? config.profiles[0]?.id ?? null);

  const normalized: AiSettingsConfig = {
    ...config,
    defaultProfileId: validDefault,
  };

  writeFileSync(tempPath, JSON.stringify(normalized, null, 2), "utf8");
  renameSync(tempPath, filePath);
  return normalized;
}

export type UpsertAiProfileInput = {
  id?: string;
  name: string;
  provider: AiProviderKind;
  apiKey?: string;
  baseUrl?: string;
  model: string;
  temperature?: number;
  maxOutputTokens?: number;
  systemPrompt?: string;
  enabled?: boolean;
  setAsDefault?: boolean;
};

export function upsertAiProfile(input: UpsertAiProfileInput): {
  settings: AiSettingsConfig;
  profile: AiAssistantProfile;
} {
  const current = readAiSettings();
  const now = new Date().toISOString();
  const existingIdx = input.id ? current.profiles.findIndex((p) => p.id === input.id) : -1;

  const profile: AiAssistantProfile = {
    id: existingIdx >= 0 ? current.profiles[existingIdx].id : randomUUID(),
    name: input.name.trim(),
    provider: input.provider,
    apiKey: input.apiKey?.trim() || undefined,
    baseUrl: input.baseUrl?.trim() || undefined,
    model: input.model.trim(),
    temperature:
      typeof input.temperature === "number" && Number.isFinite(input.temperature)
        ? Math.max(0, Math.min(2, input.temperature))
        : 0.3,
    maxOutputTokens:
      typeof input.maxOutputTokens === "number" &&
      Number.isInteger(input.maxOutputTokens) &&
      input.maxOutputTokens > 0
        ? input.maxOutputTokens
        : undefined,
    systemPrompt: input.systemPrompt?.trim() || undefined,
    enabled: input.enabled ?? true,
    createdAt: existingIdx >= 0 ? current.profiles[existingIdx].createdAt : now,
    updatedAt: now,
  };

  const nextProfiles = [...current.profiles];
  if (existingIdx >= 0) {
    nextProfiles[existingIdx] = profile;
  } else {
    nextProfiles.unshift(profile);
  }

  const nextDefaultId =
    input.setAsDefault || !current.defaultProfileId ? profile.id : current.defaultProfileId;

  const saved = writeAiSettings({
    ...current,
    defaultProfileId: nextDefaultId,
    profiles: nextProfiles,
  });

  return { settings: saved, profile };
}

export function deleteAiProfile(id: string): AiSettingsConfig {
  const current = readAiSettings();
  const nextProfiles = current.profiles.filter((p) => p.id !== id);
  return writeAiSettings({
    ...current,
    profiles: nextProfiles,
  });
}

export function updateAiGlobalSettings(patch: {
  enabled?: boolean;
  defaultProfileId?: string | null;
  globalSystemPrompt?: string;
}): AiSettingsConfig {
  const current = readAiSettings();
  return writeAiSettings({
    ...current,
    enabled: patch.enabled ?? current.enabled,
    defaultProfileId:
      patch.defaultProfileId !== undefined ? patch.defaultProfileId : current.defaultProfileId,
    globalSystemPrompt:
      patch.globalSystemPrompt !== undefined
        ? patch.globalSystemPrompt
        : current.globalSystemPrompt,
  });
}

export function resolveActiveAiProfile(profileId?: string): {
  settings: AiSettingsConfig;
  profile: AiAssistantProfile;
} {
  const settings = readAiSettings();
  if (!settings.enabled) {
    throw new Error("AI 助手功能当前已在全局设置中停用。");
  }
  if (settings.profiles.length === 0) {
    throw new Error("尚未配置任何 AI 模型服务，请先前往「设置」添加 AI 助手。");
  }

  const targetId = profileId ?? settings.defaultProfileId;
  const profile =
    (targetId ? settings.profiles.find((p) => p.id === targetId) : undefined) ??
    settings.profiles.find((p) => p.enabled) ??
    settings.profiles[0];

  if (!profile || !profile.enabled) {
    throw new Error("选定的 AI 助手配置已停用或不存在。");
  }

  return { settings, profile };
}
