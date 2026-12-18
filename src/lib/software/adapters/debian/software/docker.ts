import {
  fetchGitHubLatestReleaseVersion,
  getGitHubAccessSettings,
  resolveGitHubUrl,
} from "../../../../github/access";
import { sshExecutor } from "../../../../ssh/executor";
import { type EffectiveHostProxy, getEffectiveHostProxy } from "../../../../ssh/proxy-hook";
import { getSshHostRecord } from "../../../../ssh/store";

import { ManagedSoftware, type SoftwareStatusProbeResult } from "../../../base";
import type {
  HostExecutionContext,
  SoftwareDetailField,
  SoftwareExtraAction,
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

const MOBY_REPO = "moby/moby";
const OFFICIAL_GET_DOCKER_URL = "https://get.docker.com";
const RAW_GET_DOCKER_GITHUB_URL =
  "https://raw.githubusercontent.com/docker/docker-install/master/install.sh";

export const DPANEL_CONTAINER_NAME = "hnc-dpanel";
export const DPANEL_DATA_DIR = "/opt/hnc-dpanel";
export const DPANEL_DEFAULT_PORT = 8807;
export const DPANEL_FALLBACK_PORT = 18807;
export const DPANEL_IMAGE_DOCKERHUB = "dpanel/dpanel:lite";
export const DPANEL_IMAGE_ALIYUN = "registry.cn-hangzhou.aliyuncs.com/dpanel/dpanel:lite";

const DOCKER_PROXY_DROPIN_DIR = "/etc/systemd/system/docker.service.d";
const DOCKER_PROXY_DROPIN_FILE = `${DOCKER_PROXY_DROPIN_DIR}/99-hnc-proxy.conf`;
const DOCKER_ADDED_USERS_FILE = "/etc/docker/.hnc-added-users";
const RESIDUAL_DATA_DETAIL_LABEL = "残留数据目录";

const DOCKER_APT_PACKAGES = [
  "docker-ce",
  "docker-ce-cli",
  "containerd.io",
  "docker-buildx-plugin",
  "docker-compose-plugin",
] as const;

const DOCKER_PURGE_PACKAGES = [...DOCKER_APT_PACKAGES, "docker-ce-rootless-extras"] as const;

/**
 * 从 `docker --version` 或 Debian APT Epoch 版本字符串中提取纯净语义化版本号。
 * 示例：
 * - `Docker version 28.1.1, build 4eba377` -> `28.1.1`
 * - `5:29.1.5-1~debian.13~trixie` -> `29.1.5`
 * - `docker-v29.2.0` -> `29.2.0`
 */
export function extractDockerSemver(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "(none)" || trimmed === "none") return undefined;
  const match = /(?:\b\d+:)?(?:docker-)?v?(\d+\.\d+\.\d+(?:-[a-z][a-z0-9.]*)?)/i.exec(trimmed);
  return match ? normalizeVersion(match[1]) : undefined;
}

/** 解析 `docker port <name> 8080/tcp` 输出（如 `0.0.0.0:8807` / `[::]:8807`）提取宿主机端口 */
export function parseDockerMappedPort(raw: string | undefined | null): number | undefined {
  if (!raw) return undefined;
  for (const line of raw.split(/\r?\n/)) {
    const match = /:(\d+)\s*$/.exec(line.trim());
    if (match) {
      const port = Number(match[1]);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) {
        return port;
      }
    }
  }
  return undefined;
}

function sanitizeSystemdEnvValue(value: string): string {
  return value.replace(/["\\\r\n\0]/g, "").trim();
}

function resolveSafeSshUsername(hostId: string): string {
  const username = getSshHostRecord(hostId)?.username?.trim() ?? "";
  if (!username || username === "root") return "";
  return /^[a-z_][a-z0-9_-]{0,31}\$?$/i.test(username) ? username : "";
}

function resolveHostProxy(hostId: string): EffectiveHostProxy | null {
  return getEffectiveHostProxy(getSshHostRecord(hostId)?.proxy);
}

/**
 * 构造 `dockerd` systemd 代理 drop-in 同步脚本片段（仅管理 `99-hnc-proxy.conf`，绝不覆盖用户手工配置）。
 */
export function buildDockerDaemonProxySyncScript(
  proxy: EffectiveHostProxy | null,
  options: { restartIfActive?: boolean } = {},
): string {
  const lines: string[] = [];
  if (proxy) {
    const safeUrl = sanitizeSystemdEnvValue(proxy.url);
    const safeNoProxy = sanitizeSystemdEnvValue(proxy.noProxy);
    lines.push(
      `echo "[docker-proxy] 同步主机代理至 ${DOCKER_PROXY_DROPIN_FILE} (${safeUrl})"`,
      `mkdir -p ${DOCKER_PROXY_DROPIN_DIR}`,
      `cat > ${DOCKER_PROXY_DROPIN_FILE} <<'HNC_DOCKER_PROXY_EOF'`,
      "# Managed by Home Network Console — Host SSH Proxy Sync",
      "[Service]",
      `Environment="HTTP_PROXY=${safeUrl}"`,
      `Environment="HTTPS_PROXY=${safeUrl}"`,
      `Environment="NO_PROXY=${safeNoProxy}"`,
      "HNC_DOCKER_PROXY_EOF",
      "systemctl daemon-reload 2>/dev/null || true",
    );
  } else {
    lines.push(
      `if [ -f ${DOCKER_PROXY_DROPIN_FILE} ]; then`,
      `  echo "[docker-proxy] 主机未启用代理，移除 ${DOCKER_PROXY_DROPIN_FILE}"`,
      `  rm -f ${DOCKER_PROXY_DROPIN_FILE}`,
      `  rmdir --ignore-fail-on-non-empty ${DOCKER_PROXY_DROPIN_DIR} 2>/dev/null || true`,
      "  systemctl daemon-reload 2>/dev/null || true",
      "fi",
    );
  }

  if (options.restartIfActive) {
    lines.push(
      "if systemctl is-active --quiet docker.service 2>/dev/null; then",
      '  echo "[docker-proxy] 重启 docker.service 使守护进程代理配置生效..."',
      "  systemctl restart docker.service",
      buildMihomoForwardGuardSnippet(),
      `  docker start ${DPANEL_CONTAINER_NAME} >/dev/null 2>&1 || true`,
      "fi",
    );
  }

  return lines.join("\n");
}

/**
 * 当同机运行 Mihomo TUN 透明代理网关时，确保 Docker 启动写入的 `FORWARD DROP` 策略不会阻断局域网透明转发。
 */
function buildMihomoForwardGuardSnippet(): string {
  return [
    "if command -v iptables >/dev/null 2>&1 && ip link show Mihomo >/dev/null 2>&1; then",
    "  iptables -C DOCKER-USER -i Mihomo -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER -i Mihomo -j ACCEPT 2>/dev/null || true",
    "  iptables -C DOCKER-USER -o Mihomo -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER -o Mihomo -j ACCEPT 2>/dev/null || true",
    "fi",
  ].join("\n");
}

/**
 * 构造 DPanel Lite 中文管理面板的幂等部署 / 升级脚本片段。
 */
export function buildDeployDpanelScript(options: {
  hasProxy: boolean;
  recreateOnlyIfChanged?: boolean;
}): string {
  const primaryImage = options.hasProxy ? DPANEL_IMAGE_DOCKERHUB : DPANEL_IMAGE_ALIYUN;
  const fallbackImage = options.hasProxy ? DPANEL_IMAGE_ALIYUN : DPANEL_IMAGE_DOCKERHUB;

  return [
    'echo "[dpanel] 开始拉取中文可视化管理面板镜像 (DPanel Lite)..."',
    `DPANEL_IMG="${primaryImage}"`,
    `if ! docker pull "$DPANEL_IMG"; then`,
    `  echo "[dpanel] 主源拉取失败，切换备用镜像源: ${fallbackImage}"`,
    `  DPANEL_IMG="${fallbackImage}"`,
    `  docker pull "$DPANEL_IMG"`,
    "fi",
    `EXISTING_PORT=$(docker port ${DPANEL_CONTAINER_NAME} 8080/tcp 2>/dev/null | head -n1 | sed -n 's/.*:\\([0-9][0-9]*\\)$/\\1/p')`,
    'if [ -n "$EXISTING_PORT" ]; then',
    '  PANEL_PORT="$EXISTING_PORT"',
    `elif ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq ':${DPANEL_DEFAULT_PORT}$'; then`,
    `  PANEL_PORT="${DPANEL_FALLBACK_PORT}"`,
    `  echo "[dpanel] 端口 ${DPANEL_DEFAULT_PORT} 已被占用，自动切换至 ${DPANEL_FALLBACK_PORT}"`,
    "else",
    `  PANEL_PORT="${DPANEL_DEFAULT_PORT}"`,
    "fi",
    `mkdir -p ${DPANEL_DATA_DIR}`,
    `OLD_IMG_ID=$(docker inspect -f '{{.Image}}' ${DPANEL_CONTAINER_NAME} 2>/dev/null || true)`,
    `NEW_IMG_ID=$(docker image inspect -f '{{.Id}}' "$DPANEL_IMG" 2>/dev/null || true)`,
    `PANEL_RUNNING=$(docker inspect -f '{{.State.Running}}' ${DPANEL_CONTAINER_NAME} 2>/dev/null || true)`,
    options.recreateOnlyIfChanged
      ? 'if [ "$PANEL_RUNNING" = "true" ] && [ -n "$OLD_IMG_ID" ] && [ "$OLD_IMG_ID" = "$NEW_IMG_ID" ]; then echo "[dpanel] DPanel Lite 已是最新镜像且运行正常 (端口 $PANEL_PORT)"; else'
      : "if true; then",
    `  docker rm -f ${DPANEL_CONTAINER_NAME} >/dev/null 2>&1 || true`,
    `  docker run -d --name ${DPANEL_CONTAINER_NAME} --restart=unless-stopped -p "\${PANEL_PORT}:8080" -e APP_NAME=${DPANEL_CONTAINER_NAME} -v /var/run/docker.sock:/var/run/docker.sock -v ${DPANEL_DATA_DIR}:/dpanel "$DPANEL_IMG"`,
    "  READY=0",
    "  for _i in 1 2 3 4 5 6 7 8 9 10; do",
    '    if curl -fsS --max-time 2 "http://127.0.0.1:${PANEL_PORT}/" >/dev/null 2>&1; then READY=1; break; fi',
    "    sleep 1",
    "  done",
    '  if [ "$READY" = "1" ]; then',
    '    echo "[dpanel] DPanel 中文管理面板已就绪，监听端口: $PANEL_PORT"',
    "  else",
    '    echo "[dpanel] DPanel 容器已启动（监听端口: $PANEL_PORT，首次初始化可能需数秒）"',
    "  fi",
    "fi",
  ].join("\n");
}

/**
 * 构造不依赖外部 get-docker.sh 的内置阿里云 Docker CE APT 仓库直装脚本片段：
 * 当 get.docker.com 与 raw.githubusercontent.com 均因国内网络重置不可达时自动兜底。
 */
export function buildDirectAliyunDockerAptInstallSnippet(): string {
  const pkgs = DOCKER_APT_PACKAGES.join(" ");
  return [
    'echo "[docker] 无法通过 get-docker.sh 完成安装，自动切换为内置阿里云 Docker CE APT 仓库直装..."',
    "if [ -f /etc/os-release ]; then . /etc/os-release; fi",
    'DISTRO_ID=$(printf "%s" "${ID:-debian}" | tr "[:upper:]" "[:lower:]")',
    'case "$DISTRO_ID" in',
    "  ubuntu|debian) ;;",
    "  *)",
    '    if printf "%s" "${ID_LIKE:-}" | grep -iq ubuntu; then DISTRO_ID="ubuntu"; else DISTRO_ID="debian"; fi',
    "    ;;",
    "esac",
    'CODENAME="${VERSION_CODENAME:-}"',
    'if [ -z "$CODENAME" ] && command -v lsb_release >/dev/null 2>&1; then CODENAME=$(lsb_release -cs 2>/dev/null || true); fi',
    'if [ -z "$CODENAME" ]; then echo "[ERROR] 无法识别系统发行版代号 (VERSION_CODENAME)" >&2; exit 1; fi',
    "ARCH=$(dpkg --print-architecture)",
    "install -m 0755 -d /etc/apt/keyrings",
    "rm -f /etc/apt/sources.list.d/docker.list /etc/apt/sources.list.d/docker.sources",
    'echo "[docker] 导入阿里云 Docker CE GPG 密钥 (${DISTRO_ID}/${CODENAME}/${ARCH})..."',
    'curl -fsSL --connect-timeout 15 --max-time 60 "https://mirrors.aliyun.com/docker-ce/linux/${DISTRO_ID}/gpg" -o /etc/apt/keyrings/docker.asc',
    "chmod a+r /etc/apt/keyrings/docker.asc",
    'echo "deb [arch=${ARCH} signed-by=/etc/apt/keyrings/docker.asc] https://mirrors.aliyun.com/docker-ce/linux/${DISTRO_ID} ${CODENAME} stable" > /etc/apt/sources.list.d/docker.list',
    "DEBIAN_FRONTEND=noninteractive apt-get update",
    `DEBIAN_FRONTEND=noninteractive apt-get install -y ${pkgs}`,
  ].join("\n");
}

/**
 * 构造三层容错 Docker Engine 安装脚本片段：
 * 1) 优先下载并执行官方 get-docker.sh（支持系统 GitHub 镜像配置）
 * 2) 脚本执行失败时自动清理半成品源并回退 `get-docker.sh --mirror Aliyun`
 * 3) 若脚本自身因网络重置无法下载或执行仍失败，自动回退内置阿里云 Docker CE APT 仓库直装
 */
function buildResilientDockerEngineInstallSnippet(primary: string, fallback: string): string {
  return [
    "TMP_DIR=$(mktemp -d)",
    'trap "rm -rf \\"$TMP_DIR\\"" EXIT',
    "GOT_SCRIPT=0",
    "DOCKER_INSTALLED=0",
    `echo "[docker] 正在下载 get-docker.sh (${primary})..."`,
    `if curl -fsSL --connect-timeout 15 --max-time 60 "${primary}" -o "$TMP_DIR/get-docker.sh"; then`,
    "  GOT_SCRIPT=1",
    "else",
    `  echo "[docker] 主地址下载失败，回退至备用地址: ${fallback}"`,
    `  if curl -fsSL --connect-timeout 15 --max-time 60 "${fallback}" -o "$TMP_DIR/get-docker.sh"; then`,
    "    GOT_SCRIPT=1",
    "  fi",
    "fi",
    'if [ "$GOT_SCRIPT" = "1" ]; then',
    '  echo "[docker] 开始执行 get-docker.sh..."',
    '  if sh "$TMP_DIR/get-docker.sh"; then',
    "    DOCKER_INSTALLED=1",
    "  else",
    '    echo "[docker] 官方源安装失败，清理残留源配置后自动回退至阿里云镜像 (--mirror Aliyun)..."',
    "    rm -f /etc/apt/sources.list.d/docker.list /etc/apt/sources.list.d/docker.sources",
    '    if sh "$TMP_DIR/get-docker.sh" --mirror Aliyun; then',
    "      DOCKER_INSTALLED=1",
    "    fi",
    "  fi",
    "fi",
    'if [ "$DOCKER_INSTALLED" != "1" ]; then',
    buildDirectAliyunDockerAptInstallSnippet()
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n"),
    "fi",
  ].join("\n");
}

/**
 * 依据当前「访问 GitHub 方式」配置解析 `get-docker.sh` 主备下载地址。
 */
export function resolveGetDockerScriptUrls(): { primary: string; fallback: string } {
  const ghSettings = getGitHubAccessSettings();
  const githubScriptUrl = resolveGitHubUrl(RAW_GET_DOCKER_GITHUB_URL, ghSettings);
  if (ghSettings.mode === "mirror") {
    return { primary: githubScriptUrl, fallback: OFFICIAL_GET_DOCKER_URL };
  }
  return { primary: OFFICIAL_GET_DOCKER_URL, fallback: githubScriptUrl };
}

/**
 * 在主机 SSH 代理配置发生变更时，若目标主机已安装 `docker.service`，异步同步 `99-hnc-proxy.conf`。
 */
export async function syncDockerDaemonProxyOnHost(hostId: string): Promise<void> {
  try {
    const proxy = resolveHostProxy(hostId);
    const checkAndSyncScript = [
      'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
      "if ! command -v systemctl >/dev/null 2>&1; then exit 0; fi",
      "if ! LC_ALL=C systemctl list-unit-files docker.service --no-legend 2>/dev/null | grep -q docker.service; then exit 0; fi",
      buildDockerDaemonProxySyncScript(proxy, { restartIfActive: true }),
    ].join("\n");

    await sshExecutor.exec(hostId, checkAndSyncScript, {
      asRoot: true,
      meta: {
        category: "software",
        kind: "task",
        reason: "随主机代理变更同步 Docker 守护进程代理",
        metadata: {
          action: "同步代理",
          packageName: "Docker",
        },
      },
    });
  } catch {
    // 非阻塞联动：目标主机离线或无免密 sudo 时静默忽略，用户仍可在软件包菜单手动同步
  }
}

/**
 * Docker Engine + DPanel Lite 中文管理面板软件实现：
 * - 安装方式：官方 `get-docker.sh`（脚本支持 GitHub 镜像加速，APT 源失败自动回退 `--mirror Aliyun`）
 * - 代理联动：主机启用 SSH 代理时自动同步至 `/etc/systemd/system/docker.service.d/99-hnc-proxy.conf`
 * - 权限对称：自动将非 root SSH 用户加入 `docker` 组，卸载时对称移出并清理空组
 * - 伴随面板：随 Docker 生命周期自动部署、升级与销毁 DPanel Lite（原生全中文，HTTP 8807 端口）
 */
export class DockerSoftware extends ManagedSoftware {
  readonly meta: SoftwareMetadata = {
    id: "docker",
    name: "Docker",
    description: "开源容器引擎（含 Compose / Buildx）与 DPanel 中文可视化管理面板",
    category: "utility",
    installMethod: "script",
    serviceName: "docker.service",
    homepage: "https://docs.docker.com/engine/install/debian/",
  };

  async getLatestVersion(ctx: HostExecutionContext): Promise<string | undefined> {
    const aptCand = await ctx.runCommand(
      "LC_ALL=C apt-cache policy docker-ce 2>/dev/null | awk '/Candidate:/ {print $2}' | head -n1",
    );
    const aptSemver = extractDockerSemver(aptCand.stdout);
    if (aptSemver) {
      return aptSemver;
    }
    return fetchGitHubLatestReleaseVersion(MOBY_REPO, { ctx });
  }

  async getStatus(ctx: HostExecutionContext): Promise<SoftwareStatusProbeResult> {
    const sshUser = resolveSafeSshUsername(ctx.hostId);
    const probeScript = [
      'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
      "DOCKER_BIN=$(command -v docker 2>/dev/null || true)",
      'echo "DOCKER_BIN=$DOCKER_BIN"',
      'if [ -n "$DOCKER_BIN" ]; then',
      '  echo "DOCKER_VER=$("$DOCKER_BIN" --version 2>&1 | head -n1)"',
      '  echo "COMPOSE_VER=$("$DOCKER_BIN" compose version --short 2>/dev/null | head -n1)"',
      '  echo "BUILDX_VER=$("$DOCKER_BIN" buildx version 2>/dev/null | head -n1)"',
      "fi",
      "DPKG=$(LC_ALL=C dpkg-query -W -f='${Status}|\\t|${Version}\\n' docker-ce 2>/dev/null | head -n1)",
      'echo "DPKG=$DPKG"',
      "CAND=$(LC_ALL=C apt-cache policy docker-ce 2>/dev/null | awk '/Candidate:/ {print $2}' | head -n1)",
      'echo "CAND=$CAND"',
      'if [ -n "$DPKG" ] && [ -n "$CAND" ] && [ "$CAND" != "(none)" ]; then',
      '  INST_RAW=$(printf "%s" "$DPKG" | awk -F"|\\t|" \'{print $2}\')',
      '  if [ -n "$INST_RAW" ] && dpkg --compare-versions "$CAND" gt "$INST_RAW" 2>/dev/null; then echo "APT_UPG=1"; else echo "APT_UPG=0"; fi',
      "fi",
      'DOCKER_CMD=""',
      'if [ -n "$DOCKER_BIN" ]; then',
      '  if [ "$(id -u)" = "0" ] || docker info >/dev/null 2>&1; then DOCKER_CMD="docker"; elif sudo -n true 2>/dev/null; then DOCKER_CMD="sudo -n docker"; fi',
      "fi",
      'if [ -n "$DOCKER_CMD" ]; then',
      '  INFO_LINE=$($DOCKER_CMD info --format "{{.ServerVersion}}|{{.ContainersRunning}}|{{.ContainersPaused}}|{{.ContainersStopped}}|{{.Images}}|{{.Driver}}|{{.CgroupDriver}}|{{.DockerRootDir}}" 2>/dev/null | head -n1)',
      '  echo "INFO=$INFO_LINE"',
      `  PANEL_NAME=""`,
      `  for cname in ${DPANEL_CONTAINER_NAME} dpanel; do`,
      '    if $DOCKER_CMD inspect "$cname" >/dev/null 2>&1; then PANEL_NAME="$cname"; break; fi',
      "  done",
      '  echo "PANEL_NAME=$PANEL_NAME"',
      '  if [ -n "$PANEL_NAME" ]; then',
      '    PANEL_STATE=$($DOCKER_CMD inspect -f "{{.State.Status}}|{{.Config.Image}}" "$PANEL_NAME" 2>/dev/null | head -n1)',
      '    PANEL_PORT_RAW=$($DOCKER_CMD port "$PANEL_NAME" 8080/tcp 2>/dev/null | head -n1)',
      '    echo "PANEL_STATE=$PANEL_STATE"',
      '    echo "PANEL_PORT_RAW=$PANEL_PORT_RAW"',
      "  fi",
      "fi",
      "if [ -f /etc/systemd/system/docker.service.d/99-hnc-proxy.conf ]; then",
      "  DAEMON_PROXY=$(grep -E '^Environment=\"HTTP_PROXY=' /etc/systemd/system/docker.service.d/99-hnc-proxy.conf 2>/dev/null | head -n1 | sed -E 's/^Environment=\"HTTP_PROXY=([^\"]*)\".*/\\1/')",
      '  echo "DAEMON_PROXY=$DAEMON_PROXY"',
      "fi",
      sshUser
        ? `if id -nG "${sshUser}" 2>/dev/null | tr ' ' '\\n' | grep -Fxq docker; then echo "USER_IN_GROUP=1"; else echo "USER_IN_GROUP=0"; fi`
        : 'echo "USER_IN_GROUP=na"',
      'if [ -z "$DOCKER_BIN" ]; then',
      '  RESIDUAL=""',
      "  for d in /var/lib/docker /var/lib/containerd; do",
      '    if [ -d "$d" ]; then',
      '      SZ=$(if [ "$(id -u)" = "0" ]; then du -sh "$d" 2>/dev/null | awk \'{print $1}\'; elif sudo -n true 2>/dev/null; then sudo -n du -sh "$d" 2>/dev/null | awk \'{print $1}\'; fi)',
      '      RESIDUAL="${RESIDUAL}${RESIDUAL:+, }${d}${SZ:+ ($SZ)}"',
      "    fi",
      "  done",
      '  echo "RESIDUAL=$RESIDUAL"',
      "fi",
    ].join("\n");

    const [probeRes, service, runtimeMeta] = await Promise.all([
      ctx.runCommand(probeScript),
      querySystemdUnit(ctx, "docker.service"),
      querySystemdRuntimeMeta(ctx, "docker.service"),
    ]);

    let dockerBin = "";
    let dockerVerRaw = "";
    let composeVer = "";
    let buildxVer = "";
    let aptInstalled = false;
    let aptInstalledRaw: string | undefined;
    let aptCandRaw: string | undefined;
    let aptUpgradable: boolean | undefined;
    let infoLine = "";
    let panelName = "";
    let panelStatus = "";
    let panelImage = "";
    let panelPortRaw = "";
    let daemonProxy = "";
    let userInGroup = "";
    let residualDirs = "";

    for (const line of probeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("DOCKER_BIN=")) dockerBin = line.slice(11).trim();
      else if (line.startsWith("DOCKER_VER=")) dockerVerRaw = line.slice(11).trim();
      else if (line.startsWith("COMPOSE_VER=")) composeVer = line.slice(12).trim();
      else if (line.startsWith("BUILDX_VER=")) buildxVer = line.slice(11).trim();
      else if (line.startsWith("DPKG=")) {
        const [statusPart, verPart] = line.slice(5).split("|\t|");
        if (statusPart?.includes("install ok installed")) {
          aptInstalled = true;
          aptInstalledRaw = normalizeVersion(verPart);
        }
      } else if (line.startsWith("CAND=")) {
        aptCandRaw = normalizeVersion(line.slice(5));
      } else if (line.startsWith("APT_UPG=")) {
        aptUpgradable = line.slice(8).trim() === "1";
      } else if (line.startsWith("INFO=")) infoLine = line.slice(5).trim();
      else if (line.startsWith("PANEL_NAME=")) panelName = line.slice(11).trim();
      else if (line.startsWith("PANEL_STATE=")) {
        const [st, img] = line.slice(12).split("|");
        panelStatus = (st ?? "").trim();
        panelImage = (img ?? "").trim();
      } else if (line.startsWith("PANEL_PORT_RAW=")) panelPortRaw = line.slice(15).trim();
      else if (line.startsWith("DAEMON_PROXY=")) daemonProxy = line.slice(13).trim();
      else if (line.startsWith("USER_IN_GROUP=")) userInGroup = line.slice(14).trim();
      else if (line.startsWith("RESIDUAL=")) residualDirs = line.slice(9).trim();
    }

    const installed = Boolean(dockerBin || aptInstalled);
    const infoParts = infoLine ? infoLine.split("|") : [];
    const serverVersion = infoParts[0]?.trim() || undefined;

    const installedVersion =
      extractDockerSemver(serverVersion) ??
      extractDockerSemver(dockerVerRaw) ??
      extractDockerSemver(aptInstalledRaw);

    let latestVersion = extractDockerSemver(aptCandRaw);
    if (!latestVersion) {
      latestVersion = await fetchGitHubLatestReleaseVersion(MOBY_REPO, { ctx });
    }

    const upgradable = Boolean(
      installed &&
      (aptUpgradable !== undefined
        ? aptUpgradable
        : installedVersion &&
          latestVersion &&
          compareVersions(latestVersion, installedVersion) > 0),
    );

    const details: SoftwareDetailField[] = [];
    let webPreview: SoftwareWebPreview | undefined;

    if (installed) {
      if (dockerBin) {
        details.push({ label: "命令行路径", value: dockerBin, mono: true, group: "config" });
      }
      if (aptInstalledRaw) {
        details.push({ label: "APT 包版本", value: aptInstalledRaw, mono: true, group: "basic" });
      }
      if (composeVer) {
        details.push({
          label: "Docker Compose",
          value: `v${composeVer.replace(/^v/i, "")}`,
          mono: true,
          group: "basic",
        });
      }
      if (buildxVer) {
        const bxMatch = /\bv?(\d+\.\d+\.\d+[^\s]*)/i.exec(buildxVer);
        if (bxMatch) {
          details.push({
            label: "Docker Buildx",
            value: `v${bxMatch[1].replace(/^v/i, "")}`,
            mono: true,
            group: "basic",
          });
        }
      }

      if (infoParts.length >= 8) {
        const [, running, paused, stopped, images, driver, cgroupDriver, rootDir] = infoParts;
        const totalContainers = Number(running) + Number(paused) + Number(stopped);
        if (Number.isFinite(totalContainers)) {
          details.push({
            label: "容器数量",
            value: `${running} 运行中 / 共 ${totalContainers} 个`,
            mono: true,
            group: "runtime",
          });
        }
        if (images) {
          details.push({
            label: "本地镜像数",
            value: `${images} 个`,
            mono: true,
            group: "runtime",
          });
        }
        if (driver) {
          details.push({
            label: "存储 / Cgroup 驱动",
            value: cgroupDriver ? `${driver} / ${cgroupDriver}` : driver,
            mono: true,
            group: "runtime",
          });
        }
        if (rootDir) {
          details.push({ label: "数据根目录", value: rootDir, mono: true, group: "config" });
        }
      }

      const panelPort = parseDockerMappedPort(panelPortRaw);
      if (panelName) {
        const panelStateText =
          panelStatus === "running"
            ? `运行中${panelPort ? ` (:${panelPort})` : ""}`
            : `未运行 (${panelStatus || "unknown"})`;
        details.push({
          label: "中文管理面板 (DPanel)",
          value: `${panelName} · ${panelStateText}`,
          mono: true,
          group: "runtime",
        });
        if (panelImage) {
          details.push({ label: "面板镜像", value: panelImage, mono: true, group: "config" });
        }
        if (panelStatus === "running" && panelPort) {
          webPreview = {
            label: "Docker 管理面板",
            port: panelPort,
            scheme: "http",
            path: "/",
          };
        }
      } else {
        details.push({
          label: "中文管理面板 (DPanel)",
          value: "未部署（可在更多操作中一键部署/修复）",
          group: "runtime",
        });
      }

      details.push({
        label: "守护进程代理",
        value: daemonProxy || "未配置",
        mono: Boolean(daemonProxy),
        group: "config",
      });

      if (sshUser && (userInGroup === "1" || userInGroup === "0")) {
        details.push({
          label: "SSH 用户组授权",
          value:
            userInGroup === "1" ? `${sshUser} 已加入 docker 组` : `${sshUser} 未加入 docker 组`,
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
    } else if (residualDirs) {
      details.push({
        label: RESIDUAL_DATA_DETAIL_LABEL,
        value: residualDirs,
        mono: true,
        group: "config",
      });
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

  override getExtraActions(probe: SoftwareStatusProbeResult): SoftwareExtraAction[] {
    if (!probe.installed) {
      const hasResidual = Boolean(
        probe.details?.some((d) => d.label === RESIDUAL_DATA_DETAIL_LABEL && d.value.trim()),
      );
      if (!hasResidual) {
        return [];
      }
      return [
        {
          id: "docker-purge-data",
          label: "彻底清空残留数据 (/var/lib/docker)",
          kind: "command",
          commandHint: "rm -rf /var/lib/docker",
          tone: "danger",
          confirmMessage:
            "此操作将永久删除 /var/lib/docker 与 /var/lib/containerd 中的全部容器、镜像与持久化数据卷，且无法恢复。确认彻底清空吗？",
        },
      ];
    }

    const base = super.getExtraActions(probe);
    return [
      ...base,
      {
        id: "dpanel-deploy",
        label: "部署 / 修复管理面板 (DPanel)",
        kind: "command",
        commandHint: "dpanel:lite",
      },
      {
        id: "docker-sync-proxy",
        label: "同步主机代理至 Docker",
        kind: "command",
        commandHint: "99-hnc-proxy.conf",
      },
      {
        id: "docker-overview",
        label: "查看容器与磁盘占用",
        kind: "command",
        commandHint: "docker ps -a",
      },
      {
        id: "docker-prune",
        label: "清理悬空镜像与缓存",
        kind: "command",
        commandHint: "docker system prune -f",
        confirmMessage:
          "将清理所有已停止的容器、未使用的网络、悬空镜像与构建缓存（不删除运行中容器与挂载卷），是否继续？",
      },
    ];
  }

  override async executeExtraAction(
    ctx: HostExecutionContext,
    extraActionId: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    if (extraActionId === "dpanel-deploy") {
      const hasProxy = Boolean(resolveHostProxy(ctx.hostId));
      onChunk("$ 部署 / 修复 DPanel Lite 中文管理面板容器\n");
      const script = [
        "set -eu",
        'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
        "systemctl start docker.service 2>/dev/null || true",
        buildDeployDpanelScript({ hasProxy, recreateOnlyIfChanged: false }),
      ].join("\n");
      return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
    }

    if (extraActionId === "docker-sync-proxy") {
      const proxy = resolveHostProxy(ctx.hostId);
      onChunk(
        proxy
          ? `$ 同步主机代理 (${proxy.url}) 至 Docker 守护进程并重启服务\n`
          : "$ 清理 Docker 守护进程代理配置并重启服务\n",
      );
      const script = [
        "set -eu",
        'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
        buildDockerDaemonProxySyncScript(proxy, { restartIfActive: true }),
        'echo "[done] Docker 守护进程代理配置已同步"',
      ].join("\n");
      return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
    }

    if (extraActionId === "docker-overview") {
      onChunk("$ docker ps -a && docker system df\n");
      const script = [
        'echo "=== 容器列表 (docker ps -a) ==="',
        'docker ps -a --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"',
        'echo ""',
        'echo "=== 磁盘空间占用 (docker system df) ==="',
        "docker system df",
      ].join("\n");
      return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
    }

    if (extraActionId === "docker-prune") {
      onChunk("$ docker system prune -f\n");
      return ctx.streamCommand(runAsRootScript("docker system prune -f"), onChunk, signal);
    }

    if (extraActionId === "docker-purge-data") {
      onChunk("$ 彻底清空 Docker 残留数据目录 (/var/lib/docker, /var/lib/containerd)\n");
      const script = [
        "set -eu",
        "if systemctl is-active --quiet docker.service 2>/dev/null; then",
        '  echo "[ERROR] docker.service 仍在运行，请先卸载 Docker 再执行数据目录清理。" >&2',
        "  exit 1",
        "fi",
        "rm -rf /var/lib/docker /var/lib/containerd",
        'echo "[done] 已彻底清空 /var/lib/docker 与 /var/lib/containerd"',
      ].join("\n");
      return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
    }

    return super.executeExtraAction(ctx, extraActionId, onChunk, signal);
  }

  override async serviceAction(
    ctx: HostExecutionContext,
    action: "svc-start" | "svc-stop" | "svc-restart" | "svc-enable" | "svc-disable",
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    if (action === "svc-stop") {
      onChunk("$ systemctl stop docker.socket docker.service\n");
      const script = [
        "systemctl stop docker.socket 2>/dev/null || true",
        "systemctl stop docker.service",
        "systemctl status docker.service --no-pager -n 8 || true",
      ].join("\n");
      return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
    }

    if (action === "svc-start" || action === "svc-restart") {
      const subCmd = action === "svc-start" ? "start" : "restart";
      onChunk(`$ systemctl ${subCmd} docker.service (并联动拉起 DPanel 面板)\n`);
      const script = [
        "set -eu",
        `systemctl ${subCmd} docker.service`,
        buildMihomoForwardGuardSnippet(),
        `docker start ${DPANEL_CONTAINER_NAME} >/dev/null 2>&1 || true`,
        "systemctl status docker.service --no-pager -n 8 || true",
      ].join("\n");
      return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
    }

    return super.serviceAction(ctx, action, onChunk, signal, "docker.service");
  }

  async install(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const { primary, fallback } = resolveGetDockerScriptUrls();
    const proxy = resolveHostProxy(ctx.hostId);
    const sshUser = resolveSafeSshUsername(ctx.hostId);

    onChunk(`[docker] 准备通过官方 get-docker.sh 安装 Docker Engine 与 DPanel Lite 中文面板\n`);
    onChunk(`[docker] 安装脚本主地址: ${primary}\n`);

    const script = [
      "set -eu",
      'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
      "DEBIAN_FRONTEND=noninteractive apt-get update -qq",
      "DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl gnupg",
      buildDockerDaemonProxySyncScript(proxy, { restartIfActive: false }),
      buildResilientDockerEngineInstallSnippet(primary, fallback),
      "systemctl daemon-reload",
      "systemctl enable --now docker.service",
      proxy ? "systemctl restart docker.service" : "true",
      buildMihomoForwardGuardSnippet(),
      `TARGET_USER="${sshUser}"`,
      'if [ -z "$TARGET_USER" ] && [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER:-}" != "root" ]; then TARGET_USER="$SUDO_USER"; fi',
      'if [ -n "$TARGET_USER" ] && [ "$TARGET_USER" != "root" ] && id "$TARGET_USER" >/dev/null 2>&1 && getent group docker >/dev/null 2>&1; then',
      "  if ! id -nG \"$TARGET_USER\" 2>/dev/null | tr ' ' '\\n' | grep -Fxq docker; then",
      '    usermod -aG docker "$TARGET_USER"',
      "    mkdir -p /etc/docker",
      `    touch ${DOCKER_ADDED_USERS_FILE}`,
      `    if ! grep -Fxq "$TARGET_USER" ${DOCKER_ADDED_USERS_FILE} 2>/dev/null; then echo "$TARGET_USER" >> ${DOCKER_ADDED_USERS_FILE}; fi`,
      '    echo "[docker] 已将 SSH 用户 $TARGET_USER 加入 docker 用户组（新开终端可直接免 sudo 运行 docker）"',
      "  else",
      '    echo "[docker] SSH 用户 $TARGET_USER 已在 docker 用户组中"',
      "  fi",
      "fi",
      "docker --version",
      "docker compose version || true",
      buildDeployDpanelScript({ hasProxy: Boolean(proxy), recreateOnlyIfChanged: false }),
      'echo "[done] Docker Engine 与 DPanel 中文管理面板已安装完成"',
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  async upgrade(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const { primary, fallback } = resolveGetDockerScriptUrls();
    const proxy = resolveHostProxy(ctx.hostId);
    const pkgs = DOCKER_APT_PACKAGES.join(" ");

    onChunk(`$ 升级 Docker Engine (${pkgs}) 并检查更新 DPanel Lite 面板\n`);
    const script = [
      "set -eu",
      'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
      buildDockerDaemonProxySyncScript(proxy, { restartIfActive: false }),
      "if [ -f /etc/apt/sources.list.d/docker.list ] || [ -f /etc/apt/sources.list.d/docker.sources ]; then",
      "  DEBIAN_FRONTEND=noninteractive apt-get update",
      `  DEBIAN_FRONTEND=noninteractive apt-get install --only-upgrade -y ${pkgs}`,
      "else",
      '  echo "[docker] 未检测到 Docker APT 仓库配置，补齐软件源并升级..."',
      buildResilientDockerEngineInstallSnippet(primary, fallback)
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n"),
      "fi",
      "systemctl daemon-reload",
      "systemctl restart docker.service",
      buildMihomoForwardGuardSnippet(),
      "docker --version",
      "docker compose version || true",
      buildDeployDpanelScript({ hasProxy: Boolean(proxy), recreateOnlyIfChanged: true }),
      'echo "[done] Docker 与 DPanel 升级完成"',
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }

  async uninstall(
    ctx: HostExecutionContext,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<StreamActionResult> {
    const sshUser = resolveSafeSshUsername(ctx.hostId);
    const purgePkgs = DOCKER_PURGE_PACKAGES.join(" ");

    onChunk(
      "$ 卸载 DPanel 面板、Docker Engine、APT 源与代理配置，并对称回收 SSH 用户 docker 组权限（默认保留 /var/lib/docker 数据目录）\n",
    );

    const script = [
      "set -eu",
      'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
      "if command -v docker >/dev/null 2>&1; then",
      `  echo "[dpanel] 停止并移除管理面板容器: ${DPANEL_CONTAINER_NAME}"`,
      `  docker rm -f ${DPANEL_CONTAINER_NAME} >/dev/null 2>&1 || true`,
      `  docker rmi ${DPANEL_IMAGE_DOCKERHUB} ${DPANEL_IMAGE_ALIYUN} >/dev/null 2>&1 || true`,
      "fi",
      `if [ -d ${DPANEL_DATA_DIR} ]; then`,
      `  echo "[dpanel] 清理面板自身数据目录: ${DPANEL_DATA_DIR}"`,
      `  rm -rf ${DPANEL_DATA_DIR}`,
      "fi",
      "if command -v systemctl >/dev/null 2>&1; then",
      "  systemctl disable --now docker.socket 2>/dev/null || true",
      "  systemctl disable --now docker.service 2>/dev/null || true",
      "  systemctl disable --now containerd.service 2>/dev/null || true",
      "fi",
      `DEBIAN_FRONTEND=noninteractive apt-get purge -y ${purgePkgs} || true`,
      "DEBIAN_FRONTEND=noninteractive apt-get autoremove -y || true",
      "rm -f /etc/apt/sources.list.d/docker.list /etc/apt/sources.list.d/docker.sources /etc/apt/keyrings/docker.asc /etc/apt/keyrings/docker.gpg",
      `rm -f ${DOCKER_PROXY_DROPIN_FILE}`,
      `rmdir --ignore-fail-on-non-empty ${DOCKER_PROXY_DROPIN_DIR} 2>/dev/null || true`,
      "systemctl daemon-reload 2>/dev/null || true",
      `TARGET_USER="${sshUser}"`,
      'if [ -z "$TARGET_USER" ] && [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER:-}" != "root" ]; then TARGET_USER="$SUDO_USER"; fi',
      "if getent group docker >/dev/null 2>&1; then",
      '  USERS_TO_REMOVE=""',
      `  if [ -f ${DOCKER_ADDED_USERS_FILE} ]; then USERS_TO_REMOVE=$(cat ${DOCKER_ADDED_USERS_FILE} 2>/dev/null || true); fi`,
      '  if [ -n "$TARGET_USER" ] && [ "$TARGET_USER" != "root" ]; then USERS_TO_REMOVE=$(printf "%s\\n%s\\n" "$USERS_TO_REMOVE" "$TARGET_USER"); fi',
      '  for u in $(printf "%s\\n" "$USERS_TO_REMOVE" | sort -u); do',
      '    if [ -n "$u" ] && [ "$u" != "root" ] && id -nG "$u" 2>/dev/null | tr \' \' \'\\n\' | grep -Fxq docker; then',
      '      echo "[docker] 对称移除用户 $u 的 docker 用户组权限"',
      '      gpasswd -d "$u" docker 2>/dev/null || deluser "$u" docker 2>/dev/null || true',
      "    fi",
      "  done",
      `  rm -f ${DOCKER_ADDED_USERS_FILE}`,
      "  rmdir --ignore-fail-on-non-empty /etc/docker 2>/dev/null || true",
      "  GROUP_MEMBERS=$(getent group docker 2>/dev/null | awk -F: '{print $4}')",
      '  if [ -z "$GROUP_MEMBERS" ]; then groupdel docker 2>/dev/null || true; fi',
      "fi",
      "if [ -d /var/lib/docker ] || [ -d /var/lib/containerd ]; then",
      '  echo "[info] 为防止误删业务容器数据，已默认保留 /var/lib/docker 与 /var/lib/containerd。"',
      '  echo "[info] 如需彻底清空，可在软件包列表 Docker 的更多操作中执行「彻底清空残留数据」。"',
      "fi",
      'echo "[done] Docker 与 DPanel 面板已卸载完成"',
    ].join("\n");

    return ctx.streamCommand(runAsRootScript(script), onChunk, signal);
  }
}
