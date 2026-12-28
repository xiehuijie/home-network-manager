import type {
  HostExecutionContext,
  SoftwareActionKind,
  SoftwareDetailField,
  SoftwareExtraAction,
  SoftwareMetadata,
  SoftwareServiceStatus,
  SoftwareStatusSnapshot,
  SoftwareWebPreview,
  StreamActionResult,
  SystemActionMeta,
  SystemAdapterId,
  SystemAdapterMeta,
  SystemAdapterVerification,
  SystemUpgradablePackage,
} from "./types";

export type SoftwareStatusProbeResult = {
  installed: boolean;
  installBroken?: boolean;
  installStateDetail?: string;
  installedVersion?: string;
  latestVersion?: string;
  upgradable: boolean;
  service: SoftwareServiceStatus;
  details?: SoftwareDetailField[];
  webPreview?: SoftwareWebPreview;
};

/**
 * 抽象软件基类：
 * 同一系统适配器下的每一款受管软件均为平级子类，统一提供：
 * - 获取最新版本（getLatestVersion）
 * - 查询当前状态（getStatus）
 * - 安装 / 升级 / 卸载（install / upgrade / uninstall）
 * - 服务控制（serviceAction，可选覆写）
 *
 * 新增软件时只需继承本类并注册到对应的 SystemAdapter 中，顶层无需关心任何实现细节。
 */
export abstract class ManagedSoftware {
  abstract readonly meta: SoftwareMetadata;

  /** 获取该软件在当前生态下的最新可用版本 */
  abstract getLatestVersion(ctx: HostExecutionContext): Promise<string | undefined>;

  /** 查询目标主机上该软件的安装、版本与运行状态 */
  abstract getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult>;

  /** 在目标主机上安装该软件（流式输出日志） */
  abstract install(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult>;

  /** 在目标主机上升级该软件（流式输出日志） */
  abstract upgrade(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult>;

  /** 在目标主机上卸载该软件（流式输出日志） */
  abstract uninstall(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult>;

  /** 构造尚未向远端采集前的初始占位快照 */
  createInitialSnapshot(): SoftwareStatusSnapshot {
    return {
      id: this.meta.id,
      name: this.meta.name,
      description: this.meta.description,
      category: this.meta.category,
      installMethod: this.meta.installMethod,
      homepage: this.meta.homepage,
      installed: false,
      inspected: false,
      upgradable: false,
      service: {
        unit: this.meta.serviceName,
        active: "none",
        enabled: "none",
      },
    };
  }

  /**
   * 软件包专属额外操作注册钩子：
   * - 默认在软件已安装且声明了 `webPreview` 时，自动注册「Web 面板」同域预览操作；
   * - 任意子类可覆写此方法（通常先合并 `super.getExtraActions(probe)`）以注册任意专属命令或面板操作。
   */
  getExtraActions(probe: SoftwareStatusProbeResult): SoftwareExtraAction[] {
    if (!probe.installed || !probe.webPreview) {
      return [];
    }
    return [
      {
        id: "web-panel",
        label: probe.webPreview.label || "Web 面板",
        kind: "web-preview",
        tone: "primary",
        preview: probe.webPreview,
      },
    ];
  }

  /**
   * 执行该软件通过 `getExtraActions()` 注册的 `kind: "command"` 专属操作。
   * 需要提供命令类扩展操作的子类覆写此方法即可。
   */
  async executeExtraAction(
    _ctx: HostExecutionContext,
    extraActionId: string,
    _onChunk: (chunk: string) => void,
    _signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    throw new Error(`软件「${this.meta.name}」未实现额外操作：${extraActionId}`);
  }

  /** 统一状态采集封装：自动补充元信息、采集时间与异常兜底 */
  async inspect(ctx: HostExecutionContext): Promise<SoftwareStatusSnapshot> {
    const checkedAt = new Date().toISOString();
    try {
      const probe = await this.getStatus(ctx);
      const extraActions = this.getExtraActions(probe);
      return {
        id: this.meta.id,
        name: this.meta.name,
        description: this.meta.description,
        category: this.meta.category,
        installMethod: this.meta.installMethod,
        homepage: this.meta.homepage,
        installed: probe.installed,
        installBroken: probe.installBroken || undefined,
        installStateDetail: probe.installStateDetail,
        inspected: true,
        installedVersion: probe.installedVersion,
        latestVersion: probe.latestVersion,
        upgradable: probe.upgradable,
        service: probe.service,
        details: probe.details,
        webPreview: probe.webPreview,
        extraActions: extraActions.length > 0 ? extraActions : undefined,
        checkedAt,
      };
    } catch (err) {
      return {
        ...this.createInitialSnapshot(),
        inspected: true,
        checkedAt,
        error: err instanceof Error ? err.message : "查询软件状态失败",
      };
    }
  }

  /** 默认 systemd 服务控制，子类可按需覆写 */
  async serviceAction(
    ctx: HostExecutionContext,
    action: "svc-start" | "svc-stop" | "svc-restart" | "svc-enable" | "svc-disable",
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    unitOverride?: string,
  ): Promise<StreamActionResult> {
    const unit = (unitOverride ?? this.meta.serviceName ?? "").trim();
    if (!unit || !/^[a-z0-9@._-]{1,128}$/i.test(unit)) {
      throw new Error(`软件「${this.meta.name}」未关联可控制的服务单元。`);
    }

    const subCmdMap: Record<typeof action, string> = {
      "svc-start": "start",
      "svc-stop": "stop",
      "svc-restart": "restart",
      "svc-enable": "enable",
      "svc-disable": "disable",
    };
    const subCmd = subCmdMap[action];
    const cmd = `if [ "$(id -u)" = "0" ]; then systemctl ${subCmd} ${unit}; else sudo -n systemctl ${subCmd} ${unit}; fi && systemctl status ${unit} --no-pager -n 10 || true`;
    onChunk(`$ systemctl ${subCmd} ${unit}\n`);
    return ctx.streamCommand(cmd, onChunk, signal);
  }

  /** 组合操作：修复 / 重新安装（统一先执行卸载，再执行安装） */
  async reinstall(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    onChunk(`[reinstall] 步骤 1/2：正在卸载 ${this.meta.name} ...\n`);
    const uninstallRes = await this.uninstall(ctx, onChunk, signal);
    if (signal?.aborted) {
      return uninstallRes;
    }
    if (!uninstallRes.ok) {
      onChunk(
        `\n[reinstall] 卸载阶段失败（退出码 ${uninstallRes.exitCode ?? "unknown"}），已中止后续安装。\n`,
      );
      return uninstallRes;
    }
    onChunk(`\n[reinstall] 步骤 2/2：正在重新安装 ${this.meta.name} ...\n`);
    return this.install(ctx, onChunk, signal);
  }

  /** 统一动作分发入口，供上层工厂/服务层调用 */
  async executeAction(
    ctx: HostExecutionContext,
    action: SoftwareActionKind,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    serviceUnitOverride?: string,
  ): Promise<StreamActionResult> {
    switch (action) {
      case "install":
        return this.install(ctx, onChunk, signal);
      case "reinstall":
        return this.reinstall(ctx, onChunk, signal);
      case "upgrade":
        return this.upgrade(ctx, onChunk, signal);
      case "uninstall":
        return this.uninstall(ctx, onChunk, signal);
      case "svc-start":
      case "svc-stop":
      case "svc-restart":
      case "svc-enable":
      case "svc-disable":
        return this.serviceAction(ctx, action, onChunk, signal, serviceUnitOverride);
    }
  }
}

/**
 * 抽象系统管理适配器基类：
 * 代表一种操作系统级管理生态（如 Debian/Ubuntu、OpenWrt、Alpine、RHEL 等），
 * 各种适配器平级注册，内部聚合该生态下预设的受管软件集合及系统级维护动作。
 */
export abstract class SystemAdapter {
  abstract readonly id: SystemAdapterId;
  abstract readonly label: string;
  abstract readonly description: string;
  readonly supported: boolean = true;

  /** 探测目标主机是否匹配当前系统适配器 */
  abstract detect(ctx: HostExecutionContext): Promise<boolean>;

  /** 校验目标主机是否满足本系统适配器的运行条件与权限 */
  abstract verify(ctx: HostExecutionContext): Promise<SystemAdapterVerification>;

  /** 返回该系统适配器下平级注册的所有预置软件 */
  abstract getSoftwareList(): readonly ManagedSoftware[];

  /** 返回该系统适配器特有的系统级维护操作（展示在下拉菜单中） */
  abstract getSystemActions(): readonly SystemActionMeta[];

  /** 执行系统适配器特有的维护操作（流式输出日志） */
  abstract runSystemAction(
    ctx: HostExecutionContext,
    actionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult>;

  /** 查询目标主机整机所有可升级的系统级软件包 */
  abstract listSystemUpgradable(ctx: HostExecutionContext): Promise<SystemUpgradablePackage[]>;

  /** 升级目标主机上的单个系统级软件包（流式输出日志） */
  abstract upgradeSystemPackage(
    ctx: HostExecutionContext,
    packageName: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult>;

  /** 按 ID 获取该适配器下的单个软件实例 */
  getSoftware(softwareId: string): ManagedSoftware | undefined {
    const normalized = softwareId.trim().toLowerCase();
    return this.getSoftwareList().find((s) => s.meta.id.toLowerCase() === normalized);
  }

  /** 导出供前端展示的适配器元数据 */
  getMeta(detected?: boolean): SystemAdapterMeta {
    return {
      id: this.id,
      label: this.label,
      description: this.description,
      supported: this.supported,
      detected,
      systemActions: [...this.getSystemActions()],
      software: this.getSoftwareList().map((s) => s.meta),
    };
  }

  /** 生成未刷新时的初始软件状态列表 */
  createInitialSnapshots(): SoftwareStatusSnapshot[] {
    return this.getSoftwareList().map((s) => s.createInitialSnapshot());
  }

  /** 受控并发采集本适配器下所有预置软件的状态（避免单连接瞬时并发过多触发 sshd MaxSessions 限制） */
  async inspectAllSoftware(ctx: HostExecutionContext): Promise<SoftwareStatusSnapshot[]> {
    const list = this.getSoftwareList();
    const results = Array.from<SoftwareStatusSnapshot>({ length: list.length });
    let cursor = 0;
    const concurrency = Math.min(2, list.length);

    const worker = async () => {
      while (cursor < list.length) {
        const idx = cursor;
        cursor += 1;
        const software = list[idx];
        if (software) {
          results[idx] = await software.inspect(ctx);
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return results;
  }
}
