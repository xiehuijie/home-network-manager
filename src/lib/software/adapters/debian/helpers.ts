import type {
  HostExecutionContext,
  SoftwareServiceActiveState,
  SoftwareServiceEnabledState,
  SoftwareServiceStatus,
  SystemUpgradablePackage,
} from "../../types";

/**
 * 在远端以 root 或免密 sudo 执行单条命令（安全包裹在 bash/sh -c 中）。
 */
export function runAsRootScript(scriptBody: string): string {
  const escaped = scriptBody.replaceAll("'", "'\"'\"'");
  return [
    'if [ "$(id -u)" = "0" ]; then',
    `  sh -c '${escaped}'`,
    "elif sudo -n true 2>/dev/null; then",
    `  sudo -n sh -c '${escaped}'`,
    "else",
    '  echo "[ERROR] 当前 SSH 用户不是 root 且未配置免密 sudo，无法执行系统级变更。" >&2',
    "  exit 1",
    "fi",
  ].join("\n");
}

/** 规范化版本号（去除前导 v/V 与首尾空白） */
export function normalizeVersion(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^v(?=\d)/i, "");
  if (!cleaned || cleaned === "(none)" || cleaned === "none") return undefined;
  return cleaned;
}

/**
 * 轻量比较两段点分语义化版本（主要用于二进制发布版如 ddns-go）。
 * 返回 >0 表示 latest 高于 current，0 表示相等，<0 表示 current 更高。
 */
export function compareVersions(latest: string, current: string): number {
  const a = latest
    .replace(/^v/i, "")
    .split(/[.-]/)
    .map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const b = current
    .replace(/^v/i, "")
    .split(/[.-]/)
    .map((p) => (/^\d+$/.test(p) ? Number(p) : p));

  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (va === vb) continue;
    if (typeof va === "number" && typeof vb === "number") {
      return va - vb;
    }
    return String(va).localeCompare(String(vb));
  }
  return 0;
}

export function normalizeActiveState(raw: string | undefined): SoftwareServiceActiveState {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "active" || v === "activating" || v === "reloading") return "active";
  if (v === "failed") return "failed";
  if (v === "inactive" || v === "deactivating") return "inactive";
  return "none";
}

export function normalizeEnabledState(raw: string | undefined): SoftwareServiceEnabledState {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "enabled" || v === "enabled-runtime") return "enabled";
  if (v === "disabled" || v === "masked" || v === "masked-runtime") return "disabled";
  if (v === "static" || v === "indirect" || v === "generated") return "static";
  return "none";
}

export async function querySystemdUnit(
  ctx: HostExecutionContext,
  unitName: string,
): Promise<SoftwareServiceStatus> {
  const safeUnit = unitName.trim();
  if (!safeUnit) {
    return { active: "none", enabled: "none" };
  }

  const cmd = [
    "if command -v systemctl >/dev/null 2>&1; then",
    `  UNIT_FILE=$(LC_ALL=C systemctl list-unit-files "${safeUnit}" --no-legend 2>/dev/null | awk '{print $1}' | head -n1)`,
    `  ACTIVE=$(LC_ALL=C systemctl is-active "${safeUnit}" 2>/dev/null | head -n1)`,
    `  ENABLED=$(LC_ALL=C systemctl is-enabled "${safeUnit}" 2>/dev/null | head -n1)`,
    '  if [ -n "$UNIT_FILE" ] || [ "$ACTIVE" = "active" ] || [ "$ACTIVE" = "failed" ]; then',
    `    echo "FOUND=1"`,
    `    echo "UNIT=${safeUnit}"`,
    '    echo "ACTIVE=$ACTIVE"',
    '    echo "ENABLED=$ENABLED"',
    "  else",
    '    echo "FOUND=0"',
    "  fi",
    "else",
    '  echo "FOUND=0"',
    "fi",
  ].join("\n");

  const res = await ctx.runCommand(cmd);
  let found = false;
  let unit: string | undefined;
  let active: SoftwareServiceActiveState = "none";
  let enabled: SoftwareServiceEnabledState = "none";

  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith("FOUND=")) {
      found = line.slice(6).trim() === "1";
    } else if (line.startsWith("UNIT=")) {
      unit = line.slice(5).trim() || undefined;
    } else if (line.startsWith("ACTIVE=")) {
      active = normalizeActiveState(line.slice(7));
    } else if (line.startsWith("ENABLED=")) {
      enabled = normalizeEnabledState(line.slice(8));
    }
  }

  if (!found) {
    return { active: "none", enabled: "none" };
  }

  return { unit, active, enabled };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIdx]}`;
}

export type SystemdRuntimeMeta = {
  mainPid?: string;
  memoryBytes?: number;
  activeSince?: string;
  unitFilePath?: string;
  execStart?: string;
};

export async function querySystemdRuntimeMeta(
  ctx: HostExecutionContext,
  unitName: string,
): Promise<SystemdRuntimeMeta> {
  const safeUnit = unitName.trim();
  if (!safeUnit) return {};

  const cmd = [
    "if command -v systemctl >/dev/null 2>&1; then",
    `  LC_ALL=C systemctl show "${safeUnit}" --property=MainPID,MemoryCurrent,ActiveEnterTimestamp,FragmentPath,ExecStart 2>/dev/null`,
    "fi",
  ].join("\n");

  const res = await ctx.runCommand(cmd);
  const meta: SystemdRuntimeMeta = {};

  for (const line of res.stdout.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!val || val === "[not set]" || val === "infinity") continue;

    if (key === "MainPID" && val !== "0") {
      meta.mainPid = val;
    } else if (key === "MemoryCurrent" && /^\d+$/.test(val)) {
      const n = Number(val);
      if (Number.isSafeInteger(n) && n > 0) meta.memoryBytes = n;
    } else if (key === "ActiveEnterTimestamp") {
      meta.activeSince = val;
    } else if (key === "FragmentPath") {
      meta.unitFilePath = val;
    } else if (key === "ExecStart") {
      meta.execStart = val;
    }
  }

  return meta;
}

export type AptPackageProbe = {
  installed: boolean;
  installBroken?: boolean;
  installStateDetail?: string;
  installedVersion?: string;
  candidateVersion?: string;
  upgradable: boolean;
};

export async function queryAptLatestVersion(
  ctx: HostExecutionContext,
  packageName: string,
): Promise<string | undefined> {
  const res = await ctx.runCommand(
    `LC_ALL=C apt-cache policy "${packageName}" 2>/dev/null | awk '/Candidate:/ {print $2}' | head -n1`,
  );
  return normalizeVersion(res.stdout);
}

export async function queryAptPackageStatus(
  ctx: HostExecutionContext,
  packageName: string,
): Promise<AptPackageProbe> {
  const cmd = [
    `DPKG=$(LC_ALL=C dpkg-query -W -f='\${Status}|\\t|\${Version}\\n' "${packageName}" 2>/dev/null | head -n1)`,
    'echo "DPKG=$DPKG"',
    `CAND=$(LC_ALL=C apt-cache policy "${packageName}" 2>/dev/null | awk '/Candidate:/ {print $2}' | head -n1)`,
    'echo "CAND=$CAND"',
  ].join("\n");

  const res = await ctx.runCommand(cmd);
  let installed = false;
  let installBroken = false;
  let installStateDetail: string | undefined;
  let installedVersion: string | undefined;
  let candidateVersion: string | undefined;

  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith("DPKG=")) {
      const val = line.slice(5);
      const [statusPart, versionPart] = val.split("|\t|");
      const trimmedStatus = statusPart?.trim() ?? "";
      if (trimmedStatus.includes("install ok installed")) {
        installed = true;
        installedVersion = normalizeVersion(versionPart);
      } else if (
        /\b(half-configured|half-installed|unpacked|triggers-awaited|triggers-pending|reinstreq)\b/.test(
          trimmedStatus,
        )
      ) {
        installBroken = true;
        installStateDetail = trimmedStatus;
        installedVersion = normalizeVersion(versionPart);
      }
    } else if (line.startsWith("CAND=")) {
      candidateVersion = normalizeVersion(line.slice(5));
    }
  }

  const upgradable = Boolean(
    installed && installedVersion && candidateVersion && installedVersion !== candidateVersion,
  );

  return {
    installed,
    installBroken: installBroken || undefined,
    installStateDetail,
    installedVersion,
    candidateVersion,
    upgradable,
  };
}

/** 校验 Debian/APT 合法包名，杜绝 Shell 注入 */
export function isValidAptPackageName(name: string): boolean {
  return /^[a-z0-9][a-z0-9+.-]{0,127}$/i.test(name.trim());
}

/**
 * 解析 `apt list --upgradable` 输出行（兼容英文与中文 locale）：
 * 示例：`openssl/stable-security 3.5.1-1+deb13u2 amd64 [upgradable from: 3.5.1-1+deb13u1]`
 */
export function parseAptUpgradableList(raw: string): SystemUpgradablePackage[] {
  const items: SystemUpgradablePackage[] = [];
  const lineRe = /^([a-z0-9][a-z0-9+.-]*)\/(\S+)\s+(\S+)\s+(\S+)\s+\[.*?[:：]\s*([^\]]+)\]/i;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Listing")) continue;
    const match = lineRe.exec(trimmed);
    if (!match) continue;
    items.push({
      name: match[1],
      repo: match[2],
      newVersion: match[3],
      arch: match[4],
      currentVersion: match[5].trim(),
    });
  }
  return items;
}
