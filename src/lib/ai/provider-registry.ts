import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, streamText, type LanguageModel } from "ai";

import { resolveActiveAiProfile } from "./store";
import {
  AI_PROVIDER_PRESETS,
  type AiAssistantProfile,
  type AiInvokeRequest,
  type AiSkillDomain,
} from "./types";

/**
 * 领域技能系统提示词注册表：
 * 日后在任何模块（SSH 日志审计、APT 排障、终端命令辅助、网络诊断）接入 AI 时，
 * 只需指定 `skill` 或在此扩展新领域，无需重写底层模型调用逻辑。
 */
const SKILL_PROMPTS: Record<AiSkillDomain, string> = {
  general: "",
  "ssh-log-audit":
    "你正在协助管理员分析 Linux 主机的 SSH 登录与安全审计日志。请重点识别暴力破解来源 IP、高频非法用户名尝试、异常登录时间段，并给出可落地的加固建议（如 sshd_config、fail2ban、防火墙策略）。",
  "package-maintenance":
    "你正在协助管理员维护 Debian/Ubuntu 主机的 APT 软件包与 systemd 服务。请分析依赖冲突、升级风险或服务启动失败原因，并给出安全的修复命令。",
  "terminal-copilot":
    "你正在协助管理员在交互式 SSH 终端中执行 Linux 网络与系统运维命令。请优先给出准确、无破坏性的命令与参数解释。",
  "network-diagnosis": "你正在协助管理员排查家庭局域网、路由表、VLAN、DNS、VPN 或防火墙转发故障。",
};

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * 将任意 `AiAssistantProfile` 适配为 Vercel AI SDK 统一的 `LanguageModel` 实例。
 */
export function buildLanguageModel(profile: AiAssistantProfile): LanguageModel {
  const preset = AI_PROVIDER_PRESETS.find((p) => p.kind === profile.provider);
  const rawBaseUrl = profile.baseUrl?.trim() || preset?.defaultBaseUrl || "";
  const baseURL = rawBaseUrl ? trimTrailingSlash(rawBaseUrl) : undefined;
  const apiKey = profile.apiKey?.trim() || "not-required";

  switch (profile.provider) {
    case "openai": {
      const openai = createOpenAI({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
      });
      return openai(profile.model);
    }

    case "anthropic": {
      const anthropic = createAnthropic({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
      });
      return anthropic(profile.model);
    }

    case "google": {
      const google = createGoogleGenerativeAI({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
      });
      return google(profile.model);
    }

    case "deepseek":
    case "siliconflow":
    case "openrouter":
    case "ollama":
    case "openai-compatible": {
      if (!baseURL) {
        throw new Error(`服务商「${profile.provider}」需要配置 Base URL。`);
      }
      const compatible = createOpenAICompatible({
        name: profile.provider,
        apiKey,
        baseURL,
      });
      return compatible(profile.model);
    }
  }
}

function composeSystemPrompt(
  globalPrompt: string,
  profilePrompt: string | undefined,
  skill: AiSkillDomain = "general",
  systemOverride?: string,
): string {
  if (systemOverride?.trim()) {
    return systemOverride.trim();
  }
  return [globalPrompt, profilePrompt, SKILL_PROMPTS[skill]]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join("\n\n");
}

function composeUserPrompt(prompt: string, context?: Record<string, unknown>): string {
  if (!context || Object.keys(context).length === 0) {
    return prompt;
  }
  return `${prompt}\n\n---\n附加上下文数据 (JSON)：\n\`\`\`json\n${JSON.stringify(context, null, 2)}\n\`\`\``;
}

/**
 * 统一的文本生成入口（供全站各处后端路由或自动化任务调用）。
 */
export async function askAiAssistant(request: AiInvokeRequest): Promise<{
  text: string;
  model: string;
  provider: string;
  profileName: string;
}> {
  const { settings, profile } = resolveActiveAiProfile(request.profileId);
  const model = buildLanguageModel(profile);

  const result = await generateText({
    model,
    system: composeSystemPrompt(
      settings.globalSystemPrompt,
      profile.systemPrompt,
      request.skill,
      request.systemOverride,
    ),
    prompt: composeUserPrompt(request.prompt, request.context),
    temperature: profile.temperature,
    ...(profile.maxOutputTokens ? { maxOutputTokens: profile.maxOutputTokens } : {}),
  });

  return {
    text: result.text,
    model: profile.model,
    provider: profile.provider,
    profileName: profile.name,
  };
}

/**
 * 统一的流式生成入口（供未来嵌入式 AI 抽屉、终端 Copilot 流式对话直接返回 Response）。
 */
export function streamAiAssistant(request: AiInvokeRequest) {
  const { settings, profile } = resolveActiveAiProfile(request.profileId);
  const model = buildLanguageModel(profile);

  return streamText({
    model,
    system: composeSystemPrompt(
      settings.globalSystemPrompt,
      profile.systemPrompt,
      request.skill,
      request.systemOverride,
    ),
    prompt: composeUserPrompt(request.prompt, request.context),
    temperature: profile.temperature,
    ...(profile.maxOutputTokens ? { maxOutputTokens: profile.maxOutputTokens } : {}),
  });
}

/**
 * 在设置页测试任意未保存或已保存的 AI 助手配置连通性与响应延迟。
 */
export async function testAiAssistantProfile(profile: AiAssistantProfile): Promise<{
  ok: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
}> {
  const startedAt = Date.now();
  try {
    const model = buildLanguageModel(profile);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);

    try {
      const result = await generateText({
        model,
        prompt: "请仅回复“连接正常”四个字，不要包含其他标点或解释。",
        temperature: 0,
        maxOutputTokens: 32,
        abortSignal: controller.signal,
      });
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        reply: result.text.trim() || "（已响应，内容为空）",
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : "模型调用失败",
    };
  }
}
