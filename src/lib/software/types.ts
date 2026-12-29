export type SystemAdapterId = "debian" | "openwrt" | "alpine" | "rhel";

export type SoftwareInstallMethod = "apt" | "binary" | "script";

export type SoftwareCategory = "web" | "network" | "security" | "utility";

export type SoftwareServiceActiveState = "active" | "inactive" | "failed" | "none";

export type SoftwareServiceEnabledState = "enabled" | "disabled" | "static" | "none";

export type SoftwareServiceStatus = {
  /** 关联的服务单元名（如 nginx.service / ddns-go.service / wg-quick@wg0.service） */
  unit?: string;
  active: SoftwareServiceActiveState;
  enabled: SoftwareServiceEnabledState;
};

export type SoftwareMetadata = {
  /** 适配器内唯一软件标识，例如 nginx / ddns-go / wireguard / fail2ban */
  id: string;
  /** 展示名称 */
  name: string;
  /** 简要说明 */
  description: string;
  /** 软件分类 */
  category: SoftwareCategory;
  /** 底层安装与维护方式 */
  installMethod: SoftwareInstallMethod;
  /** 默认关联的 systemd 服务单元名（可选） */
  serviceName?: string;
  /** 项目主页或文档链接（可选） */
  homepage?: string;
};

export type SoftwareDetailGroup = "basic" | "runtime" | "config";

export type SoftwareDetailField = {
  /** 键名，例如「二进制路径」「活跃隧道接口」「监听端口」 */
  label: string;
  /** 键值 */
  value: string;
  /** 是否使用等宽字体展示 */
  mono?: boolean;
  /** 信息分组，用于在详情弹窗中归类展示 */
  group?: SoftwareDetailGroup;
};

export type SoftwareWebPreview = {
  /** 按钮文案，默认「Web 面板」 */
  label?: string;
  /** 目标服务监听端口（远端主机本机端口，如 ddns-go 默认 9876） */
  port: number;
  /** 协议，默认 http */
  scheme?: "http" | "https";
  /** 初始路径，默认 "/" */
  path?: string;
  /**
   * 服务在远端主机上的真实绑定地址（如 `127.0.0.1` / `192.168.10.20`）。
   * 省略或全网卡写法表示监听所有地址，内网代理据此决定隧道目的地址。
   */
  bindHost?: string;
};

/**
 * 软件包专属额外操作统一注册模型：
 * 任意系统适配器下的任意受管软件均可通过 ManagedSoftware.getExtraActions() 注册扩展动作，
 * 前端 More 菜单自动按统一协议渲染与分发，无需针对具体软件硬编码。
 */
export type SoftwareExtraAction =
  | {
      /** 软件内唯一动作标识（如 web-panel） */
      id: string;
      /** More 菜单中显示的按钮文案 */
      label: string;
      /** 动作类型：通过 Node 后端同域转发打开 Web 管理面板 */
      kind: "web-preview";
      tone?: "default" | "primary" | "danger";
      preview: SoftwareWebPreview;
    }
  | {
      /** 软件内唯一动作标识（如 fail2ban-panel） */
      id: string;
      /** More 菜单中显示的按钮文案 */
      label: string;
      /** 动作类型：打开控制台原生液态玻璃管理弹窗 */
      kind: "native-panel";
      panelId: "fail2ban";
      tone?: "default" | "primary" | "danger";
    }
  | {
      /** 软件内唯一动作标识（如 nginx-test / nginx-reload / wg-show） */
      id: string;
      /** More 菜单中显示的按钮文案 */
      label: string;
      /** 动作类型：在后端任务流窗口中执行该软件实现的专属命令 */
      kind: "command";
      commandHint?: string;
      tone?: "default" | "primary" | "danger";
      confirmMessage?: string;
    };

export type SoftwareStatusSnapshot = {
  id: string;
  name: string;
  description: string;
  category: SoftwareCategory;
  installMethod: SoftwareInstallMethod;
  homepage?: string;
  /** 是否已安装 */
  installed: boolean;
  /** 是否处于安装未完成/配置异常的中间态（例如 dpkg half-configured / half-installed） */
  installBroken?: boolean;
  /** 异常安装态原始说明（如 install ok half-configured） */
  installStateDetail?: string;
  /** 是否已向远端主机实际探测过（未刷新前为 false） */
  inspected: boolean;
  /** 当前已安装版本 */
  installedVersion?: string;
  /** 远端源/上游最新发布版本 */
  latestVersion?: string;
  /** 是否存在可用升级 */
  upgradable: boolean;
  /** 后台服务运行与自启状态 */
  service: SoftwareServiceStatus;
  /** 针对每款软件适配的结构化键值元数据与运行状态（在详情弹窗展示） */
  details?: SoftwareDetailField[];
  /** 可选 Web 管理面板预览信息（向后兼容旧缓存；新逻辑统一收敛至 extraActions） */
  webPreview?: SoftwareWebPreview;
  /** 该软件通过统一注册机制声明的专属额外操作（在 More 菜单内展示） */
  extraActions?: SoftwareExtraAction[];
  /** 本条状态最近一次采集时间（ISO） */
  checkedAt?: string;
  /** 探测失败时的错误信息 */
  error?: string;
};

export type SoftwareActionKind =
  | "install"
  | "reinstall"
  | "upgrade"
  | "uninstall"
  | "svc-start"
  | "svc-stop"
  | "svc-restart"
  | "svc-enable"
  | "svc-disable";

export type SystemActionCategory = "source" | "upgrade" | "cleanup" | "repair";

export type SystemActionMeta = {
  id: string;
  label: string;
  commandHint: string;
  description?: string;
  category?: SystemActionCategory;
  destructive?: boolean;
};

export type SystemUpgradablePackage = {
  name: string;
  currentVersion: string;
  newVersion: string;
  arch?: string;
  repo?: string;
};

export type SystemAdapterMeta = {
  id: SystemAdapterId;
  label: string;
  description: string;
  supported: boolean;
  detected?: boolean;
  systemActions: SystemActionMeta[];
  software: SoftwareMetadata[];
};

export type SystemAdapterVerification = {
  ok: boolean;
  adapterId: SystemAdapterId;
  osName?: string;
  arch?: string;
  canElevate: boolean;
  message: string;
  verifiedAt: string;
};

/**
 * 后端统一维护并缓存的主机软件状态快照（在多浏览器/多标签页间保持完全一致）。
 */
export type HostSoftwareState = {
  hostId: string;
  adapterId?: SystemAdapterId;
  verified: boolean;
  verification?: SystemAdapterVerification;
  /** 后端当前是否正在向目标主机执行刷新任务 */
  refreshing: boolean;
  /** 最近一次成功完成刷新的时间（ISO） */
  lastRefreshedAt?: string;
  /** 最近一次刷新失败的错误摘要 */
  lastError?: string;
  /** 后端暂存的各预置软件状态列表 */
  software: SoftwareStatusSnapshot[];
  /** 后端暂存的整机可更新系统软件包列表 */
  systemUpgradable: SystemUpgradablePackage[];
  updatedAt: string;
};

export type CommandExecResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
};

export type StreamActionResult = {
  ok: boolean;
  exitCode: number | null;
};

/**
 * 传递给各系统适配器与软件单元的统一执行上下文，解耦底层 SSH 传输实现，方便测试与扩展。
 */
export interface HostExecutionContext {
  readonly hostId: string;
  runCommand(command: string): Promise<CommandExecResult>;
  streamCommand(
    command: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult>;
}
