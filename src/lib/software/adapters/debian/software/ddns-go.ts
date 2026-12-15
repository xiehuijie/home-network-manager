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

const DDNS_GO_REPO = "jeessy2/ddns-go";
const GITHUB_LATEST_API = `https://api.github.com/repos/${DDNS_GO_REPO}/releases/latest`;
const LATEST_CACHE_TTL_MS = 10 * 60 * 1000;

let cachedLatest: { version: string; fetchedAt: number } | null = null;

/** 从 `ddns-go -v` 输出中解析版本号（如 `v6.9.1` / `ddns-go version 6.9.1`） */
export function parseDdnsGoVersion(raw: string): string | undefined {
  const match = /\bv?(\d+\.\d+\.\d+(?:-[a-z0-9.]+)?)\b/i.exec(raw);
  return match ? normalizeVersion(match[1]) : undefined;
}

/** 将 `uname -m` 映射为 ddns-go GitHub Release 压缩包架构标识 */
export function mapUnameToDdnsGoArch(unameM: string): string | null {
  const m = unameM.trim().toLowerCase();
  if (m === "x86_64" || m === "amd64") return "x86_64";
  if (m === "aarch64" || m === "arm64") return "arm64";
  if (m.startsWith("armv7")) return "armv7";
  if (m.startsWith("armv6")) return "armv6";
  if (m === "i386" || m === "i686") return "i386";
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
 * DDNS-Go 软件实现（非 APT 二进制发布模式）：
 * - 版本来源：GitHub Releases (jeessy2/ddns-go)
 * - 安装位置：/usr/local/bin/ddns-go，同时兼容探测已有的 ddns-go.service ExecStart 路径
 * - 服务托管：通过 `ddns-go -s install / uninstall` 与 systemd 管理
 */
export class DdnsGoSoftware extends ManagedSoftware {
  readonly meta: SoftwareMetadata = {
    id: "ddns-go",
    name: "DDNS-Go",
    description: "轻量级动态域名解析服务，支持多云厂商 DNS 与 IPv4/IPv6 自动同步",
    category: "network",
    installMethod: "binary",
    serviceName: "ddns-go.service",
    homepage: "https://github.com/jeessy2/ddns-go",
  };

  async getLatestVersion(ctx: HostExecutionContext): Promise<string | undefined> {
    const fromServer = await fetchLatestFromServer();
    if (fromServer) return fromServer;

    // 兜底：通过远端主机查询 GitHub Releases API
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
      'for p in "$(command -v ddns-go 2>/dev/null)" /usr/local/bin/ddns-go /usr/bin/ddns-go /opt/ddns-go/ddns-go; do',
      '  if [ -n "$p" ] && [ -x "$p" ]; then BIN_PATH="$p"; break; fi',
      "done",
      'if [ -z "$BIN_PATH" ] && command -v systemctl >/dev/null 2>&1; then',
      "  EXEC_LINE=$(systemctl show -p ExecStart --value ddns-go.service 2>/dev/null | head -n1)",
      "  CAND_PATH=$(printf '%s' \"$EXEC_LINE\" | sed -n 's/.*path=\\([^ ;]*\\).*/\\1/p')",
      '  if [ -n "$CAND_PATH" ] && [ -x "$CAND_PATH" ]; then BIN_PATH="$CAND_PATH"; fi',
      "fi",
      'echo "BIN_PATH=$BIN_PATH"',
      'if [ -n "$BIN_PATH" ]; then',
      '  VER_OUT=$("$BIN_PATH" -v 2>&1 | head -n2)',
      '  echo "VER_OUT=$VER_OUT"',
      "fi",
    ].join("\n");

    const [probeRes, service, latestVersion, runtimeMeta] = await Promise.all([
      ctx.runCommand(probeScript),
      querySystemdUnit(ctx, "ddns-go.service"),
      this.getLatestVersion(ctx),
      querySystemdRuntimeMeta(ctx, "ddns-go.service"),
    ]);

    let binPath: string | undefined;
    let verRaw = "";
    for (const line of probeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("BIN_PATH=")) {
        binPath = line.slice(9).trim() || undefined;
      } else if (line.startsWith("VER_OUT=")) {
        verRaw += `${line.slice(8)} `;
      }
    }

    const installedVersion = parseDdnsGoVersion(verRaw);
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
      const execRaw = runtimeMeta.execStart ?? "";
      const listenMatch = /-l\s+([^\s;]+)/.exec(execRaw);
      const configMatch = /-c\s+([^\s;]+)/.exec(execRaw);
      const intervalMatch = /-f\s+(\d+)/.exec(execRaw);
      const noWeb = /(?:^|\s)-noweb(?:\s|$|;)/.test(execRaw);

      if (!noWeb) {
        const rawListen = listenMatch?.[1] ?? ":9876";
        const portMatch = /:(\d+)$/.exec(rawListen);
        const port = portMatch ? Number(portMatch[1]) : 9876;
        if (Number.isFinite(port) && port >= 1 && port <= 65535) {
          webPreview = {
            label: "Web 面板",
            port,
            scheme: "http",
            path: "/",
          };
        }
      }

      details.push({
        label: "Web 管理监听地址",
        value: listenMatch?.[1] ?? ":9876 (默认)",
        mono: true,
        group: "config",
      });
      if (configMatch?.[1]) {
        details.push({ label: "配置文件路径", value: configMatch[1], mono: true, group: "config" });
      }
      if (intervalMatch?.[1]) {
        details.push({
          label: "同步检测间隔",
          value: `${intervalMatch[1]} 秒`,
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
      if (runtimeMeta.activeSince) {
        details.push({ label: "启动时间", value: runtimeMeta.activeSince, group: "runtime" });
      }
      if (runtimeMeta.unitFilePath) {
        details.push({
          label: "服务单元文件",
          value: runtimeMeta.unitFilePath,
          mono: true,
          group: "config",
        });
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
      throw new Error("无法获取 ddns-go 最新版本（GitHub Releases API 不可达）。");
    }

    const arch = mapUnameToDdnsGoArch(archRes.stdout);
    if (!arch) {
      throw new Error(`暂不支持该主机 CPU 架构: ${archRes.stdout.trim() || "unknown"}`);
    }

    const url = `https://github.com/${DDNS_GO_REPO}/releases/download/v${latestVersion}/ddns-go_${latestVersion}_linux_${arch}.tar.gz`;
    onChunk(`[ddns-go] 目标版本: v${latestVersion} (${arch})\n[ddns-go] 下载地址: ${url}\n`);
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
      `echo "Downloading ${url} ..."`,
      `curl -fSL "${url}" -o "$TMP_DIR/ddns-go.tar.gz"`,
      'tar -xzf "$TMP_DIR/ddns-go.tar.gz" -C "$TMP_DIR"',
      'install -m 0755 "$TMP_DIR/ddns-go" /usr/local/bin/ddns-go',
      "/usr/local/bin/ddns-go -v",
      "if systemctl list-unit-files ddns-go.service --no-legend 2>/dev/null | grep -q ddns-go.service; then",
      "  systemctl restart ddns-go.service",
      "else",
      "  /usr/local/bin/ddns-go -s install",
      "fi",
      "systemctl status ddns-go.service --no-pager -n 8 || true",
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
      `echo "Downloading ${url} ..."`,
      `curl -fSL "${url}" -o "$TMP_DIR/ddns-go.tar.gz"`,
      'tar -xzf "$TMP_DIR/ddns-go.tar.gz" -C "$TMP_DIR"',
      'TARGET_BIN="/usr/local/bin/ddns-go"',
      "EXEC_LINE=$(systemctl show -p ExecStart --value ddns-go.service 2>/dev/null | head -n1 || true)",
      "CAND_PATH=$(printf '%s' \"$EXEC_LINE\" | sed -n 's/.*path=\\([^ ;]*\\).*/\\1/p')",
      'if [ -n "$CAND_PATH" ] && [ -f "$CAND_PATH" ]; then TARGET_BIN="$CAND_PATH"; fi',
      'echo "Updating binary at $TARGET_BIN ..."',
      "WAS_ACTIVE=0",
      "if systemctl is-active --quiet ddns-go.service 2>/dev/null; then WAS_ACTIVE=1; systemctl stop ddns-go.service; fi",
      'install -m 0755 "$TMP_DIR/ddns-go" "$TARGET_BIN"',
      '"$TARGET_BIN" -v',
      'if [ "$WAS_ACTIVE" = "1" ]; then systemctl start ddns-go.service; fi',
      "systemctl status ddns-go.service --no-pager -n 8 || true",
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  async uninstall(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    onChunk("$ 卸载 ddns-go 服务与二进制文件\n");
    const script = [
      "set -eu",
      'TARGET_BIN=""',
      'for p in /usr/local/bin/ddns-go /usr/bin/ddns-go "$(command -v ddns-go 2>/dev/null)"; do',
      '  if [ -n "$p" ] && [ -x "$p" ]; then TARGET_BIN="$p"; break; fi',
      "done",
      'if [ -n "$TARGET_BIN" ]; then "$TARGET_BIN" -s uninstall || true; fi',
      "systemctl stop ddns-go.service 2>/dev/null || true",
      "systemctl disable ddns-go.service 2>/dev/null || true",
      "rm -f /etc/systemd/system/ddns-go.service",
      "systemctl daemon-reload 2>/dev/null || true",
      'if [ -n "$TARGET_BIN" ]; then rm -f "$TARGET_BIN"; fi',
      'echo "ddns-go uninstalled."',
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }
}
