import { runAsRootScript } from "../software/adapters/debian/helpers";
import { sshHostMonitor } from "../ssh/monitor";
import type { SshExecutionMeta } from "../ssh/types";

export type ConfigDiffScope = "mesh" | "proxy" | "services";

export type FileDiffStatus = "added" | "modified" | "unchanged" | "error";

export interface PlannedFileWrite {
  /** 目标主机上的绝对文件路径 */
  path: string;
  /** 本次下发的目标完整内容（当 appendIfMissing 存在时作为缺失时的默认完整内容） */
  content: string;
  /** 文件用途简述 */
  description?: string;
  /** 是否为敏感文件（如 SSL 私钥），展示时脱敏不暴露明文 */
  sensitive?: boolean;
  /**
   * 仅当远端文件存在且不包含该片段时才追加（例如向 /etc/nginx/nginx.conf 追加 include 语句）。
   * 若远端已包含该片段，则视为 unchanged。
   */
  appendIfMissing?: string;
  /**
   * 仅当远端文件不存在时才创建（例如自动补齐 mihomo.service）。
   * 若远端已存在，则视为 unchanged。
   */
  onlyIfMissing?: boolean;
}

export interface DiffLine {
  type: "context" | "added" | "removed";
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface HostFileDiff {
  path: string;
  description?: string;
  status: FileDiffStatus;
  oldExists: boolean;
  oldContent: string | null;
  newContent: string;
  addedLines: number;
  removedLines: number;
  lines: DiffLine[];
  sensitive?: boolean;
  error?: string;
}

export interface HostConfigDiffResult {
  hostId: string;
  hostName: string;
  ok: boolean;
  error?: string;
  files: HostFileDiff[];
  changedCount: number;
  unchangedCount: number;
}

export interface ConfigDiffPlan {
  scope: ConfigDiffScope;
  title: string;
  generatedAt: string;
  hosts: HostConfigDiffResult[];
  totalFiles: number;
  totalChangedFiles: number;
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function splitLines(text: string): string[] {
  const normalized = normalizeNewlines(text);
  if (normalized === "") return [];
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/**
 * 计算两段文本的行级差分（LCS 算法，含公共前后缀裁剪与大文件保护）。
 */
export function computeLineDiff(
  oldText: string | null,
  newText: string,
): { lines: DiffLine[]; addedLines: number; removedLines: number } {
  const a = oldText === null ? [] : splitLines(oldText);
  const b = splitLines(newText);

  if (a.length === 0 && b.length === 0) {
    return { lines: [], addedLines: 0, removedLines: 0 };
  }

  if (a.length === 0) {
    return {
      lines: b.map((text, idx) => ({ type: "added", newLine: idx + 1, text })),
      addedLines: b.length,
      removedLines: 0,
    };
  }

  if (b.length === 0) {
    return {
      lines: a.map((text, idx) => ({ type: "removed", oldLine: idx + 1, text })),
      addedLines: 0,
      removedLines: a.length,
    };
  }

  // 裁剪首尾公共行，大幅减少 DP 矩阵规模
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    lines.push({ type: "context", oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  let addedLines = 0;
  let removedLines = 0;

  if (midA.length === 0 && midB.length === 0) {
    // 完全一致
  } else if (midA.length * midB.length > 4_000_000) {
    // 极大文件退化为整块替换，防止内存与 CPU 飙升
    for (let i = 0; i < midA.length; i += 1) {
      lines.push({ type: "removed", oldLine: prefix + i + 1, text: midA[i] });
      removedLines += 1;
    }
    for (let j = 0; j < midB.length; j += 1) {
      lines.push({ type: "added", newLine: prefix + j + 1, text: midB[j] });
      addedLines += 1;
    }
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({
          type: "context",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i],
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        lines.push({ type: "removed", oldLine: prefix + i + 1, text: midA[i] });
        removedLines += 1;
        i += 1;
      } else {
        lines.push({ type: "added", newLine: prefix + j + 1, text: midB[j] });
        addedLines += 1;
        j += 1;
      }
    }
    while (i < m) {
      lines.push({ type: "removed", oldLine: prefix + i + 1, text: midA[i] });
      removedLines += 1;
      i += 1;
    }
    while (j < n) {
      lines.push({ type: "added", newLine: prefix + j + 1, text: midB[j] });
      addedLines += 1;
      j += 1;
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    lines.push({
      type: "context",
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: a[oldIdx],
    });
  }

  return { lines, addedLines, removedLines };
}

function maskSensitiveText(text: string): string {
  const lines = splitLines(text);
  if (lines.length === 0) return "";
  const byteLen = Buffer.byteLength(text, "utf8");
  const head = lines[0]?.startsWith("-----BEGIN") ? lines[0] : "[敏感内容已隐藏]";
  const tail =
    lines.length > 1 && lines[lines.length - 1]?.startsWith("-----END")
      ? lines[lines.length - 1]
      : "";
  return [
    head,
    `... (私钥/敏感凭据已脱敏，共 ${lines.length} 行 / ${byteLen} 字节) ...`,
    ...(tail ? [tail] : []),
  ].join("\n");
}

function escapeSingleQuote(value: string): string {
  return value.replace(/'/g, "'\\''");
}

/**
 * 解析批量远端文件读取脚本的标准输出。
 */
export function parseBatchRemoteReadOutput(
  stdout: string,
  expectedCount: number,
): Array<{ exists: boolean; content: string | null }> {
  const results: Array<{ exists: boolean; content: string | null }> = Array.from(
    { length: expectedCount },
    () => ({ exists: false, content: null }),
  );

  for (let i = 0; i < expectedCount; i += 1) {
    const match = new RegExp(
      `__HNC_FILE_BEGIN_${i}__:(EXISTS|MISSING)\\r?\\n([\\s\\S]*?)__HNC_FILE_END_${i}__`,
    ).exec(stdout);
    if (!match) continue;
    const state = match[1];
    if (state === "MISSING") {
      results[i] = { exists: false, content: null };
    } else {
      const b64 = match[2].replace(/\s+/g, "");
      const decoded = b64 ? Buffer.from(b64, "base64").toString("utf8") : "";
      results[i] = { exists: true, content: decoded };
    }
  }

  return results;
}

/**
 * 基于已读取的远端文件内容，计算单个文件的差分结果。
 */
export function buildFileDiff(
  planned: PlannedFileWrite,
  remote: { exists: boolean; content: string | null },
): HostFileDiff {
  const remoteExists = remote.exists && remote.content !== null;
  const rawOld = remoteExists ? normalizeNewlines(remote.content ?? "") : null;

  // 仅在缺失时才创建的文件（如自动补齐 mihomo.service）
  if (planned.onlyIfMissing && remoteExists && rawOld !== null) {
    const displayOld = planned.sensitive ? maskSensitiveText(rawOld) : rawOld;
    const diff = computeLineDiff(displayOld, displayOld);
    return {
      path: planned.path,
      description: planned.description,
      status: "unchanged",
      oldExists: true,
      oldContent: displayOld,
      newContent: displayOld,
      addedLines: 0,
      removedLines: 0,
      lines: diff.lines,
      sensitive: planned.sensitive,
    };
  }

  // 仅在缺失某片段时才追加（如 /etc/nginx/nginx.conf 追加 include）
  let rawNew = normalizeNewlines(planned.content);
  if (planned.appendIfMissing && rawOld !== null) {
    if (rawOld.includes(planned.appendIfMissing)) {
      rawNew = rawOld;
    } else {
      const sep = rawOld.endsWith("\n") || rawOld === "" ? "\n" : "\n\n";
      rawNew = `${rawOld}${sep}${planned.appendIfMissing}\n`;
    }
  }

  const isIdentical = rawOld !== null && rawOld === rawNew;
  const status: FileDiffStatus = !remoteExists ? "added" : isIdentical ? "unchanged" : "modified";

  if (planned.sensitive) {
    const maskedOld = rawOld !== null ? maskSensitiveText(rawOld) : null;
    const maskedNew = maskSensitiveText(rawNew);
    if (isIdentical) {
      const sameLines = splitLines(maskedNew).map((text, idx) => ({
        type: "context" as const,
        oldLine: idx + 1,
        newLine: idx + 1,
        text,
      }));
      return {
        path: planned.path,
        description: planned.description,
        status: "unchanged",
        oldExists: true,
        oldContent: maskedOld,
        newContent: maskedNew,
        addedLines: 0,
        removedLines: 0,
        lines: sameLines,
        sensitive: true,
      };
    }
    const diff = computeLineDiff(
      maskedOld !== null ? `${maskedOld}\n# (远端旧密钥内容与即将下发的新密钥不同)` : null,
      `${maskedNew}\n# (即将写入的新密钥内容)`,
    );
    return {
      path: planned.path,
      description: planned.description,
      status,
      oldExists: remoteExists,
      oldContent: maskedOld,
      newContent: maskedNew,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      lines: diff.lines,
      sensitive: true,
    };
  }

  const diff = computeLineDiff(rawOld, rawNew);
  return {
    path: planned.path,
    description: planned.description,
    status,
    oldExists: remoteExists,
    oldContent: rawOld,
    newContent: rawNew,
    addedLines: diff.addedLines,
    removedLines: diff.removedLines,
    lines: diff.lines,
    sensitive: false,
  };
}

/**
 * 批量拉取单台目标主机上即将修改的文件当前内容，并与目标配置计算差分。
 */
export async function inspectHostConfigDiff(
  hostId: string,
  hostName: string,
  plannedFiles: PlannedFileWrite[],
  meta: SshExecutionMeta,
): Promise<HostConfigDiffResult> {
  if (plannedFiles.length === 0) {
    return {
      hostId,
      hostName,
      ok: true,
      files: [],
      changedCount: 0,
      unchangedCount: 0,
    };
  }

  const readLines = plannedFiles.flatMap((file, idx) => {
    const escapedPath = escapeSingleQuote(file.path);
    return [
      `if [ -f '${escapedPath}' ]; then`,
      `  echo "__HNC_FILE_BEGIN_${idx}__:EXISTS"`,
      `  base64 '${escapedPath}' | tr -d '\\r\\n'`,
      `  echo ""`,
      `  echo "__HNC_FILE_END_${idx}__"`,
      "else",
      `  echo "__HNC_FILE_BEGIN_${idx}__:MISSING"`,
      `  echo "__HNC_FILE_END_${idx}__"`,
      "fi",
    ];
  });

  try {
    const res = await sshHostMonitor.runCommandOnHost(
      hostId,
      runAsRootScript(readLines.join("\n")),
      meta,
    );
    if (res.code !== 0) {
      const errMsg = (res.stderr || res.stdout || `退出码 ${res.code ?? "unknown"}`).trim();
      return buildErrorHostDiff(hostId, hostName, plannedFiles, errMsg);
    }

    const remoteFiles = parseBatchRemoteReadOutput(res.stdout, plannedFiles.length);
    const files = plannedFiles.map((planned, idx) => buildFileDiff(planned, remoteFiles[idx]));
    const changedCount = files.filter(
      (f) => f.status === "added" || f.status === "modified",
    ).length;
    const unchangedCount = files.filter((f) => f.status === "unchanged").length;

    return {
      hostId,
      hostName,
      ok: true,
      files,
      changedCount,
      unchangedCount,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "SSH 连接或读取远端文件失败";
    return buildErrorHostDiff(hostId, hostName, plannedFiles, errMsg);
  }
}

function buildErrorHostDiff(
  hostId: string,
  hostName: string,
  plannedFiles: PlannedFileWrite[],
  error: string,
): HostConfigDiffResult {
  const files: HostFileDiff[] = plannedFiles.map((planned) => {
    const displayNew = planned.sensitive
      ? maskSensitiveText(planned.content)
      : normalizeNewlines(planned.content);
    const diff = computeLineDiff(null, displayNew);
    return {
      path: planned.path,
      description: planned.description,
      status: "error",
      oldExists: false,
      oldContent: null,
      newContent: displayNew,
      addedLines: diff.addedLines,
      removedLines: 0,
      lines: diff.lines,
      sensitive: planned.sensitive,
      error,
    };
  });

  return {
    hostId,
    hostName,
    ok: false,
    error,
    files,
    changedCount: files.length,
    unchangedCount: 0,
  };
}

export function summarizeConfigDiffPlan(
  scope: ConfigDiffScope,
  title: string,
  hosts: HostConfigDiffResult[],
): ConfigDiffPlan {
  const totalFiles = hosts.reduce((sum, h) => sum + h.files.length, 0);
  const totalChangedFiles = hosts.reduce((sum, h) => sum + h.changedCount, 0);
  return {
    scope,
    title,
    generatedAt: new Date().toISOString(),
    hosts,
    totalFiles,
    totalChangedFiles,
  };
}
