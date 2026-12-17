import type { SshHostProxyConfig } from "./types";

export const DEFAULT_HOST_NO_PROXY =
  "127.0.0.1,localhost,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10";

export type EffectiveHostProxy = {
  url: string;
  noProxy: string;
};

/**
 * 安全的 POSIX sh 单引号转义：把内部 `'` 替换为 `'\''`。
 */
export function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * 解析当前主机是否处于已启用代理状态，返回归一化后的代理 URL 与 no_proxy。
 */
export function getEffectiveHostProxy(
  proxy: SshHostProxyConfig | null | undefined,
): EffectiveHostProxy | null {
  if (!proxy?.enabled) {
    return null;
  }
  const url = proxy.url?.replace(/[\r\n\0]/g, "").trim();
  if (!url) {
    return null;
  }
  const noProxy = proxy.noProxy?.replace(/[\r\n\0]/g, "").trim() || DEFAULT_HOST_NO_PROXY;
  return { url, noProxy };
}

/**
 * 生成大小写全覆盖的代理环境变量 export 语句（兼容 curl / wget / apt / git / python / node 等）。
 */
export function buildProxyExportScript(proxy: EffectiveHostProxy): string {
  const qUrl = shellSingleQuote(proxy.url);
  const qNoProxy = shellSingleQuote(proxy.noProxy);
  return [
    `export http_proxy=${qUrl} https_proxy=${qUrl} all_proxy=${qUrl}`,
    `export HTTP_PROXY=${qUrl} HTTPS_PROXY=${qUrl} ALL_PROXY=${qUrl}`,
    `export no_proxy=${qNoProxy} NO_PROXY=${qNoProxy}`,
  ].join("\n");
}

/**
 * 生成用于 `sudo -n env ...` 透传的环境变量赋值片段，绕过 Debian/Ubuntu sudoers 的 env_reset 限制。
 */
export function buildProxyEnvAssignments(proxy: EffectiveHostProxy): string {
  const qUrl = shellSingleQuote(proxy.url);
  const qNoProxy = shellSingleQuote(proxy.noProxy);
  return [
    `http_proxy=${qUrl}`,
    `https_proxy=${qUrl}`,
    `all_proxy=${qUrl}`,
    `HTTP_PROXY=${qUrl}`,
    `HTTPS_PROXY=${qUrl}`,
    `ALL_PROXY=${qUrl}`,
    `no_proxy=${qNoProxy}`,
    `NO_PROXY=${qNoProxy}`,
  ].join(" ");
}

/**
 * 将远端命令包裹为以 root / 免密 sudo 执行，并在提权后内部注入前置 Hook（如代理环境变量）。
 */
export function buildRootExecutionScript(
  scriptBody: string,
  proxy?: EffectiveHostProxy | null,
): string {
  const bodyWithHooks = proxy ? `${buildProxyExportScript(proxy)}\n${scriptBody}` : scriptBody;
  const escaped = bodyWithHooks.replaceAll("'", "'\"'\"'");
  return [
    'if [ "$(id -u)" = "0" ]; then',
    `  sh -c '${escaped}'`,
    "elif sudo -n true 2>/dev/null; then",
    `  sudo -n sh -c '${escaped}'`,
    "else",
    '  echo "[ERROR] 当前 SSH 用户不是 root 且未配置免密 sudo，无法执行系统级变更。" >&2',
    "  exit 1",
    "fi",
  ].join("\n");
}

/**
 * 统一命令前置 Hook 包装器：
 * - 若 asRoot=true：直接将代理 export 注入到 root/sudo sh -c 内部，100% 穿透 sudoers env_reset；
 * - 若命令本身已经使用了旧版 runAsRootScript（含 `sudo -n sh -c '`），自动在 sudo 与 sh 之间插入 `env ...` 透传代理；
 * - 普通命令：直接在脚本顶部注入 export 语句。
 */
export function wrapCommandWithHooks(
  command: string,
  options?: {
    asRoot?: boolean;
    proxy?: SshHostProxyConfig | null;
    skipProxy?: boolean;
  },
): {
  wrappedCommand: string;
  appliedProxyUrl?: string;
} {
  const effectiveProxy = options?.skipProxy ? null : getEffectiveHostProxy(options?.proxy);

  if (options?.asRoot) {
    return {
      wrappedCommand: buildRootExecutionScript(command, effectiveProxy),
      appliedProxyUrl: effectiveProxy?.url,
    };
  }

  if (!effectiveProxy) {
    return { wrappedCommand: command };
  }

  const exportBlock = buildProxyExportScript(effectiveProxy);
  const envArgs = buildProxyEnvAssignments(effectiveProxy);

  // 兼容已有直接调用 runAsRootScript(...) 的业务脚本：确保 sudo 内部同样保留代理变量
  const sudoPatched = command.includes("sudo -n sh -c '")
    ? command.replaceAll("sudo -n sh -c '", `sudo -n env ${envArgs} sh -c '`)
    : command;

  return {
    wrappedCommand: `${exportBlock}\n${sudoPatched}`,
    appliedProxyUrl: effectiveProxy.url,
  };
}

/**
 * 生成交互式 Shell（Web 终端 / AI 终端）启动后的代理前置初始化命令：
 * - 带前导空格，避免污染 bash/zsh 历史记录；
 * - 同步设置大小写代理环境变量并打印一行简洁确认提示。
 */
export function buildInteractiveProxyInitCommand(
  proxy: SshHostProxyConfig | null | undefined,
): { command: string; proxyUrl: string } | null {
  const effective = getEffectiveHostProxy(proxy);
  if (!effective) {
    return null;
  }
  const qUrl = shellSingleQuote(effective.url);
  const qNoProxy = shellSingleQuote(effective.noProxy);
  const command = ` export http_proxy=${qUrl} https_proxy=${qUrl} all_proxy=${qUrl} HTTP_PROXY=${qUrl} HTTPS_PROXY=${qUrl} ALL_PROXY=${qUrl} no_proxy=${qNoProxy} NO_PROXY=${qNoProxy}\n`;
  return { command, proxyUrl: effective.url };
}
