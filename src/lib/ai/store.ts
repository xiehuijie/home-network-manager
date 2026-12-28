import { randomUUID } from "node:crypto";

import { createJsonStore, type JsonStore } from "../storage/json-store";
import {
  fArray,
  fBoolean,
  fEnum,
  fNumber,
  fOptional,
  fString,
  looseObject,
  object,
  withFallback,
  type Field,
} from "../storage/schema";
import type { AiAssistantProfile, AiProviderKind, AiSettingsConfig } from "./types";

const DEFAULT_GLOBAL_SYSTEM_PROMPT =
  "你是一名精通家庭网络架构、Linux/Debian/OpenWrt 运维、SSH 安全审计与容器化服务的资深网络工程师助手。请给出准确、简洁、可直接落地执行的中文建议。";

const PROVIDER_KINDS = [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "siliconflow",
  "openrouter",
  "ollama",
  "openai-compatible",
] as const satisfies readonly AiProviderKind[];

const profileField: Field<AiAssistantProfile> = looseObject({
  id: fString({ nonEmpty: true }),
  name: fString(),
  provider: fEnum(PROVIDER_KINDS),
  apiKey: fOptional(fString()),
  baseUrl: fOptional(fString()),
  model: fString(),
  temperature: fOptional(fNumber({ min: 0, max: 2 })),
  maxOutputTokens: fOptional(fNumber({ int: true, min: 1 })),
  systemPrompt: fOptional(fString()),
  enabled: withFallback(fOptional(fBoolean()), () => true),
  createdAt: fString(),
  updatedAt: fString(),
});

const defaultProfileIdField: Field<string | null> = {
  parse: (raw) => (raw === null ? null : fString({ nonEmpty: true }).parse(raw)),
};

const settingsField: Field<AiSettingsConfig> = object({
  enabled: withFallback(fOptional(fBoolean()), () => true),
  defaultProfileId: withFallback(fOptional(defaultProfileIdField), () => null),
  globalSystemPrompt: withFallback(
    fOptional(fString({ nonEmpty: true })),
    () => DEFAULT_GLOBAL_SYSTEM_PROMPT,
  ),
  profiles: withFallback(fOptional(fArray(profileField)), () => []),
});

const aiSettingsStore: JsonStore<AiSettingsConfig> = createJsonStore(
  "ai-settings.json",
  settingsField,
);

export function getDefaultAiSettings(): AiSettingsConfig {
  return {
    enabled: true,
    defaultProfileId: null,
    globalSystemPrompt: DEFAULT_GLOBAL_SYSTEM_PROMPT,
    profiles: [],
  };
}

export function readAiSettings(): AiSettingsConfig {
  const stored = aiSettingsStore.read();
  if (!stored) {
    return getDefaultAiSettings();
  }
  const profiles = stored.profiles;
  const defaultProfileId =
    typeof stored.defaultProfileId === "string" &&
    profiles.some((p) => p.id === stored.defaultProfileId)
      ? stored.defaultProfileId
      : (profiles[0]?.id ?? null);
  return { ...stored, defaultProfileId };
}

function normalizeForWrite(config: AiSettingsConfig): AiSettingsConfig {
  const validDefault =
    config.defaultProfileId && config.profiles.some((p) => p.id === config.defaultProfileId)
      ? config.defaultProfileId
      : (config.profiles.find((p) => p.enabled)?.id ?? config.profiles[0]?.id ?? null);
  return { ...config, defaultProfileId: validDefault };
}

export function writeAiSettings(config: AiSettingsConfig): Promise<AiSettingsConfig> {
  return aiSettingsStore.write(normalizeForWrite(config));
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

export async function upsertAiProfile(input: UpsertAiProfileInput): Promise<{
  settings: AiSettingsConfig;
  profile: AiAssistantProfile;
}> {
  const now = new Date().toISOString();
  let createdProfile: AiAssistantProfile | null = null;
  const settings = await aiSettingsStore.mutate((current) => {
    const config = normalizeForWrite(current ?? getDefaultAiSettings());
    const existingIdx = input.id ? config.profiles.findIndex((p) => p.id === input.id) : -1;

    createdProfile = {
      id: existingIdx >= 0 ? config.profiles[existingIdx].id : randomUUID(),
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
      createdAt: existingIdx >= 0 ? config.profiles[existingIdx].createdAt : now,
      updatedAt: now,
    };

    const nextProfiles = [...config.profiles];
    if (existingIdx >= 0) {
      nextProfiles[existingIdx] = createdProfile;
    } else {
      nextProfiles.unshift(createdProfile);
    }

    const nextDefaultId =
      input.setAsDefault || !config.defaultProfileId ? createdProfile.id : config.defaultProfileId;

    return normalizeForWrite({
      ...config,
      defaultProfileId: nextDefaultId,
      profiles: nextProfiles,
    });
  });

  return { settings, profile: createdProfile! };
}

export function deleteAiProfile(id: string): Promise<AiSettingsConfig> {
  return aiSettingsStore.mutate((current) => {
    const config = normalizeForWrite(current ?? getDefaultAiSettings());
    return normalizeForWrite({
      ...config,
      profiles: config.profiles.filter((p) => p.id !== id),
    });
  });
}

export function updateAiGlobalSettings(patch: {
  enabled?: boolean;
  defaultProfileId?: string | null;
  globalSystemPrompt?: string;
}): Promise<AiSettingsConfig> {
  return aiSettingsStore.mutate((current) => {
    const config = normalizeForWrite(current ?? getDefaultAiSettings());
    return normalizeForWrite({
      ...config,
      enabled: patch.enabled ?? config.enabled,
      defaultProfileId:
        patch.defaultProfileId !== undefined ? patch.defaultProfileId : config.defaultProfileId,
      globalSystemPrompt:
        patch.globalSystemPrompt !== undefined
          ? patch.globalSystemPrompt
          : config.globalSystemPrompt,
    });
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
