import type { DnsProviderId } from "./types";

export type DnsProviderMeta = {
  id: DnsProviderId;
  label: string;
  /** DDNS-Go `.ddns_go_config.yaml` 中 `dns.name` 对应的别名列表 */
  ddnsGoNames: readonly string[];
  /** 凭证表单模式：token（仅单 Token，如 Cloudflare）| keyPair（ID + Secret/Token） */
  authMode: "token" | "keyPair";
  idLabel?: string;
  idPlaceholder?: string;
  secretLabel?: string;
  secretPlaceholder?: string;
  tokenLabel?: string;
  tokenPlaceholder?: string;
};

/**
 * 仅支持以下 9 家 DNS 服务商（与 DDNS-Go 配置字段保持一致，其余服务商不识别也不支持调用）。
 */
export const DNS_PROVIDERS: readonly DnsProviderMeta[] = [
  {
    id: "alidns",
    label: "阿里云",
    ddnsGoNames: ["alidns", "aliyun"],
    authMode: "keyPair",
    idLabel: "AccessKey ID",
    idPlaceholder: "LTAI...",
    secretLabel: "AccessKey Secret",
    secretPlaceholder: "阿里云 AccessKey Secret",
  },
  {
    id: "aliesa",
    label: "阿里云 ESA",
    ddnsGoNames: ["aliesa"],
    authMode: "keyPair",
    idLabel: "AccessKey ID",
    idPlaceholder: "LTAI...",
    secretLabel: "AccessKey Secret",
    secretPlaceholder: "阿里云 ESA AccessKey Secret",
  },
  {
    id: "tencentcloud",
    label: "腾讯云",
    ddnsGoNames: ["tencentcloud"],
    authMode: "keyPair",
    idLabel: "SecretId",
    idPlaceholder: "AKID...",
    secretLabel: "SecretKey",
    secretPlaceholder: "腾讯云 SecretKey",
  },
  {
    id: "dnspod",
    label: "DnsPod",
    ddnsGoNames: ["dnspod"],
    authMode: "keyPair",
    idLabel: "ID",
    idPlaceholder: "DNSPod Token ID（纯数字）",
    secretLabel: "Token",
    secretPlaceholder: "DNSPod Token",
  },
  {
    id: "cloudflare",
    label: "Cloudflare",
    ddnsGoNames: ["cloudflare"],
    authMode: "token",
    tokenLabel: "API Token",
    tokenPlaceholder: "需要 Zone:DNS:Edit 权限的 API Token",
  },
  {
    id: "huaweicloud",
    label: "华为云",
    ddnsGoNames: ["huaweicloud"],
    authMode: "keyPair",
    idLabel: "Access Key Id",
    idPlaceholder: "华为云 AK",
    secretLabel: "Secret Access Key",
    secretPlaceholder: "华为云 SK",
  },
  {
    id: "baiducloud",
    label: "百度云",
    ddnsGoNames: ["baiducloud", "baidu"],
    authMode: "keyPair",
    idLabel: "AccessKey ID",
    idPlaceholder: "百度智能云 AccessKey ID",
    secretLabel: "SecretAccessKey",
    secretPlaceholder: "百度智能云 SecretAccessKey",
  },
  {
    id: "volcengine",
    label: "火山引擎",
    ddnsGoNames: ["trafficroute", "volcengine"],
    authMode: "keyPair",
    idLabel: "AccessKey ID",
    idPlaceholder: "火山引擎 AK",
    secretLabel: "Secret Access Key",
    secretPlaceholder: "火山引擎 SK",
  },
  {
    id: "godaddy",
    label: "GoDaddy",
    ddnsGoNames: ["godaddy"],
    authMode: "keyPair",
    idLabel: "Key（v3 可留空）",
    idPlaceholder: "GoDaddy v1 API Key（v3 无需填写）",
    secretLabel: "Secret / v3 Token",
    secretPlaceholder: "GoDaddy v3 Personal Access Token（gd_...）或 v1 Secret",
  },
] as const;

const PROVIDER_MAP = new Map<DnsProviderId, DnsProviderMeta>(
  DNS_PROVIDERS.map((meta) => [meta.id, meta]),
);

const DDNS_GO_NAME_TO_PROVIDER = new Map<string, DnsProviderId>();
for (const meta of DNS_PROVIDERS) {
  for (const alias of meta.ddnsGoNames) {
    DDNS_GO_NAME_TO_PROVIDER.set(alias.toLowerCase(), meta.id);
  }
}

export function getDnsProviderMeta(id: DnsProviderId): DnsProviderMeta | undefined {
  return PROVIDER_MAP.get(id);
}

export function getDnsProviderLabel(id: DnsProviderId): string {
  return PROVIDER_MAP.get(id)?.label ?? id;
}

export function isSupportedDnsProvider(id: unknown): id is DnsProviderId {
  return typeof id === "string" && PROVIDER_MAP.has(id as DnsProviderId);
}

/**
 * 将 DDNS-Go 配置中的 `dns.name` 映射为受支持的 9 家服务商 ID；其余一律返回 null（忽略）。
 */
export function resolveDdnsGoProvider(rawName: string): DnsProviderId | null {
  const normalized = rawName.trim().toLowerCase();
  if (!normalized) return null;
  return DDNS_GO_NAME_TO_PROVIDER.get(normalized) ?? null;
}
