import { randomUUID } from "node:crypto";

export type DeployJobScope =
  | "mesh"
  | "mesh:verify"
  | "mesh:test"
  | "services"
  | "services:verify"
  | "proxy"
  | "proxy:verify";
export type DeployJobStatus = "idle" | "running" | "success" | "error";

export type DeployJobState<TResult = unknown> = {
  scope: DeployJobScope;
  jobId: string | null;
  status: DeployJobStatus;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
  result?: TResult;
};

type InternalDeployRunnerResult<TResult> = {
  ok: boolean;
  summary?: string;
  error?: string;
  result?: TResult;
};

const globalForDeployJobs = globalThis as unknown as {
  __hncDeployJobs?: Map<DeployJobScope, DeployJobState>;
};

const deployJobs: Map<DeployJobScope, DeployJobState> =
  globalForDeployJobs.__hncDeployJobs ??
  (globalForDeployJobs.__hncDeployJobs = new Map<DeployJobScope, DeployJobState>());

/**
 * 获取指定业务模块当前在后端记录的下发任务状态（默认返回 idle）。
 */
export function getDeployJobState<TResult = unknown>(
  scope: DeployJobScope,
): DeployJobState<TResult> {
  const existing = deployJobs.get(scope);
  if (existing) {
    return existing as DeployJobState<TResult>;
  }
  return {
    scope,
    jobId: null,
    status: "idle",
  };
}

/**
 * 启动一个后端异步配置下发任务：
 * - 若该模块已有进行中的下发任务，直接返回当前运行中状态（防止刷新页面或重复点击触发二次下发）；
 * - 独立于 HTTP 请求生命周期运行，刷新页面或跨浏览器打开均可查询到实时进度与最终结果。
 */
export function startDeployJob<TResult = unknown>(
  scope: DeployJobScope,
  runner: () => Promise<InternalDeployRunnerResult<TResult>>,
): { job: DeployJobState<TResult>; alreadyRunning: boolean } {
  const current = deployJobs.get(scope);
  if (current && current.status === "running") {
    return {
      job: current as DeployJobState<TResult>,
      alreadyRunning: true,
    };
  }

  const jobId = `deploy-${scope}-${randomUUID()}`;
  const runningState: DeployJobState<TResult> = {
    scope,
    jobId,
    status: "running",
    startedAt: new Date().toISOString(),
  };
  deployJobs.set(scope, runningState);

  void (async () => {
    try {
      const outcome = await runner();
      const finishedState: DeployJobState<TResult> = {
        scope,
        jobId,
        status: outcome.ok ? "success" : "error",
        startedAt: runningState.startedAt,
        finishedAt: new Date().toISOString(),
        summary: outcome.summary,
        error: outcome.error,
        result: outcome.result,
      };
      // 仅当仍然是当前 jobId 时写回，避免极端竞态覆盖
      if (deployJobs.get(scope)?.jobId === jobId) {
        deployJobs.set(scope, finishedState);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "配置下发失败。";
      const failedState: DeployJobState<TResult> = {
        scope,
        jobId,
        status: "error",
        startedAt: runningState.startedAt,
        finishedAt: new Date().toISOString(),
        error: message,
      };
      if (deployJobs.get(scope)?.jobId === jobId) {
        deployJobs.set(scope, failedState);
      }
    }
  })();

  return {
    job: runningState,
    alreadyRunning: false,
  };
}

export function hasRunningDeployJobs(): boolean {
  for (const job of deployJobs.values()) {
    if (job.status === "running") {
      return true;
    }
  }
  return false;
}

export function resetAllDeployJobs(): void {
  deployJobs.clear();
}

/** 仅供单元测试复位指定模块状态 */
export function resetDeployJobForTest(scope?: DeployJobScope): void {
  if (scope) {
    deployJobs.delete(scope);
  } else {
    deployJobs.clear();
  }
}
