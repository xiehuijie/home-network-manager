import { randomUUID } from "node:crypto";

import { deployMeshConfig } from "../mesh/service";
import { deployTransparentProxyToNodes } from "../proxy/proxy-service";
import { deployServicesToGateways } from "../services/gateway-service";
import { getSshHostRecord } from "../ssh/store";

import { hostSoftwareService } from "./service";
import type { SoftwareActionKind, StreamActionResult } from "./types";

export type SoftwareTaskStatus = "running" | "success" | "error";

export type SoftwareTaskKind =
  | "software"
  | "software-extra"
  | "system"
  | "system-pkg"
  | "mesh-deploy"
  | "services-deploy"
  | "proxy-deploy";

export type SoftwareTaskInfo = {
  id: string;
  hostId: string;
  hostName: string;
  title: string;
  kind: SoftwareTaskKind;
  status: SoftwareTaskStatus;
  exitCode: number | null;
  output: string;
  createdAt: string;
  startedAt: number;
  finishedAt?: number;
};

export type CreateSoftwareTaskInput =
  | {
      kind: "software";
      hostId: string;
      hostName?: string;
      title: string;
      softwareId: string;
      action: SoftwareActionKind;
    }
  | {
      kind: "software-extra";
      hostId: string;
      hostName?: string;
      title: string;
      softwareId: string;
      extraActionId: string;
    }
  | {
      kind: "system";
      hostId: string;
      hostName?: string;
      title: string;
      actionId: string;
    }
  | {
      kind: "system-pkg";
      hostId: string;
      hostName?: string;
      title: string;
      packageName: string;
    }
  | {
      kind: "mesh-deploy" | "services-deploy" | "proxy-deploy";
      hostId?: string;
      hostName?: string;
      title: string;
      hostIds?: string[];
    };

type TaskEvent =
  | { type: "output"; data: string }
  | { type: "done"; ok: boolean; exitCode: number | null; status: SoftwareTaskStatus };

type TaskSubscriber = (event: TaskEvent) => void;

type InternalTask = SoftwareTaskInfo & {
  subscribers: Set<TaskSubscriber>;
  abortController: AbortController;
  cancelled?: boolean;
};

const TASK_MANAGER_VERSION = 3;
const MAX_OUTPUT_CHARS = 512 * 1024;
const FINISHED_TASK_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * 后端受管软件任务管理器：
 * - 所有安装、升级、卸载、服务控制与系统维护任务均在服务端独立运行（不受前端页面刷新/断连中断）。
 * - 缓存完整输出日志并支持多浏览器/多标签页实时 SSE 订阅与刷新后自动恢复。
 */
export class SoftwareTaskManager {
  readonly version = TASK_MANAGER_VERSION;
  private readonly tasks: Map<string, InternalTask>;

  constructor(tasks?: Map<string, InternalTask>) {
    this.tasks = tasks ?? new Map();
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, task] of this.tasks) {
      if (
        task.status !== "running" &&
        task.finishedAt !== undefined &&
        now - task.finishedAt > FINISHED_TASK_TTL_MS
      ) {
        this.tasks.delete(id);
      }
    }
  }

  private toPublicInfo(task: InternalTask): SoftwareTaskInfo {
    return {
      id: task.id,
      hostId: task.hostId,
      hostName: task.hostName,
      title: task.title,
      kind: task.kind,
      status: task.status,
      exitCode: task.exitCode,
      output: task.output,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
    };
  }

  listTasks(): SoftwareTaskInfo[] {
    this.pruneExpired();
    return [...this.tasks.values()]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((t) => this.toPublicInfo(t));
  }

  getTask(taskId: string): SoftwareTaskInfo | null {
    this.pruneExpired();
    const task = this.tasks.get(taskId);
    return task ? this.toPublicInfo(task) : null;
  }

  private appendOutput(task: InternalTask, chunk: string): void {
    if (!chunk) return;
    task.output += chunk;
    if (task.output.length > MAX_OUTPUT_CHARS) {
      task.output = `[...已截断早期输出...]\n${task.output.slice(-MAX_OUTPUT_CHARS)}`;
    }
    for (const listener of task.subscribers) {
      try {
        listener({ type: "output", data: chunk });
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private finishTask(task: InternalTask, result: StreamActionResult): void {
    task.status = result.ok ? "success" : "error";
    task.exitCode = result.exitCode ?? (result.ok ? 0 : 1);
    task.finishedAt = Date.now();
    for (const listener of task.subscribers) {
      try {
        listener({
          type: "done",
          ok: result.ok,
          exitCode: task.exitCode,
          status: task.status,
        });
      } catch {
        // ignore
      }
    }
  }

  /**
   * 在服务端创建并立即后台启动一个软件/系统维护任务。
   */
  createTask(
    input: CreateSoftwareTaskInput,
    runnerOverride?: (onChunk: (chunk: string) => void) => Promise<StreamActionResult>,
  ): SoftwareTaskInfo {
    this.pruneExpired();

    const isDeployKind =
      input.kind === "mesh-deploy" ||
      input.kind === "services-deploy" ||
      input.kind === "proxy-deploy";

    // 配置下发任务防重入：同一类型已有运行中的任务时直接复用返回，避免重复触发二次下发
    if (isDeployKind) {
      for (const existing of this.tasks.values()) {
        if (existing.kind === input.kind && existing.status === "running") {
          return this.toPublicInfo(existing);
        }
      }
    }

    if (
      !runnerOverride &&
      input.kind !== "mesh-deploy" &&
      input.kind !== "services-deploy" &&
      input.kind !== "proxy-deploy" &&
      input.hostId
    ) {
      const state = hostSoftwareService.getHostState(input.hostId);
      if (!state.verified || !state.adapterId) {
        throw new Error("请先为主机配置并校验系统适配器，再执行维护操作。");
      }
    }

    const hostId = input.hostId ?? input.kind;
    const hostRecord = isDeployKind ? null : getSshHostRecord(hostId);
    const hostName =
      input.hostName?.trim() ||
      hostRecord?.name ||
      (input.kind === "mesh-deploy"
        ? "WireGuard 组网"
        : input.kind === "services-deploy"
          ? "Nginx 网关"
          : input.kind === "proxy-deploy"
            ? "Mihomo 透明代理"
            : "主机");
    const now = Date.now();
    const id = `task-${randomUUID()}`;

    const task: InternalTask = {
      id,
      hostId,
      hostName,
      title: input.title,
      kind: input.kind,
      status: "running",
      exitCode: null,
      output: `$ 正在启动「${input.title}」...\n\n`,
      createdAt: new Date(now).toISOString(),
      startedAt: now,
      subscribers: new Set(),
      abortController: new AbortController(),
    };

    this.tasks.set(id, task);

    // 独立于 HTTP 请求生命周期在后台执行
    void (async () => {
      try {
        const onChunk = (chunk: string) => this.appendOutput(task, chunk);
        let result: StreamActionResult;

        if (runnerOverride) {
          result = await runnerOverride(onChunk);
        } else if (input.kind === "mesh-deploy") {
          const nextState = await deployMeshConfig(input.hostIds, onChunk);
          const ok = Boolean(nextState.lastDeploy?.overallOk);
          result = { ok, exitCode: ok ? 0 : 1 };
        } else if (input.kind === "services-deploy") {
          const nextState = await deployServicesToGateways(input.hostIds, onChunk);
          const ok = Boolean(nextState.lastDeploy?.overallOk);
          result = { ok, exitCode: ok ? 0 : 1 };
        } else if (input.kind === "proxy-deploy") {
          const { state: nextState } = await deployTransparentProxyToNodes(input.hostIds, onChunk);
          const ok = Boolean(nextState.lastDeploy?.overallOk);
          result = { ok, exitCode: ok ? 0 : 1 };
        } else if (input.kind === "software") {
          result = await hostSoftwareService.streamSoftwareAction(
            input.hostId,
            input.softwareId,
            input.action,
            onChunk,
            task.abortController.signal,
          );
        } else if (input.kind === "software-extra") {
          result = await hostSoftwareService.streamSoftwareExtraAction(
            input.hostId,
            input.softwareId,
            input.extraActionId,
            onChunk,
            task.abortController.signal,
          );
        } else if (input.kind === "system-pkg") {
          result = await hostSoftwareService.streamSystemPackageUpgrade(
            input.hostId,
            input.packageName,
            onChunk,
            task.abortController.signal,
          );
        } else if (input.kind === "system") {
          result = await hostSoftwareService.streamSystemAction(
            input.hostId,
            input.actionId,
            onChunk,
            task.abortController.signal,
          );
        } else {
          result = { ok: false, exitCode: 1 };
        }

        if (task.status === "running") {
          this.finishTask(task, result);
        }
      } catch (err) {
        if (task.status === "running") {
          const message = err instanceof Error ? err.message : "任务执行失败";
          this.appendOutput(task, `\n[ERROR] ${message}\n`);
          this.finishTask(task, { ok: false, exitCode: task.cancelled ? 130 : 1 });
        }
      }
    })();

    return this.toPublicInfo(task);
  }

  /**
   * 订阅指定任务的增量输出与结束事件，返回取消订阅函数。
   */
  subscribe(
    taskId: string,
    listener: TaskSubscriber,
  ): { task: SoftwareTaskInfo; unsubscribe: () => void } | null {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    task.subscribers.add(listener);
    return {
      task: this.toPublicInfo(task),
      unsubscribe: () => {
        task.subscribers.delete(listener);
      },
    };
  }

  /**
   * 强制终止正在运行的后台任务：触发 AbortSignal 中断底层 SSH 通道，并在会话日志中记录「已终止」。
   */
  cancelTask(taskId: string): { ok: boolean; error?: string; task?: SoftwareTaskInfo } {
    const task = this.tasks.get(taskId);
    if (!task) {
      return { ok: false, error: "未找到指定的任务。" };
    }
    if (task.status !== "running") {
      return { ok: false, error: "该任务已结束，无需终止。", task: this.toPublicInfo(task) };
    }
    task.cancelled = true;
    this.appendOutput(task, "\n[已终止] 正在强制中断远端 SSH 任务通道...\n");
    try {
      task.abortController.abort();
    } catch {
      // ignore
    }
    this.finishTask(task, { ok: false, exitCode: 130 });
    return { ok: true, task: this.toPublicInfo(task) };
  }

  /**
   * 关闭并移除已结束的任务；运行中的任务不会在后台被强行抹除。
   */
  dismissTask(taskId: string): { ok: boolean; error?: string } {
    const task = this.tasks.get(taskId);
    if (!task) {
      return { ok: true };
    }
    if (task.status === "running") {
      return { ok: false, error: "任务正在执行中，请等待完成后关闭。" };
    }
    this.tasks.delete(taskId);
    return { ok: true };
  }

  hasRunningTasks(): boolean {
    for (const task of this.tasks.values()) {
      if (task.status === "running") {
        return true;
      }
    }
    return false;
  }

  clearFinishedTasks(): void {
    for (const [id, task] of Array.from(this.tasks.entries())) {
      if (task.status !== "running") {
        this.tasks.delete(id);
      }
    }
  }
}

const globalForTasks = globalThis as unknown as {
  __hncSoftwareTasksMap?: Map<string, InternalTask>;
};

const sharedTasksMap =
  globalForTasks.__hncSoftwareTasksMap ?? (globalForTasks.__hncSoftwareTasksMap = new Map());

/**
 * 仅将任务状态 Map 存在 globalThis，管理器实例随模块热更新自动重建，
 * 避免开发态 HMR 时旧实例闭包继续调用旧版软件适配器或配置下发逻辑。
 */
export const softwareTaskManager = new SoftwareTaskManager(sharedTasksMap);
