export type AiProviderKind =
  | "openai"
  | "anthropic"
  | "google"
  | "deepseek"
  | "siliconflow"
  | "openrouter"
  | "ollama"
  | "openai-compatible";

export type AiProviderPreset = {
  kind: AiProviderKind;
  label: string;
  description: string;
  defaultBaseUrl?: string;
  requiresApiKey: boolean;
  requiresBaseUrl: boolean;
  suggestedModels: string[];
};

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    kind: "openai",
    label: "OpenAI",
    description: "官方 OpenAI Responses / Chat 接口（或兼容代理地址）",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    requiresBaseUrl: false,
    suggestedModels: ["gpt-5", "gpt-5-mini", "gpt-4.1", "o4-mini"],
  },
  {
    kind: "anthropic",
    label: "Anthropic Claude",
    description: "官方 Claude Messages API（或兼容代理地址）",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    requiresApiKey: true,
    requiresBaseUrl: false,
    suggestedModels: ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-5"],
  },
  {
    kind: "google",
    label: "Google Gemini",
    description: "Google Generative AI / Gemini Developer API",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresApiKey: true,
    requiresBaseUrl: false,
    suggestedModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  {
    kind: "deepseek",
    label: "DeepSeek",
    description: "DeepSeek 官方开放平台（OpenAI 兼容协议）",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    requiresApiKey: true,
    requiresBaseUrl: false,
    suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    kind: "siliconflow",
    label: "SiliconFlow (硅基流动)",
    description: "硅基流动聚合模型网关（OpenAI 兼容协议）",
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    requiresApiKey: true,
    requiresBaseUrl: false,
    suggestedModels: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen3-235B-A22B"],
  },
  {
    kind: "openrouter",
    label: "OpenRouter",
    description: "OpenRouter 全球多模型统一路由网关",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    requiresBaseUrl: false,
    suggestedModels: [
      "openai/gpt-5-mini",
      "anthropic/claude-sonnet-4.5",
      "google/gemini-2.5-flash",
    ],
  },
  {
    kind: "ollama",
    label: "Ollama (本地私有部署)",
    description: "家庭局域网内自建的 Ollama 本地模型服务",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    requiresApiKey: false,
    requiresBaseUrl: true,
    suggestedModels: ["qwen3:8b", "llama3.3", "deepseek-r1:14b"],
  },
  {
    kind: "openai-compatible",
    label: "自定义 OpenAI 兼容服务",
    description:
      "任意兼容 OpenAI /v1/chat/completions 的第三方或自建网关（vLLM / OneAPI / NewAPI 等）",
    defaultBaseUrl: "",
    requiresApiKey: false,
    requiresBaseUrl: true,
    suggestedModels: [],
  },
] as const;

export type AiAssistantProfile = {
  id: string;
  name: string;
  provider: AiProviderKind;
  apiKey?: string;
  baseUrl?: string;
  model: string;
  temperature?: number;
  maxOutputTokens?: number;
  systemPrompt?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AiSettingsConfig = {
  enabled: boolean;
  defaultProfileId: string | null;
  globalSystemPrompt: string;
  profiles: AiAssistantProfile[];
};

/**
 * 面向未来各业务模块快速接入的 AI 场景标识（Skills / Domains）。
 * 后续任意页面（如 SSH 终端排障、日志安全审计、软件包报错修复、网络拓扑配置生成）
 * 只需传入对应的 skill 即可获得定制化的系统提示词与上下文拼装能力。
 */
export type AiSkillDomain =
  | "general"
  | "ssh-log-audit"
  | "package-maintenance"
  | "terminal-copilot"
  | "network-diagnosis";

export type AiInvokeRequest = {
  prompt: string;
  skill?: AiSkillDomain;
  profileId?: string;
  /** 业务模块注入的结构化上下文（如主机 OS、错误输出、日志片段） */
  context?: Record<string, unknown>;
  systemOverride?: string;
};
