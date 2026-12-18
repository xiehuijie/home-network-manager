import { sshExecutor } from "../ssh/executor";
import type { SshExecutionMeta } from "../ssh/types";

import { withHostDeployLock } from "./host-lock";

export interface HostDeployTarget {
  hostId: string;
  hostName: string;
  script: string;
  /** 可选自定义审计元数据 */
  meta: SshExecutionMeta;
  /** 单节点开始推送前的标题日志（写入 onLog） */
  banner?: string;
}

export interface HostDeployResult {
  hostId: string;
  hostName: string;
  ok: boolean;
  deployedAt: string;
  log: string;
  error?: string;
}

export interface DeployToHostsOptions {
  onLog?: (chunk: string) => void;
  signal?: AbortSignal;
  /** 默认按 root 权限执行 */
  asRoot?: boolean;
}

/**
 * 三模块（组网 / 服务网关 / 透明代理）通用的多主机并行配置下发引擎：
 * - 自动按 hostId 加单机互斥锁，避免跨模块并发下发冲突；
 * - 统一走 sshExecutor.execStream / sshExecutor.exec（原生 asRoot 提权 + 代理 Hook + 审计）；
 * - 统一输出 ANSI 风格节点执行日志并归一化结果结构。
 */
export async function deployToHosts(
  targets: HostDeployTarget[],
  options: DeployToHostsOptions = {},
): Promise<HostDeployResult[]> {
  const { onLog, signal, asRoot = true } = options;

  return Promise.all(
    targets.map((target) =>
      withHostDeployLock(target.hostId, async (): Promise<HostDeployResult> => {
        const deployedAt = new Date().toISOString();
        if (target.banner) {
          onLog?.(`\r\n${target.banner}\r\n`);
        }

        try {
          if (onLog) {
            const chunks: string[] = [];
            const res = await sshExecutor.execStream(
              target.hostId,
              target.script,
              (chunk) => {
                chunks.push(chunk);
                onLog(chunk);
              },
              {
                asRoot,
                signal,
                meta: target.meta,
              },
            );
            const ok = res.code === 0;
            if (!ok) {
              onLog(`\r\n[FAIL] ${target.hostName} 退出码 ${res.code ?? "unknown"}\r\n`);
            }
            return {
              hostId: target.hostId,
              hostName: target.hostName,
              ok,
              deployedAt,
              log: chunks.join("").trim(),
              error: ok ? undefined : `命令返回退出码 ${res.code ?? "unknown"}`,
            };
          }

          const res = await sshExecutor.exec(target.hostId, target.script, {
            asRoot,
            meta: target.meta,
          });
          const ok = res.code === 0;
          const combined = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
          return {
            hostId: target.hostId,
            hostName: target.hostName,
            ok,
            deployedAt,
            log: combined,
            error: ok ? undefined : combined || `命令返回退出码 ${res.code ?? "unknown"}`,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          onLog?.(`\r\n[FAIL] ${target.hostName}: ${message}\r\n`);
          return {
            hostId: target.hostId,
            hostName: target.hostName,
            ok: false,
            deployedAt,
            log: message,
            error: message,
          };
        }
      }),
    ),
  );
}
