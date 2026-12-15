import { ManagedSoftware, type SoftwareStatusProbeResult } from "../../../base";
import type {
  HostExecutionContext,
  SoftwareDetailField,
  SoftwareMetadata,
  SoftwareWebPreview,
  StreamActionResult,
} from "../../../types";
import {
  compareVersions,
  formatBytes,
  normalizeVersion,
  querySystemdRuntimeMeta,
  querySystemdUnit,
  runAsRootScript,
} from "../helpers";

const MIHOMO_REPO = "MetaCubeX/mihomo";
const GITHUB_LATEST_API = `https://api.github.com/repos/${MIHOMO_REPO}/releases/latest`;
const ZASHBOARD_LATEST_ZIP =
  "https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip";
const LATEST_CACHE_TTL_MS = 10 * 60 * 1000;

let cachedLatest: { version: string; fetchedAt: number } | null = null;

/** 从 `mihomo -v` 输出中解析版本号（如 `Mihomo Meta v1.19.2 linux amd64`） */
export function parseMihomoVersion(raw: string): string | undefined {
  const match = /\bv?(\d+\.\d+\.\d+(?:-[a-z0-9.]+)?)\b/i.exec(raw);
  return match ? normalizeVersion(match[1]) : undefined;
}

/** 将 `uname -m` 映射为 Mihomo GitHub Release 二进制架构标识 */
export function mapUnameToMihomoArch(unameM: string): string | null {
  const m = unameM.trim().toLowerCase();
  if (m === "x86_64" || m === "amd64") return "amd64-compatible";
  if (m === "aarch64" || m === "arm64") return "arm64";
  if (m.startsWith("armv7")) return "armv7";
  if (m === "i386" || m === "i686") return "386";
  return null;
}

async function fetchLatestFromServer(): Promise<string | undefined> {
  if (cachedLatest && Date.now() - cachedLatest.fetchedAt < LATEST_CACHE_TTL_MS) {
    return cachedLatest.version;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(GITHUB_LATEST_API, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "home-network-console",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return undefined;
    const data = (await res.json()) as { tag_name?: string };
    const ver = normalizeVersion(data.tag_name);
    if (ver) {
      cachedLatest = { version: ver, fetchedAt: Date.now() };
      return ver;
    }
  } catch {
    // 服务端网络无法直连 GitHub 时由远端主机兜底探测
  }
  return undefined;
}

/**
 * Mihomo (Clash Meta) 软件实现（独立二进制 + 本地可视化面板）：
 * - 版本来源：GitHub Releases (MetaCubeX/mihomo)
 * - 安装位置：/usr/local/bin/mihomo，工作目录 /etc/mihomo，内置面板目录 /etc/mihomo/ui
 * - 服务托管：systemd `mihomo.service`（赋予 CAP_NET_ADMIN / CAP_NET_BIND_SERVICE）
 */
export class MihomoSoftware extends ManagedSoftware {
  readonly meta: SoftwareMetadata = {
    id: "mihomo",
    name: "Mihomo (Clash)",
    description: "高性能透明代理核心（Clash Meta），支持 TUN 透明接管、内置 DNS 与可视化面板",
    category: "network",
    installMethod: "binary",
    serviceName: "mihomo.service",
    homepage: "https://github.com/MetaCubeX/mihomo",
  };

  async getLatestVersion(ctx: HostExecutionContext): Promise<string | undefined> {
    const fromServer = await fetchLatestFromServer();
    if (fromServer) return fromServer;

    const cmd = `curl -fsSL --max-time 6 "${GITHUB_LATEST_API}" 2>/dev/null | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | head -n1`;
    const res = await ctx.runCommand(cmd);
    const ver = normalizeVersion(res.stdout);
    if (ver) {
      cachedLatest = { version: ver, fetchedAt: Date.now() };
    }
    return ver;
  }

  async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const probeScript = [
      'BIN_PATH=""',
      'for p in "$(command -v mihomo 2>/dev/null)" /usr/local/bin/mihomo /usr/bin/mihomo; do',
      '  if [ -n "$p" ] && [ -x "$p" ]; then BIN_PATH="$p"; break; fi',
      "done",
      'echo "BIN_PATH=$BIN_PATH"',
      'if [ -n "$BIN_PATH" ]; then',
      '  echo "VER_OUT=$("$BIN_PATH" -v 2>&1 | head -n1)"',
      "fi",
      'if [ -f /etc/mihomo/ui/index.html ]; then echo "UI_OK=1"; else echo "UI_OK=0"; fi',
      "if [ -f /etc/mihomo/config.yaml ]; then",
      '  echo "CONF_OK=1"',
      '  CTRL=$(grep -E "^[[:space:]]*external-controller:" /etc/mihomo/config.yaml 2>/dev/null | head -n1 | sed -E "s/^[^:]+:[[:space:]]*//; s/[\x27\\"]//g")',
      '  echo "CTRL=$CTRL"',
      "else",
      '  echo "CONF_OK=0"',
      "fi",
    ].join("\n");

    const [probeRes, service, latestVersion, runtimeMeta] = await Promise.all([
      ctx.runCommand(probeScript),
      querySystemdUnit(ctx, "mihomo.service"),
      this.getLatestVersion(ctx),
      querySystemdRuntimeMeta(ctx, "mihomo.service"),
    ]);

    let binPath: string | undefined;
    let verRaw = "";
    let uiOk = false;
    let confOk = false;
    let controller = "";
    for (const line of probeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("BIN_PATH=")) binPath = line.slice(9).trim() || undefined;
      else if (line.startsWith("VER_OUT=")) verRaw = line.slice(8).trim();
      else if (line === "UI_OK=1") uiOk = true;
      else if (line === "CONF_OK=1") confOk = true;
      else if (line.startsWith("CTRL=")) controller = line.slice(5).trim();
    }

    const installedVersion = parseMihomoVersion(verRaw);
    const installed = Boolean(binPath || service.unit);
    const upgradable = Boolean(
      installed &&
      installedVersion &&
      latestVersion &&
      compareVersions(latestVersion, installedVersion) > 0,
    );

    const details: SoftwareDetailField[] = [];
    let webPreview: SoftwareWebPreview | undefined;

    if (installed) {
      if (binPath) {
        details.push({ label: "二进制路径", value: binPath, mono: true, group: "config" });
      }
      details.push({
        label: "配置文件",
        value: confOk ? "/etc/mihomo/config.yaml" : "尚未下发（请前往「透明代理」下发）",
        mono: confOk,
        group: "config",
      });
      details.push({
        label: "本地可视化面板",
        value: uiOk ? "/etc/mihomo/ui (已就绪)" : "未部署",
        mono: uiOk,
        group: "config",
      });
      if (controller) {
        details.push({
          label: "External Controller",
          value: controller,
          mono: true,
          group: "config",
        });
      }
      if (runtimeMeta.mainPid) {
        details.push({
          label: "主进程 PID",
          value: runtimeMeta.mainPid,
          mono: true,
          group: "runtime",
        });
      }
      if (runtimeMeta.memoryBytes !== undefined) {
        details.push({
          label: "内存占用",
          value: formatBytes(runtimeMeta.memoryBytes),
          mono: true,
          group: "runtime",
        });
      }
      if (runtimeMeta.unitFilePath) {
        details.push({
          label: "服务单元文件",
          value: runtimeMeta.unitFilePath,
          mono: true,
          group: "config",
        });
      }

      if (uiOk) {
        const portMatch = /:(\d+)$/.exec(controller || ":9090");
        const port = portMatch ? Number(portMatch[1]) : 9090;
        if (Number.isFinite(port) && port >= 1 && port <= 65535) {
          webPreview = {
            label: "Web 面板",
            port,
            scheme: "http",
            path: "/ui/",
          };
        }
      }
    }

    return {
      installed,
      installedVersion,
      latestVersion,
      upgradable,
      service,
      details,
      webPreview,
    };
  }

  private async resolveTargetRelease(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
  ): Promise<{ version: string; arch: string; url: string }> {
    const [latestVersion, archRes] = await Promise.all([
      this.getLatestVersion(ctx),
      ctx.runCommand("uname -m"),
    ]);

    if (!latestVersion) {
      throw new Error("无法获取 Mihomo 最新版本（GitHub Releases API 不可达）。");
    }

    const arch = mapUnameToMihomoArch(archRes.stdout);
    if (!arch) {
      throw new Error(`暂不支持该主机 CPU 架构: ${archRes.stdout.trim() || "unknown"}`);
    }

    const url = `https://github.com/${MIHOMO_REPO}/releases/download/v${latestVersion}/mihomo-linux-${arch}-v${latestVersion}.gz`;
    onChunk(`[mihomo] 目标版本: v${latestVersion} (${arch})\n[mihomo] 下载地址: ${url}\n`);
    return { version: latestVersion, arch, url };
  }

  async install(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const { url } = await this.resolveTargetRelease(ctx, onChunk);
    const script = [
      "set -eu",
      "TMP_DIR=$(mktemp -d)",
      'trap "rm -rf \\"$TMP_DIR\\"" EXIT',
      "mkdir -p /etc/mihomo /etc/mihomo/providers /etc/mihomo/ui",
      `echo "[mihomo] Downloading ${url} ..."`,
      `curl -fSL --retry 2 "${url}" -o "$TMP_DIR/mihomo.gz"`,
      'gzip -dc "$TMP_DIR/mihomo.gz" > "$TMP_DIR/mihomo"',
      "systemctl stop mihomo.service 2>/dev/null || true",
      'install -m 0755 "$TMP_DIR/mihomo" /usr/local/bin/mihomo',
      "/usr/local/bin/mihomo -v",
      'echo "[ui] 下载 Zashboard 可视化面板..."',
      "if ! command -v unzip >/dev/null 2>&1; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unzip >/dev/null 2>&1 || true; fi",
      `curl -fSL --retry 2 "${ZASHBOARD_LATEST_ZIP}" -o "$TMP_DIR/ui.zip"`,
      'unzip -qo "$TMP_DIR/ui.zip" -d "$TMP_DIR/ui-dist"',
      "rm -rf /etc/mihomo/ui && mkdir -p /etc/mihomo/ui",
      'if [ -d "$TMP_DIR/ui-dist/dist" ]; then cp -a "$TMP_DIR/ui-dist/dist/." /etc/mihomo/ui/; else cp -a "$TMP_DIR/ui-dist/." /etc/mihomo/ui/; fi',
      "cat > /etc/systemd/system/mihomo.service <<'EOF'",
      "[Unit]",
      "Description=Mihomo (Clash Meta) Transparent Proxy Service",
      "After=network-online.target nss-lookup.target",
      "Wants=network-online.target",
      "",
      "[Service]",
      "Type=simple",
      "LimitNPROC=500",
      "LimitNOFILE=1000000",
      "CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_SYS_TIME CAP_SYS_PTRACE CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE",
      "AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_SYS_TIME CAP_SYS_PTRACE CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE",
      "ExecStart=/usr/local/bin/mihomo -d /etc/mihomo",
      "ExecReload=/bin/kill -HUP $MAINPID",
      "Restart=on-failure",
      "RestartSec=3s",
      "",
      "[Install]",
      "WantedBy=multi-user.target",
      "EOF",
      "systemctl daemon-reload",
      "systemctl enable mihomo.service",
      "if [ -f /etc/mihomo/config.yaml ]; then systemctl restart mihomo.service || true; fi",
      'echo "[done] Mihomo 核心、可视化面板与 systemd 服务已安装完成"',
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  async upgrade(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const { url } = await this.resolveTargetRelease(ctx, onChunk);
    const script = [
      "set -eu",
      "TMP_DIR=$(mktemp -d)",
      'trap "rm -rf \\"$TMP_DIR\\"" EXIT',
      `echo "[mihomo] Downloading ${url} ..."`,
      `curl -fSL --retry 2 "${url}" -o "$TMP_DIR/mihomo.gz"`,
      'gzip -dc "$TMP_DIR/mihomo.gz" > "$TMP_DIR/mihomo"',
      "WAS_ACTIVE=0",
      "if systemctl is-active --quiet mihomo.service 2>/dev/null; then WAS_ACTIVE=1; systemctl stop mihomo.service; fi",
      'install -m 0755 "$TMP_DIR/mihomo" /usr/local/bin/mihomo',
      "/usr/local/bin/mihomo -v",
      'echo "[ui] 更新 Zashboard 可视化面板..."',
      `if command -v unzip >/dev/null 2>&1 && curl -fSL --retry 2 "${ZASHBOARD_LATEST_ZIP}" -o "$TMP_DIR/ui.zip"; then`,
      '  unzip -qo "$TMP_DIR/ui.zip" -d "$TMP_DIR/ui-dist"',
      "  rm -rf /etc/mihomo/ui && mkdir -p /etc/mihomo/ui",
      '  if [ -d "$TMP_DIR/ui-dist/dist" ]; then cp -a "$TMP_DIR/ui-dist/dist/." /etc/mihomo/ui/; else cp -a "$TMP_DIR/ui-dist/." /etc/mihomo/ui/; fi',
      "fi",
      'if [ "$WAS_ACTIVE" = "1" ]; then systemctl start mihomo.service; fi',
      "systemctl status mihomo.service --no-pager -n 8 || true",
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  async uninstall(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    onChunk("$ 卸载 Mihomo 服务、面板与二进制文件（保留 /etc/mihomo/config.yaml 配置备份）\n");
    const script = [
      "set -eu",
      "systemctl stop mihomo.service 2>/dev/null || true",
      "systemctl disable mihomo.service 2>/dev/null || true",
      "rm -f /etc/systemd/system/mihomo.service",
      "systemctl daemon-reload 2>/dev/null || true",
      "rm -f /usr/local/bin/mihomo",
      "rm -rf /etc/mihomo/ui",
      'echo "mihomo uninstalled."',
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }
}
