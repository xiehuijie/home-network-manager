import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { HostExecutionContext } from "../software/types";

export type GitHubAccessMode = "direct" | "mirror";

export type GitHubMirrorStyle = "prefix" | "replace-host";

export type GitHubMirrorPresetId = "gh-proxy" | "bgithub" | "ghfast" | "kkgithub" | "custom";

export type GitHubMirrorPreset = {
  id: GitHubMirrorPresetId;
  label: string;
  description: string;
  baseUrl: string;
  style: GitHubMirrorStyle;
};

export type GitHubAccessSettings = {
  mode: GitHubAccessMode;
  mirrorPreset: GitHubMirrorPresetId;
  /** 仅当 mirrorPreset === "custom" 时生效，例如 https://gh-proxy.com 或 https://bgithub.xyz */
  customMirrorUrl: string;
  /** 仅当 mirrorPreset === "custom" 时生效 */
  customMirrorStyle: GitHubMirrorStyle;
  updatedAt: string;
};

export type GitHubAccessSettingsInput = {
  mode: GitHubAccessMode;
  mirrorPreset?: GitHubMirrorPresetId;
  customMirrorUrl?: string;
  customMirrorStyle?: GitHubMirrorStyle;
};

export const GITHUB_MIRROR_PRESETS: readonly GitHubMirrorPreset[] = [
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

const GITHUB_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "codeload.github.com",
]);

const RELEASE_CACHE_TTL_MS = 10 * 60 * 1000;
const releaseCache = new Map<string, { version: string; fetchedAt: number }>();

function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

function getSettingsFilePath(): string {
  return join(getDataDir(), "github-access.json");
}

export function createDefaultGitHubAccessSettings(): GitHubAccessSettings {
  return {
    mode: "direct",
    mirrorPreset: "gh-proxy",
    customMirrorUrl: "",
    customMirrorStyle: "prefix",
    updatedAt: new Date(0).toISOString(),
  };
}

function isValidPresetId(value: unknown): value is GitHubMirrorPresetId {
  return (
    value === "gh-proxy" ||
    value === "bgithub" ||
    value === "ghfast" ||
    value === "kkgithub" ||
    value === "custom"
  );
}

function isValidMirrorStyle(value: unknown): value is GitHubMirrorStyle {
  return value === "prefix" || value === "replace-host";
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function validateCustomMirrorUrl(raw: string): string {
  const normalized = normalizeBaseUrl(raw);
  if (!normalized) {
    throw new Error("自定义镜像站地址不能为空。");
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("自定义镜像站地址格式无效，请输入完整的 http(s):// URL。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("自定义镜像站地址仅支持 http:// 或 https:// 协议。");
  }
  return normalized;
}

export function getGitHubAccessSettings(): GitHubAccessSettings {
  const filePath = getSettingsFilePath();
  if (!existsSync(filePath)) {
    return createDefaultGitHubAccessSettings();
  }
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<GitHubAccessSettings>;
    const defaults = createDefaultGitHubAccessSettings();
    return {
      mode: parsed.mode === "mirror" ? "mirror" : "direct",
      mirrorPreset: isValidPresetId(parsed.mirrorPreset)
        ? parsed.mirrorPreset
        : defaults.mirrorPreset,
      customMirrorUrl:
        typeof parsed.customMirrorUrl === "string"
          ? normalizeBaseUrl(parsed.customMirrorUrl)
          : defaults.customMirrorUrl,
      customMirrorStyle: isValidMirrorStyle(parsed.customMirrorStyle)
        ? parsed.customMirrorStyle
        : defaults.customMirrorStyle,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : defaults.updatedAt,
    };
  } catch {
    return createDefaultGitHubAccessSettings();
  }
}

export function normalizeGitHubAccessInput(
  input: GitHubAccessSettingsInput,
  current: GitHubAccessSettings = getGitHubAccessSettings(),
): GitHubAccessSettings {
  const mode: GitHubAccessMode = input.mode === "mirror" ? "mirror" : "direct";
  const mirrorPreset: GitHubMirrorPresetId = isValidPresetId(input.mirrorPreset)
    ? input.mirrorPreset
    : current.mirrorPreset;
  const customMirrorStyle: GitHubMirrorStyle = isValidMirrorStyle(input.customMirrorStyle)
    ? input.customMirrorStyle
    : current.customMirrorStyle;

  let customMirrorUrl =
    typeof input.customMirrorUrl === "string"
      ? normalizeBaseUrl(input.customMirrorUrl)
      : current.customMirrorUrl;

  if (mode === "mirror" && mirrorPreset === "custom") {
    customMirrorUrl = validateCustomMirrorUrl(customMirrorUrl);
  }

  return {
    mode,
    mirrorPreset,
    customMirrorUrl,
    customMirrorStyle,
    updatedAt: new Date().toISOString(),
  };
}

export function saveGitHubAccessSettings(input: GitHubAccessSettingsInput): GitHubAccessSettings {
  const next = normalizeGitHubAccessInput(input);
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true });
  const filePath = getSettingsFilePath();
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(next, null, 2), "utf8");
  renameSync(tempPath, filePath);
  clearGitHubReleaseCache();
  return next;
}

export function clearGitHubReleaseCache(): void {
  releaseCache.clear();
}

export function getEffectiveMirror(
  settings: GitHubAccessSettings = getGitHubAccessSettings(),
): { baseUrl: string; style: GitHubMirrorStyle } | null {
  if (settings.mode !== "mirror") {
    return null;
  }
  if (settings.mirrorPreset === "custom") {
    const baseUrl = normalizeBaseUrl(settings.customMirrorUrl);
    if (!baseUrl) return null;
    return { baseUrl, style: settings.customMirrorStyle };
  }
  const preset = GITHUB_MIRROR_PRESETS.find((p) => p.id === settings.mirrorPreset);
  if (!preset || !preset.baseUrl) {
    return null;
  }
  return {
    baseUrl: normalizeBaseUrl(preset.baseUrl),
    style: preset.style,
  };
}

/**
 * 按当前「访问 GitHub 方式」配置解析任意 GitHub URL：
 * - 直连模式：原样返回
 * - 前缀代理镜像（如 gh-proxy.com / ghfast.top）：返回 `${mirrorBase}/${rawUrl}`
 * - 域名替换镜像（如 bgithub.xyz / kkgithub.com）：将 `https://github.com` 替换为 `${mirrorBase}`
 */
export function resolveGitHubUrl(
  rawUrl: string,
  settings: GitHubAccessSettings = getGitHubAccessSettings(),
): string {
  const mirror = getEffectiveMirror(settings);
  if (!mirror) {
    return rawUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const host = parsed.hostname.toLowerCase();
  if (!GITHUB_HOSTS.has(host)) {
    return rawUrl;
  }

  if (mirror.style === "prefix") {
    return `${mirror.baseUrl}/${rawUrl}`;
  }

  // replace-host 模式（如 bgithub.xyz / kkgithub.com）
  if (host === "github.com") {
    return `${mirror.baseUrl}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }

  if (host === "raw.githubusercontent.com") {
    // /<owner>/<repo>/<branch>/<path> -> <mirror>/<owner>/<repo>/raw/<branch>/<path>
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length >= 4) {
      const [owner, repo, ...rest] = parts;
      return `${mirror.baseUrl}/${owner}/${repo}/raw/${rest.join("/")}${parsed.search}${parsed.hash}`;
    }
  }

  return rawUrl;
}

export function normalizeTagVersion(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^(?:[a-z0-9._-]+-)?v?(?=\d)/i, "");
  return cleaned.length > 0 ? cleaned : undefined;
}

function extractVersionFromTagUrl(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const match = /\/releases\/tag\/([^/?#"'<>\s]+)/i.exec(raw);
  return match ? normalizeTagVersion(match[1]) : undefined;
}

function getConfigSignature(settings: GitHubAccessSettings): string {
  const mirror = getEffectiveMirror(settings);
  if (!mirror) return "direct";
  return `mirror:${mirror.style}:${mirror.baseUrl}`;
}

async function fetchJsonTagName(url: string, timeoutMs: number): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "home-network-console",
      },
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { tag_name?: string };
    return normalizeTagVersion(data.tag_name);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchReleaseRedirectTag(
  url: string,
  timeoutMs: number,
): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "home-network-console",
      },
      signal: controller.signal,
    });

    const location = res.headers.get("location");
    const fromLocation = extractVersionFromTagUrl(location);
    if (fromLocation) return fromLocation;

    const fromResUrl = extractVersionFromTagUrl(res.url);
    if (fromResUrl) return fromResUrl;

    if (res.ok) {
      const html = await res.text();
      const fromHtml = extractVersionFromTagUrl(html);
      if (fromHtml) return fromHtml;
    }

    return undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 依据当前 GitHub 访问配置获取指定仓库的 Latest Release 版本号：
 * - 直连模式：优先 api.github.com，次选 github.com/releases/latest 302 跳转
 * - 前缀镜像（gh-proxy.com 等）：优先代理 api.github.com，次选代理 releases/latest
 * - 域名镜像（bgithub.xyz 等）：直接请求镜像站 releases/latest 跳转或页面标签
 * - 若服务端不可达且提供了远端 SSH 上下文，则在远端主机按同样配置兜底探测
 */
export async function fetchGitHubLatestReleaseVersion(
  repo: string,
  options?: {
    ctx?: HostExecutionContext;
    settings?: GitHubAccessSettings;
    bypassCache?: boolean;
    timeoutMs?: number;
  },
): Promise<string | undefined> {
  const settings = options?.settings ?? getGitHubAccessSettings();
  const timeoutMs = options?.timeoutMs ?? 6000;
  const cacheKey = `${repo}@@${getConfigSignature(settings)}`;

  if (!options?.bypassCache) {
    const cached = releaseCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < RELEASE_CACHE_TTL_MS) {
      return cached.version;
    }
  }

  const mirror = getEffectiveMirror(settings);
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const releasesPageUrl = `https://github.com/${repo}/releases/latest`;
  const resolvedApiUrl = resolveGitHubUrl(apiUrl, settings);
  const resolvedReleasesUrl = resolveGitHubUrl(releasesPageUrl, settings);

  let version: string | undefined;

  if (!mirror || mirror.style === "prefix") {
    version = await fetchJsonTagName(resolvedApiUrl, timeoutMs);
    if (!version) {
      version = await fetchReleaseRedirectTag(resolvedReleasesUrl, timeoutMs);
    }
  } else {
    // replace-host 镜像站（如 bgithub.xyz / kkgithub.com）主要镜像 github.com 网页与 Release
    version = await fetchReleaseRedirectTag(resolvedReleasesUrl, timeoutMs);
  }

  // 服务端不可达时由远端主机按同一 GitHub 访问配置兜底探测
  if (!version && options?.ctx) {
    if (!mirror || mirror.style === "prefix") {
      const apiCmd = `curl -fsSL --max-time 8 "${resolvedApiUrl}" 2>/dev/null | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | head -n1`;
      const apiRes = await options.ctx.runCommand(apiCmd);
      version = normalizeTagVersion(apiRes.stdout);
    }

    if (!version) {
      const redirectCmd = `curl -fsSLI --max-time 8 -o /dev/null -w '%{url_effective}' "${resolvedReleasesUrl}" 2>/dev/null || true`;
      const redirectRes = await options.ctx.runCommand(redirectCmd);
      version = extractVersionFromTagUrl(redirectRes.stdout);
    }
  }

  if (version && !options?.bypassCache) {
    releaseCache.set(cacheKey, { version, fetchedAt: Date.now() });
  }

  return version;
}
