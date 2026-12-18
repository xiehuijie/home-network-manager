import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { runWithTaskActivity } from "../ssh/executor";

import {
  createSshExecutionContext,
  detectHostSystemAdapters,
  getSystemAdapter,
  isValidSystemAdapterId,
  listSystemAdapterMetas,
} from "./registry";
import type {
  HostExecutionContext,
  HostSoftwareState,
  SoftwareActionKind,
  SoftwareStatusSnapshot,
  StreamActionResult,
  SystemAdapterId,
  SystemAdapterMeta,
  SystemAdapterVerification,
  SystemUpgradablePackage,
} from "./types";

type PersistedHostSoftwareState = Omit<HostSoftwareState, "refreshing">;

function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

function getStateFilePath(): string {
  return join(getDataDir(), "host-software-state.json");
}

function readAllPersistedStates(): Record<string, PersistedHostSoftwareState> {
  const filePath = getStateFilePath();
  if (!existsSync(filePath)) {
    return {};
  }
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, PersistedHostSoftwareState>;
    }
    return {};
  } catch {
    return {};
  }
}

function writeAllPersistedStates(map: Record<string, PersistedHostSoftwareState>): void {
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true });
  const filePath = getStateFilePath();
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(map, null, 2), "utf8");
  renameSync(tempPath, filePath);
}

/**
 * 将磁盘缓存的软件快照与当前适配器最新预置软件列表对齐：
 * - 适配器新增的预置软件自动补齐为未探测占位项
 * - 适配器已移除的软件自动剔除
 * - 已有软件的缓存状态完整保留
 */
function reconcileSoftwareSnapshots(
  adapterId: SystemAdapterId | undefined,
  cached: SoftwareStatusSnapshot[] | undefined,
): SoftwareStatusSnapshot[] {
  if (!adapterId || !isValidSystemAdapterId(adapterId)) {
    return [];
  }
  const adapter = getSystemAdapter(adapterId);
  const cachedMap = new Map((cached ?? []).map((item) => [item.id, item]));

  return adapter.getSoftwareList().map((software) => {
    const existing = cachedMap.get(software.meta.id);
    if (existing) {
      return {
        ...existing,
        name: software.meta.name,
        description: software.meta.description,
        category: software.meta.category,
        installMethod: software.meta.installMethod,
        homepage: software.meta.homepage,
      };
    }
    return software.createInitialSnapshot();
  });
}

export class HostSoftwareService {
  private readonly inFlightRefreshes: Map<string, Promise<HostSoftwareState>>;

  constructor(inFlightRefreshes?: Map<string, Promise<HostSoftwareState>>) {
    this.inFlightRefreshes = inFlightRefreshes ?? new Map();
  }

  /**
   * 读取某台主机在后端缓存的最新软件管理状态（零远端 SSH 调用，多浏览器/多窗口一致）。
   */
  getHostState(hostId: string): HostSoftwareState {
    const all = readAllPersistedStates();
    const persisted = all[hostId];
    const refreshing = this.inFlightRefreshes.has(hostId);

    if (!persisted) {
      return {
        hostId,
        verified: false,
        refreshing,
        software: [],
        systemUpgradable: [],
        updatedAt: new Date().toISOString(),
      };
    }

    const adapterId =
      persisted.adapterId && isValidSystemAdapterId(persisted.adapterId)
        ? persisted.adapterId
        : undefined;

    return {
      ...persisted,
      adapterId,
      verified: Boolean(persisted.verified && persisted.verification?.ok && adapterId),
      refreshing,
      software: reconcileSoftwareSnapshots(adapterId, persisted.software),
      systemUpgradable: Array.isArray(persisted.systemUpgradable) ? persisted.systemUpgradable : [],
    };
  }

  private saveHostState(state: PersistedHostSoftwareState): void {
    const all = readAllPersistedStates();
    all[state.hostId] = state;
    writeAllPersistedStates(all);
  }

  /**
   * 切换主机绑定的系统级适配器（仅变更配置，重置校验状态与旧缓存）。
   */
  selectAdapter(hostId: string, adapterId: SystemAdapterId): HostSoftwareState {
    if (!isValidSystemAdapterId(adapterId)) {
      throw new Error(`不支持的系统管理适配器：${String(adapterId)}`);
    }
    const current = this.getHostState(hostId);
    const changed = current.adapterId !== adapterId;
    const now = new Date().toISOString();

    const next: PersistedHostSoftwareState = {
      hostId,
      adapterId,
      verified: changed ? false : current.verified,
      verification: changed ? undefined : current.verification,
      lastRefreshedAt: changed ? undefined : current.lastRefreshedAt,
      lastError: undefined,
      software: changed
        ? getSystemAdapter(adapterId).createInitialSnapshots()
        : reconcileSoftwareSnapshots(adapterId, current.software),
      systemUpgradable: changed ? [] : current.systemUpgradable,
      updatedAt: now,
    };

    this.saveHostState(next);
    return { ...next, refreshing: this.inFlightRefreshes.has(hostId) };
  }

  /**
   * 自动探测或校验目标主机的系统适配器并持久化绑定结果。
   */
  async verifyAdapter(
    hostId: string,
    options: { adapterId?: SystemAdapterId; autoDetect?: boolean } = {},
    ctxOverride?: HostExecutionContext,
  ): Promise<{
    adapters: SystemAdapterMeta[];
    recommended: SystemAdapterId | null;
    verification: SystemAdapterVerification;
    state: HostSoftwareState;
  }> {
    const meta = {
      category: "software" as const,
      kind: "task" as const,
      reason: "校验主机系统适配器与环境",
      metadata: {
        action: "适配器校验",
        adapter: options.adapterId,
      },
    };

    const run = async (ctx: HostExecutionContext) => {
      const detection = await detectHostSystemAdapters(ctx);

      const requested =
        options.adapterId && isValidSystemAdapterId(options.adapterId) ? options.adapterId : null;
      const targetId: SystemAdapterId =
        options.autoDetect || !requested
          ? (detection.recommended ?? requested ?? "debian")
          : requested;

      const adapter = getSystemAdapter(targetId);
      const verification = await adapter.verify(ctx);
      const prev = this.getHostState(hostId);
      const adapterChanged = prev.adapterId !== targetId;
      const now = new Date().toISOString();

      const next: PersistedHostSoftwareState = {
        hostId,
        adapterId: targetId,
        verified: verification.ok,
        verification,
        lastRefreshedAt: adapterChanged ? undefined : prev.lastRefreshedAt,
        lastError: undefined,
        software: adapterChanged
          ? adapter.createInitialSnapshots()
          : reconcileSoftwareSnapshots(targetId, prev.software),
        systemUpgradable: adapterChanged ? [] : prev.systemUpgradable,
        updatedAt: now,
      };

      this.saveHostState(next);
      return {
        adapters: detection.adapters,
        recommended: detection.recommended,
        verification,
        state: { ...next, refreshing: this.inFlightRefreshes.has(hostId) },
      };
    };

    if (ctxOverride) {
      return run(ctxOverride);
    }
    return runWithTaskActivity(
      hostId,
      meta,
      (activityId) =>
        run(
          createSshExecutionContext(hostId, {
            ...meta,
            appendToActivityId: activityId || undefined,
          }),
        ),
      (res) => ({
        ok: res.verification.ok,
        error: res.verification.ok ? undefined : res.verification.message,
      }),
    );
  }

  /**
   * 后端向目标主机执行刷新并更新全局缓存（支持整机全部软件或单款软件刷新）。
   * 若同一主机已有进行中的整机刷新，直接复用该 Promise，避免多窗口重复请求远端主机。
   */
  async refreshHostSoftware(
    hostId: string,
    options: { softwareId?: string } = {},
    ctxOverride?: HostExecutionContext,
  ): Promise<HostSoftwareState> {
    const current = this.getHostState(hostId);
    if (!current.verified || !current.adapterId) {
      throw new Error("请先为主机绑定并通过系统适配器校验，再执行状态刷新。");
    }

    const adapter = getSystemAdapter(current.adapterId);
    if (!adapter.supported) {
      throw new Error(`${adapter.label} 适配器尚未实现。`);
    }

    // 整机刷新复用 in-flight Promise
    if (!options.softwareId) {
      const existing = this.inFlightRefreshes.get(hostId);
      if (existing) {
        return existing;
      }
    }

    const targetSoftwareName = options.softwareId
      ? (adapter.getSoftware(options.softwareId)?.meta.name ?? options.softwareId)
      : undefined;
    const refreshMeta = {
      category: "software" as const,
      kind: "task" as const,
      reason: options.softwareId
        ? `探测软件状态 (${targetSoftwareName})`
        : "刷新主机预置软件与系统更新状态",
      metadata: {
        action: "状态探测",
        adapter: adapter.label,
        packageName: targetSoftwareName,
      },
    };

    const runWithCtx = async (ctx: HostExecutionContext): Promise<HostSoftwareState> => {
      try {
        let nextSoftware: SoftwareStatusSnapshot[];
        let nextSystemUpgradable: SystemUpgradablePackage[] = current.systemUpgradable;

        if (options.softwareId) {
          const target = adapter.getSoftware(options.softwareId);
          if (!target) {
            throw new Error(`适配器「${adapter.label}」下不存在软件：${options.softwareId}`);
          }
          const singleSnapshot = await target.inspect(ctx);
          const baseline = reconcileSoftwareSnapshots(current.adapterId, current.software);
          nextSoftware = baseline.map((item) =>
            item.id === singleSnapshot.id ? singleSnapshot : item,
          );
        } else {
          const [allSoftware, upgradable] = await Promise.all([
            adapter.inspectAllSoftware(ctx),
            adapter.listSystemUpgradable(ctx).catch(() => [] as SystemUpgradablePackage[]),
          ]);
          nextSoftware = allSoftware;
          nextSystemUpgradable = upgradable;
        }

        const now = new Date().toISOString();
        const latestPersisted = this.getHostState(hostId);
        const persisted: PersistedHostSoftwareState = {
          hostId,
          adapterId: current.adapterId,
          verified: latestPersisted.verified,
          verification: latestPersisted.verification,
          lastRefreshedAt: now,
          lastError: undefined,
          software: nextSoftware,
          systemUpgradable: nextSystemUpgradable,
          updatedAt: now,
        };
        this.saveHostState(persisted);
        return { ...persisted, refreshing: false };
      } catch (err) {
        const message = err instanceof Error ? err.message : "刷新主机软件状态失败。";
        const latestPersisted = this.getHostState(hostId);
        const persisted: PersistedHostSoftwareState = {
          hostId,
          adapterId: latestPersisted.adapterId,
          verified: latestPersisted.verified,
          verification: latestPersisted.verification,
          lastRefreshedAt: latestPersisted.lastRefreshedAt,
          lastError: message,
          software: latestPersisted.software,
          systemUpgradable: latestPersisted.systemUpgradable,
          updatedAt: new Date().toISOString(),
        };
        this.saveHostState(persisted);
        throw err;
      } finally {
        if (!options.softwareId) {
          this.inFlightRefreshes.delete(hostId);
        }
      }
    };

    const task = ctxOverride
      ? runWithCtx(ctxOverride)
      : runWithTaskActivity(hostId, refreshMeta, (activityId) =>
          runWithCtx(
            createSshExecutionContext(hostId, {
              ...refreshMeta,
              appendToActivityId: activityId || undefined,
            }),
          ),
        );

    if (!options.softwareId) {
      this.inFlightRefreshes.set(hostId, task);
    }

    return task;
  }

  /**
   * 流式执行单款受管软件的操作（安装 / 升级 / 卸载 / 服务控制），并在完成后自动刷新后端缓存。
   */
  async streamSoftwareAction(
    hostId: string,
    softwareId: string,
    action: SoftwareActionKind,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    ctxOverride?: HostExecutionContext,
  ): Promise<StreamActionResult> {
    const current = this.getHostState(hostId);
    if (!current.verified || !current.adapterId) {
      throw new Error("请先为主机配置并校验系统适配器，再执行软件维护操作。");
    }

    const adapter = getSystemAdapter(current.adapterId);
    const software = adapter.getSoftware(softwareId);
    if (!software) {
      throw new Error(`系统适配器「${adapter.label}」未注册软件：${softwareId}`);
    }

    const cachedSnapshot = current.software.find((s) => s.id === software.meta.id);
    const unitOverride = cachedSnapshot?.service.unit;

    const actionLabelMap: Record<SoftwareActionKind, string> = {
      install: "安装",
      reinstall: "重新安装",
      upgrade: "升级",
      uninstall: "卸载",
      "svc-start": "启动服务",
      "svc-stop": "停止服务",
      "svc-restart": "重启服务",
      "svc-enable": "启用开机自启",
      "svc-disable": "关闭开机自启",
    };
    const actionMeta = {
      category: "software" as const,
      kind: "task" as const,
      asRoot: true,
      reason: `${actionLabelMap[action]} ${software.meta.name}`,
      metadata: {
        action: actionLabelMap[action],
        adapter: adapter.label,
        packageName: software.meta.name,
      },
    };

    const runAction = async (ctx: HostExecutionContext): Promise<StreamActionResult> => {
      const result = await software.executeAction(ctx, action, onChunk, signal, unitOverride);
      // 动作结束后立即在后端刷新该软件的缓存状态，确保所有前端窗口看到最新结果（复用同一会话上下文）
      if (!signal?.aborted) {
        try {
          onChunk(`\n[sync] 正在同步「${software.meta.name}」最新状态到服务端缓存...\n`);
          await this.refreshHostSoftware(hostId, { softwareId: software.meta.id }, ctx);
        } catch {
          // 不覆盖主动作结果
        }
      }
      return result;
    };

    if (ctxOverride) {
      return runAction(ctxOverride);
    }
    return runWithTaskActivity(
      hostId,
      actionMeta,
      (activityId) =>
        runAction(
          createSshExecutionContext(hostId, {
            ...actionMeta,
            appendToActivityId: activityId || undefined,
          }),
        ),
      (res) => ({ ok: res.ok, exitCode: res.exitCode }),
    );
  }

  /**
   * 流式执行受管软件通过统一注册机制声明的专属额外操作（如 Nginx 语法校验/重载、WireGuard 状态查询等），
   * 并在完成后自动同步该软件最新状态到后端缓存。
   */
  async streamSoftwareExtraAction(
    hostId: string,
    softwareId: string,
    extraActionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    ctxOverride?: HostExecutionContext,
  ): Promise<StreamActionResult> {
    const current = this.getHostState(hostId);
    if (!current.verified || !current.adapterId) {
      throw new Error("请先为主机配置并校验系统适配器，再执行软件维护操作。");
    }

    const adapter = getSystemAdapter(current.adapterId);
    const software = adapter.getSoftware(softwareId);
    if (!software) {
      throw new Error(`系统适配器「${adapter.label}」未注册软件：${softwareId}`);
    }

    const cachedSnap = current.software.find((s) => s.id === software.meta.id);
    const extraMeta = cachedSnap?.extraActions?.find((a) => a.id === extraActionId);
    const extraLabel = extraMeta?.label ?? extraActionId;
    const extraActionMeta = {
      category: "software" as const,
      kind: "task" as const,
      asRoot: true,
      reason: `执行软件特殊操作：${software.meta.name} · ${extraLabel}`,
      metadata: {
        action: "特殊操作",
        adapter: adapter.label,
        packageName: software.meta.name,
        extraAction: extraLabel,
      },
    };

    const runExtra = async (ctx: HostExecutionContext): Promise<StreamActionResult> => {
      const result = await software.executeExtraAction(ctx, extraActionId, onChunk, signal);
      if (!signal?.aborted) {
        try {
          onChunk(`\n[sync] 正在同步「${software.meta.name}」最新状态到服务端缓存...\n`);
          await this.refreshHostSoftware(hostId, { softwareId: software.meta.id }, ctx);
        } catch {
          // 不覆盖主动作结果
        }
      }
      return result;
    };

    if (ctxOverride) {
      return runExtra(ctxOverride);
    }
    return runWithTaskActivity(
      hostId,
      extraActionMeta,
      (activityId) =>
        runExtra(
          createSshExecutionContext(hostId, {
            ...extraActionMeta,
            appendToActivityId: activityId || undefined,
          }),
        ),
      (res) => ({ ok: res.ok, exitCode: res.exitCode }),
    );
  }

  /**
   * 流式执行系统适配器特有的系统级维护操作（如 Debian 的 apt-get update / upgrade / autoremove），
   * 并在完成后自动刷新该主机的后端软件缓存。
   */
  async streamSystemAction(
    hostId: string,
    actionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    ctxOverride?: HostExecutionContext,
  ): Promise<StreamActionResult> {
    const current = this.getHostState(hostId);
    if (!current.verified || !current.adapterId) {
      throw new Error("请先为主机配置并校验系统适配器，再执行系统维护操作。");
    }

    const adapter = getSystemAdapter(current.adapterId);
    const sysActionMeta = adapter.getSystemActions().find((a) => a.id === actionId);
    const sysActionLabel = sysActionMeta?.label ?? actionId;
    const sysMeta = {
      category: "software" as const,
      kind: "task" as const,
      asRoot: true,
      reason: `执行系统维护操作：${sysActionLabel}`,
      metadata: {
        action: "系统维护",
        adapter: adapter.label,
        extraAction: sysActionLabel,
      },
    };

    const runSys = async (ctx: HostExecutionContext): Promise<StreamActionResult> => {
      const result = await adapter.runSystemAction(ctx, actionId, onChunk, signal);
      if (result.ok && !signal?.aborted) {
        try {
          onChunk("\n[sync] 正在刷新主机软件与系统更新缓存...\n");
          await this.refreshHostSoftware(hostId, {}, ctx);
        } catch {
          // ignore
        }
      }
      return result;
    };

    if (ctxOverride) {
      return runSys(ctxOverride);
    }
    return runWithTaskActivity(
      hostId,
      sysMeta,
      (activityId) =>
        runSys(
          createSshExecutionContext(hostId, {
            ...sysMeta,
            appendToActivityId: activityId || undefined,
          }),
        ),
      (res) => ({ ok: res.ok, exitCode: res.exitCode }),
    );
  }

  /**
   * 流式升级单个系统级软件包，并在完成后自动刷新后端缓存。
   */
  async streamSystemPackageUpgrade(
    hostId: string,
    packageName: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    ctxOverride?: HostExecutionContext,
  ): Promise<StreamActionResult> {
    const current = this.getHostState(hostId);
    if (!current.verified || !current.adapterId) {
      throw new Error("请先为主机配置并校验系统适配器，再执行系统软件包升级。");
    }

    const adapter = getSystemAdapter(current.adapterId);
    const pkgMeta = {
      category: "software" as const,
      kind: "task" as const,
      asRoot: true,
      reason: `升级系统软件包 ${packageName}`,
      metadata: {
        action: "系统包升级",
        adapter: adapter.label,
        packageName,
      },
    };

    const runPkg = async (ctx: HostExecutionContext): Promise<StreamActionResult> => {
      const result = await adapter.upgradeSystemPackage(ctx, packageName, onChunk, signal);
      if (result.ok && !signal?.aborted) {
        try {
          onChunk("\n[sync] 正在刷新主机软件与系统更新缓存...\n");
          await this.refreshHostSoftware(hostId, {}, ctx);
        } catch {
          // ignore
        }
      }
      return result;
    };

    if (ctxOverride) {
      return runPkg(ctxOverride);
    }
    return runWithTaskActivity(
      hostId,
      pkgMeta,
      (activityId) =>
        runPkg(
          createSshExecutionContext(hostId, {
            ...pkgMeta,
            appendToActivityId: activityId || undefined,
          }),
        ),
      (res) => ({ ok: res.ok, exitCode: res.exitCode }),
    );
  }

  listAdapters(): SystemAdapterMeta[] {
    return listSystemAdapterMetas();
  }
}

const globalForSoftware = globalThis as unknown as {
  __hncSoftwareInFlightRefreshes?: Map<string, Promise<HostSoftwareState>>;
};

const sharedInFlightRefreshes =
  globalForSoftware.__hncSoftwareInFlightRefreshes ??
  (globalForSoftware.__hncSoftwareInFlightRefreshes = new Map());

/**
 * 仅将 inFlightRefreshes 存在 globalThis，服务实例随模块热更新自动重建，
 * 确保修改任意系统适配器或软件探测逻辑后在开发模式下立即生效。
 */
export const hostSoftwareService = new HostSoftwareService(sharedInFlightRefreshes);
