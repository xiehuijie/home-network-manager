/**
 * POSIX Shell 单引号安全转义工具。
 * 统一供 SSH 执行器、代理 Hook、文件传输、主机配置与软件适配器复用。
 */

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** 兼容旧命名别名 */
export const shellQuote = shellSingleQuote;
