import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { PassThrough, Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Client, FileEntryWithStats, SFTPWrapper, Stats } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { execSshCommand } from "./client";
import { sshConnectionPool } from "./connection-pool";
import {
  MAX_TEXT_EDIT_BYTES,
  MAX_TEXT_PREVIEW_HEAD_BYTES,
  MAX_UPLOAD_BYTES,
  detectMimeType,
  detectMonacoLanguage,
  detectPreviewKindByName,
  formatPosixMode,
  getParentRemotePath,
  isBufferLikelyBinary,
  normalizeRemotePath,
  sortRemoteEntries,
  type RemoteDirectoryListing,
  type RemoteFileEntry,
  type RemoteFileReadResult,
  type RemoteFileType,
  type RemoteFileUploadResult,
  type RemoteFileWriteResult,
} from "./file-types";
import { getSshHostRecord } from "./store";
import type { SshHostRecord } from "./types";

const SFTP_SUBSYSTEM_UNSUPPORTED_RE =
  /unable to start sftp|subsystem|exit code 127|channel open failure|sftp.*not found/i;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function formatTime(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; message?: unknown };
  const msg =
    err instanceof Error ? err.message : typeof record.message === "string" ? record.message : "";
  return record.code === 3 || record.code === "EACCES" || /permission denied/i.test(msg);
}

function modeToFileType(mode: number): RemoteFileType {
  const typeBits = mode & 0o170000;
  if (typeBits === 0o040000) return "directory";
  if (typeBits === 0o100000) return "file";
  if (typeBits === 0o120000) return "symlink";
  return "other";
}

function parseLongnameOwnerGroup(longname?: string): { owner?: string; group?: string } {
  if (!longname) return {};
  // 典型格式: "-rw-r--r-- 1 root root 1234 Dec 17 20:00 file.txt"
  const parts = longname.trim().split(/\s+/);
  if (parts.length >= 4) {
    return { owner: parts[2], group: parts[3] };
  }
  return {};
}

export class FileTransferError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, options?: { statusCode?: number; code?: string }) {
    super(message);
    this.name = "FileTransferError";
    this.statusCode = options?.statusCode ?? 500;
    this.code = options?.code ?? "FILE_TRANSFER_ERROR";
  }
}

export type WriteFileOptions = {
  mode?: number;
  asRoot?: boolean;
  expectedMtime?: number;
  force?: boolean;
  reason?: string;
};

export type ReadFileOptions = {
  maxBytes?: number;
  allowTruncated?: boolean;
  asRoot?: boolean;
};

export type UploadStreamOptions = {
  expectedSha256?: string;
  asRoot?: boolean;
  reason?: string;
};

export type DownloadStreamResult = {
  stream: Readable;
  size?: number;
  filename: string;
  mimeType: string;
  transport: "sftp" | "exec";
  cleanup: () => void;
};

/**
 * 统一的远端文件传输与管理服务：
 * - 优先通过 SSHConnectionPool 复用的 SFTP 子系统进行二进制安全传输（支持零拷贝流式读写、原子重命名与 SHA-256 校验）；
 * - 针对精简嵌入式系统（如未安装 sftp-server 的 OpenWrt Dropbear）自动回退至 POSIX SSH Exec 通道；
 * - 支持受控 `sudo -n` 提权写入与读取，兼顾普通用户修改系统配置文件的需求；
 * - 所有变更与传输操作自动审计并记入 SshActivityStore (`file_transfer`)。
 */
export class SshFileTransferService {
  private readonly sftpCache = new WeakMap<Client, Promise<SFTPWrapper>>();
  private readonly sftpUnsupported = new WeakSet<Client>();

  private requireHost(hostId: string): SshHostRecord {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new FileTransferError("未找到指定的主机配置。", {
        statusCode: 404,
        code: "HOST_NOT_FOUND",
      });
    }
    return record;
  }

  private openAudit(
    record: SshHostRecord,
    reason: string,
    commandPreview: string,
    options?: { asRoot?: boolean; action?: string; filePath?: string; transport?: "sftp" | "exec" },
  ) {
    const act = sshActivityStore.openActivity({
      hostId: record.id,
      hostName: record.name,
      category: "files",
      kind: "task",
      reason,
      commandPreview,
      asRoot: Boolean(options?.asRoot),
      metadata: {
        action: options?.action,
        filePath: options?.filePath,
        transport: options?.transport,
      },
      initialTranscript: `[${formatTime()}] === ${reason} ===\n${commandPreview}\n`,
    });
    return act.id;
  }

  private finishAudit(activityId: string, ok: boolean, detail: string, error?: string): void {
    sshActivityStore.appendTranscript(
      activityId,
      `[${formatTime()}] ${ok ? "[完成]" : "[失败]"} ${detail}${error ? `: ${error}` : ""}\n`,
    );
    sshActivityStore.closeActivity(activityId, {
      status: ok ? "completed" : "failed",
      exitCode: ok ? 0 : 1,
      error,
    });
  }

  private async getSftpForClient(client: Client): Promise<SFTPWrapper | null> {
    if (this.sftpUnsupported.has(client)) {
      return null;
    }

    let pending = this.sftpCache.get(client);
    if (!pending) {
      pending = new Promise<SFTPWrapper>((resolve, reject) => {
        client.sftp((err, sftp) => {
          if (err || !sftp) {
            reject(err ?? new Error("无法启动 SFTP 子系统"));
            return;
          }
          const evict = () => {
            if (this.sftpCache.get(client) === pending) {
              this.sftpCache.delete(client);
            }
          };
          sftp.once("close", evict);
          sftp.once("end", evict);
          sftp.once("error", evict);
          resolve(sftp);
        });
      });
      this.sftpCache.set(client, pending);
    }

    try {
      return await pending;
    } catch (err) {
      this.sftpCache.delete(client);
      const msg = err instanceof Error ? err.message : String(err);
      if (SFTP_SUBSYSTEM_UNSUPPORTED_RE.test(msg)) {
        this.sftpUnsupported.add(client);
        return null;
      }
      throw err;
    }
  }

  private async withConnection<T>(
    record: SshHostRecord,
    fn: (client: Client, sftp: SFTPWrapper | null) => Promise<T>,
  ): Promise<T> {
    return sshConnectionPool.withHostExecSlot(record.id, async () => {
      const client = await sshConnectionPool.ensureClient(record);
      try {
        const sftp = await this.getSftpForClient(client);
        return await fn(client, sftp);
      } catch (err) {
        if (err instanceof FileTransferError) {
          throw err;
        }
        // 仅在底层通道断开类错误时重置长连接并重试一次，避免对权限/路径错误无意义重连
        const msg = err instanceof Error ? err.message : String(err);
        const isChannelBreak =
          /not connected|channel|socket|closed|ended|econnreset|etimedout/i.test(msg);
        if (!isChannelBreak) {
          throw err;
        }
        sshConnectionPool.invalidateClientIfSame(record.id, client, "文件通道异常，正在重连");
        const retryClient = await sshConnectionPool.ensureClient(record);
        const retrySftp = await this.getSftpForClient(retryClient);
        return fn(retryClient, retrySftp);
      }
    });
  }

  // ---------- SFTP Promise 封装 ----------

  private sftpRealpath(sftp: SFTPWrapper, p: string): Promise<string> {
    return new Promise((resolve, reject) => {
      sftp.realpath(p, (err, absPath) => (err ? reject(err) : resolve(absPath)));
    });
  }

  private sftpReaddir(sftp: SFTPWrapper, p: string): Promise<FileEntryWithStats[]> {
    return new Promise((resolve, reject) => {
      sftp.readdir(p, (err, list) => (err ? reject(err) : resolve(list)));
    });
  }

  private sftpStat(sftp: SFTPWrapper, p: string): Promise<Stats> {
    return new Promise((resolve, reject) => {
      sftp.stat(p, (err, stats) => (err ? reject(err) : resolve(stats)));
    });
  }

  private sftpLstat(sftp: SFTPWrapper, p: string): Promise<Stats> {
    return new Promise((resolve, reject) => {
      sftp.lstat(p, (err, stats) => (err ? reject(err) : resolve(stats)));
    });
  }

  private sftpReadlink(sftp: SFTPWrapper, p: string): Promise<string> {
    return new Promise((resolve, reject) => {
      sftp.readlink(p, (err, target) => (err ? reject(err) : resolve(target)));
    });
  }

  private sftpUnlink(sftp: SFTPWrapper, p: string): Promise<void> {
    return new Promise((resolve, reject) => {
      sftp.unlink(p, (err) => (err ? reject(err) : resolve()));
    });
  }

  private sftpRmdir(sftp: SFTPWrapper, p: string): Promise<void> {
    return new Promise((resolve, reject) => {
      sftp.rmdir(p, (err) => (err ? reject(err) : resolve()));
    });
  }

  private sftpMkdir(sftp: SFTPWrapper, p: string): Promise<void> {
    return new Promise((resolve, reject) => {
      sftp.mkdir(p, (err) => (err ? reject(err) : resolve()));
    });
  }

  private sftpChmod(sftp: SFTPWrapper, p: string, mode: number): Promise<void> {
    return new Promise((resolve, reject) => {
      sftp.chmod(p, mode, (err) => (err ? reject(err) : resolve()));
    });
  }

  private async sftpAtomicRename(
    sftp: SFTPWrapper,
    srcPath: string,
    destPath: string,
  ): Promise<void> {
    // 优先使用 OpenSSH posix-rename 扩展，支持原位原子覆盖
    try {
      await new Promise<void>((resolve, reject) => {
        sftp.ext_openssh_rename(srcPath, destPath, (err) => (err ? reject(err) : resolve()));
      });
      return;
    } catch {
      // 回退至标准 SFTP rename（若目标已存在则先删后改名）
    }
    try {
      await new Promise<void>((resolve, reject) => {
        sftp.rename(srcPath, destPath, (err) => (err ? reject(err) : resolve()));
      });
    } catch {
      await this.sftpUnlink(sftp, destPath).catch(() => {});
      await new Promise<void>((resolve, reject) => {
        sftp.rename(srcPath, destPath, (err) => (err ? reject(err) : resolve()));
      });
    }
  }

  private async resolveTargetPath(
    client: Client,
    sftp: SFTPWrapper | null,
    rawPath: string,
  ): Promise<{ resolvedPath: string; homePath?: string }> {
    const normalized = normalizeRemotePath(rawPath);
    let homePath: string | undefined;

    if (sftp) {
      try {
        homePath = await this.sftpRealpath(sftp, ".");
      } catch {
        homePath = undefined;
      }
      if (normalized === "~") {
        return { resolvedPath: homePath ?? "/", homePath };
      }
      if (normalized.startsWith("~/")) {
        const base = homePath ?? "/";
        return {
          resolvedPath: path.posix.join(base, normalized.slice(2)),
          homePath,
        };
      }
      return { resolvedPath: normalized, homePath };
    }

    const pwdRes = await execSshCommand(client, "pwd");
    homePath = pwdRes.stdout.trim() || "/";
    if (normalized === "~") {
      return { resolvedPath: homePath, homePath };
    }
    if (normalized.startsWith("~/")) {
      return {
        resolvedPath: path.posix.join(homePath, normalized.slice(2)),
        homePath,
      };
    }
    return { resolvedPath: normalized, homePath };
  }

  // ---------- 目录列表 ----------

  async listDirectory(hostId: string, dirPath = "~"): Promise<RemoteDirectoryListing> {
    const record = this.requireHost(hostId);

    return this.withConnection(record, async (client, sftp) => {
      const { resolvedPath, homePath } = await this.resolveTargetPath(client, sftp, dirPath);

      if (sftp) {
        let items: FileEntryWithStats[];
        try {
          items = await this.sftpReaddir(sftp, resolvedPath);
        } catch (err) {
          if (isPermissionDeniedError(err)) {
            throw new FileTransferError(`没有权限读取目录 ${resolvedPath}。`, {
              statusCode: 403,
              code: "EACCES",
            });
          }
          throw new FileTransferError(
            `读取目录 ${resolvedPath} 失败：${err instanceof Error ? err.message : String(err)}`,
            { statusCode: 400, code: "READDIR_FAILED" },
          );
        }

        const entries: RemoteFileEntry[] = await Promise.all(
          items
            .filter((item) => item.filename !== "." && item.filename !== "..")
            .map(async (item) => {
              const fullPath =
                resolvedPath === "/" ? `/${item.filename}` : `${resolvedPath}/${item.filename}`;
              const mode = item.attrs.mode ?? 0;
              const type = modeToFileType(mode);
              const { owner, group } = parseLongnameOwnerGroup(item.longname);
              const entry: RemoteFileEntry = {
                name: item.filename,
                path: fullPath,
                type,
                size: Number(item.attrs.size ?? 0),
                mode: mode & 0o7777,
                permissions: formatPosixMode(mode),
                uid: item.attrs.uid,
                gid: item.attrs.gid,
                owner,
                group,
                mtime: Number(item.attrs.mtime ?? 0) * 1000,
              };

              if (type === "symlink") {
                const [target, targetStat] = await Promise.all([
                  this.sftpReadlink(sftp, fullPath).catch(() => undefined),
                  this.sftpStat(sftp, fullPath).catch(() => undefined),
                ]);
                if (target) entry.linkTarget = target;
                if (targetStat) {
                  entry.isSymlinkToDir = modeToFileType(targetStat.mode ?? 0) === "directory";
                }
              }
              return entry;
            }),
        );

        return {
          hostId: record.id,
          path: resolvedPath,
          parentPath: getParentRemotePath(resolvedPath),
          homePath,
          transport: "sftp",
          entries: sortRemoteEntries(entries),
        };
      }

      // Exec 回退（兼容 OpenWrt Dropbear 等无 sftp-server 节点）
      const qDir = shellQuote(resolvedPath);
      const cmd = `LC_ALL=C ls -la --full-time ${qDir} 2>/dev/null || LC_ALL=C ls -la ${qDir}`;
      const res = await execSshCommand(client, cmd);
      if (res.code !== 0 && !res.stdout.trim()) {
        throw new FileTransferError(
          `读取目录 ${resolvedPath} 失败：${res.stderr.trim() || "无法访问目录"}`,
          { statusCode: 400, code: "READDIR_FAILED" },
        );
      }

      const entries = parseLsLaOutput(res.stdout, resolvedPath);
      return {
        hostId: record.id,
        path: resolvedPath,
        parentPath: getParentRemotePath(resolvedPath),
        homePath,
        transport: "exec",
        entries: sortRemoteEntries(entries),
      };
    });
  }

  // ---------- 文本读取（供 Monaco 编辑器与预览使用） ----------

  async readFileText(
    hostId: string,
    remotePath: string,
    options?: ReadFileOptions,
  ): Promise<RemoteFileReadResult> {
    const record = this.requireHost(hostId);
    const maxBytes = options?.maxBytes ?? MAX_TEXT_EDIT_BYTES;

    return this.withConnection(record, async (client, sftp) => {
      const { resolvedPath } = await this.resolveTargetPath(client, sftp, remotePath);
      const name = path.posix.basename(resolvedPath);
      const mimeType = detectMimeType(name);
      const language = detectMonacoLanguage(name);
      const previewKindByName = detectPreviewKindByName(name);

      if (sftp && !options?.asRoot) {
        let stats: Stats;
        try {
          stats = await this.sftpStat(sftp, resolvedPath);
        } catch (err) {
          if (isPermissionDeniedError(err)) {
            throw new FileTransferError(
              `没有权限读取文件 ${resolvedPath}，可尝试使用 sudo 读取。`,
              {
                statusCode: 403,
                code: "EACCES",
              },
            );
          }
          throw new FileTransferError(
            `无法获取文件信息：${err instanceof Error ? err.message : String(err)}`,
            { statusCode: 404, code: "ENOENT" },
          );
        }

        if (modeToFileType(stats.mode ?? 0) === "directory") {
          throw new FileTransferError("目标路径是一个目录，无法作为文件打开。", {
            statusCode: 400,
            code: "EISDIR",
          });
        }

        const totalSize = Number(stats.size ?? 0);
        if (previewKindByName !== "text") {
          return {
            path: resolvedPath,
            name,
            size: totalSize,
            mode: (stats.mode ?? 0) & 0o7777,
            permissions: formatPosixMode(stats.mode ?? 0),
            mtime: Number(stats.mtime ?? 0) * 1000,
            sha256: "",
            mimeType,
            previewKind: previewKindByName,
            language,
            isBinary: true,
            truncated: false,
            content: "",
            transport: "sftp",
          };
        }

        const limit = options?.allowTruncated
          ? Math.min(maxBytes, MAX_TEXT_PREVIEW_HEAD_BYTES)
          : maxBytes;
        if (totalSize > maxBytes && !options?.allowTruncated) {
          return {
            path: resolvedPath,
            name,
            size: totalSize,
            mode: (stats.mode ?? 0) & 0o7777,
            permissions: formatPosixMode(stats.mode ?? 0),
            mtime: Number(stats.mtime ?? 0) * 1000,
            sha256: "",
            mimeType,
            previewKind: "binary",
            language,
            isBinary: false,
            truncated: true,
            content: "",
            transport: "sftp",
          };
        }

        const readEnd = Math.min(totalSize, limit);
        const chunks: Buffer[] = [];
        try {
          await new Promise<void>((resolve, reject) => {
            const rs = sftp.createReadStream(resolvedPath, {
              start: 0,
              end: readEnd > 0 ? readEnd - 1 : 0,
            });
            rs.on("data", (chunk: Buffer) => {
              if (readEnd > 0) chunks.push(chunk);
            });
            rs.on("end", () => resolve());
            rs.on("error", (e: Error) => reject(e));
          });
        } catch (err) {
          if (isPermissionDeniedError(err)) {
            throw new FileTransferError(
              `没有权限读取文件 ${resolvedPath}，可尝试使用 sudo 读取。`,
              {
                statusCode: 403,
                code: "EACCES",
              },
            );
          }
          throw err;
        }

        const buf = Buffer.concat(chunks);
        const isBinary = isBufferLikelyBinary(buf);
        const sha256 = createHash("sha256").update(buf).digest("hex");

        return {
          path: resolvedPath,
          name,
          size: totalSize,
          mode: (stats.mode ?? 0) & 0o7777,
          permissions: formatPosixMode(stats.mode ?? 0),
          mtime: Number(stats.mtime ?? 0) * 1000,
          sha256,
          mimeType,
          previewKind: isBinary ? "binary" : "text",
          language,
          isBinary,
          truncated: totalSize > readEnd,
          content: isBinary ? "" : buf.toString("utf8"),
          transport: "sftp",
        };
      }

      // Exec 或 sudo 提权读取回退
      const qPath = shellQuote(resolvedPath);
      const prefix = options?.asRoot ? "sudo -n " : "";
      const statCmd = `${prefix}stat -c '%s %a %Y' ${qPath} 2>/dev/null || ${prefix}wc -c < ${qPath}`;
      const statRes = await execSshCommand(client, statCmd);
      if (statRes.code !== 0) {
        throw new FileTransferError(
          `无法读取文件 ${resolvedPath}：${statRes.stderr.trim() || "文件不存在或无权限"}`,
          { statusCode: 403, code: "READ_FAILED" },
        );
      }

      const statParts = statRes.stdout.trim().split(/\s+/);
      const totalSize = Number.parseInt(statParts[0] ?? "0", 10) || 0;
      const modeOct = Number.parseInt(statParts[1] ?? "644", 8) || 0o644;
      const mtimeMs = (Number.parseInt(statParts[2] ?? "0", 10) || 0) * 1000;

      if (previewKindByName !== "text") {
        return {
          path: resolvedPath,
          name,
          size: totalSize,
          mode: modeOct,
          permissions: formatPosixMode(modeOct),
          mtime: mtimeMs,
          sha256: "",
          mimeType,
          previewKind: previewKindByName,
          language,
          isBinary: true,
          truncated: false,
          content: "",
          transport: "exec",
        };
      }

      const limit = options?.allowTruncated
        ? Math.min(maxBytes, MAX_TEXT_PREVIEW_HEAD_BYTES)
        : maxBytes;
      if (totalSize > maxBytes && !options?.allowTruncated) {
        return {
          path: resolvedPath,
          name,
          size: totalSize,
          mode: modeOct,
          permissions: formatPosixMode(modeOct),
          mtime: mtimeMs,
          sha256: "",
          mimeType,
          previewKind: "binary",
          language,
          isBinary: false,
          truncated: true,
          content: "",
          transport: "exec",
        };
      }

      const readCmd = `${prefix}head -c ${limit} ${qPath} | base64`;
      const readRes = await execSshCommand(client, readCmd);
      if (readRes.code !== 0) {
        throw new FileTransferError(`读取文件内容失败：${readRes.stderr.trim() || "权限不足"}`, {
          statusCode: 403,
          code: "READ_FAILED",
        });
      }

      const buf = Buffer.from(readRes.stdout.replace(/\s+/g, ""), "base64");
      const isBinary = isBufferLikelyBinary(buf);
      const sha256 = createHash("sha256").update(buf).digest("hex");

      return {
        path: resolvedPath,
        name,
        size: totalSize,
        mode: modeOct,
        permissions: formatPosixMode(modeOct),
        mtime: mtimeMs,
        sha256,
        mimeType,
        previewKind: isBinary ? "binary" : "text",
        language,
        isBinary,
        truncated: totalSize > limit,
        content: isBinary ? "" : buf.toString("utf8"),
        transport: "exec",
      };
    });
  }

  // ---------- 文本写入 / 后端通用配置文件推送（原子写入 + SHA-256 + 冲突检测） ----------

  async writeFileText(
    hostId: string,
    remotePath: string,
    content: string,
    options?: WriteFileOptions,
  ): Promise<RemoteFileWriteResult> {
    const buf = Buffer.from(content, "utf8");
    return this.pushBuffer(hostId, remotePath, buf, options);
  }

  async pushBuffer(
    hostId: string,
    remotePath: string,
    buffer: Buffer,
    options?: WriteFileOptions,
  ): Promise<RemoteFileWriteResult> {
    const record = this.requireHost(hostId);
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const reason = options?.reason ?? `写入文件 ${remotePath}`;
    const activityId = this.openAudit(
      record,
      reason,
      `write ${remotePath} (${buffer.length} bytes, sha256=${sha256.slice(0, 12)}…)`,
      { asRoot: Boolean(options?.asRoot), action: "写入文件", filePath: remotePath },
    );

    try {
      const result = await this.withConnection(record, async (client, sftp) => {
        const { resolvedPath } = await this.resolveTargetPath(client, sftp, remotePath);

        // 乐观锁：若调用方传入了打开时的 mtime，检查远端是否已被他人修改
        if (options?.expectedMtime && !options.force && sftp) {
          const current = await this.sftpStat(sftp, resolvedPath).catch(() => null);
          if (current) {
            const currentMs = Number(current.mtime ?? 0) * 1000;
            if (Math.abs(currentMs - options.expectedMtime) > 1500) {
              throw new FileTransferError(
                "远端文件自打开后已被其他进程修改，请刷新确认后再保存（或强制覆盖）。",
                { statusCode: 409, code: "CONFLICT" },
              );
            }
          }
        }

        // 优先 SFTP 原位原子写（写临时文件 -> rename）
        if (sftp && !options?.asRoot) {
          const dir = path.posix.dirname(resolvedPath);
          const tmpPath = path.posix.join(dir, `.hnc-tmp-${randomUUID().slice(0, 12)}`);
          try {
            await new Promise<void>((resolve, reject) => {
              const ws = sftp.createWriteStream(tmpPath, {
                mode: options?.mode,
              });
              ws.on("close", () => resolve());
              ws.on("error", (e: Error) => reject(e));
              ws.end(buffer);
            });
            await this.sftpAtomicRename(sftp, tmpPath, resolvedPath);
            if (options?.mode !== undefined) {
              await this.sftpChmod(sftp, resolvedPath, options.mode).catch(() => {});
            }
            const finalStat = await this.sftpStat(sftp, resolvedPath).catch(() => null);
            return {
              path: resolvedPath,
              size: buffer.length,
              mtime: finalStat ? Number(finalStat.mtime ?? 0) * 1000 : Date.now(),
              sha256,
              usedSudo: false,
              transport: "sftp" as const,
            };
          } catch (err) {
            await this.sftpUnlink(sftp, tmpPath).catch(() => {});
            if (isPermissionDeniedError(err)) {
              throw new FileTransferError(
                `没有权限写入 ${resolvedPath}，请勾选「sudo 提权保存」重试。`,
                { statusCode: 403, code: "EACCES" },
              );
            }
            throw err;
          }
        }

        // Sudo 提权写 或 无 SFTP 子系统的 Exec 原子写
        const tmpRemote = `/tmp/.hnc-write-${randomUUID().slice(0, 12)}`;
        const qTmp = shellQuote(tmpRemote);
        const qTarget = shellQuote(resolvedPath);
        const qDir = shellQuote(path.posix.dirname(resolvedPath));
        const sudoPrefix = options?.asRoot ? "sudo -n " : "";
        const chmodCmd =
          options?.mode !== undefined
            ? ` && ${sudoPrefix}chmod ${options.mode.toString(8)} ${qTarget}`
            : "";

        // 通过 stdin 流式写入临时文件，避免命令行参数长度限制与特殊字符转义问题
        const writeRes = await execSshWithStdin(
          client,
          `cat > ${qTmp} && ${sudoPrefix}mkdir -p ${qDir} && ${sudoPrefix}mv -f ${qTmp} ${qTarget}${chmodCmd}`,
          buffer,
        );
        if (writeRes.code !== 0) {
          await execSshCommand(client, `rm -f ${qTmp}`).catch(() => {});
          throw new FileTransferError(
            `写入 ${resolvedPath} 失败：${writeRes.stderr.trim() || `退出码 ${writeRes.code}`}`,
            {
              statusCode: isPermissionDeniedError(new Error(writeRes.stderr)) ? 403 : 500,
              code: "WRITE_FAILED",
            },
          );
        }

        return {
          path: resolvedPath,
          size: buffer.length,
          mtime: Date.now(),
          sha256,
          usedSudo: Boolean(options?.asRoot),
          transport: "exec" as const,
        };
      });

      this.finishAudit(
        activityId,
        true,
        `已写入 ${result.path} (${result.size} bytes, ${result.transport}${result.usedSudo ? "+sudo" : ""})`,
      );
      return result;
    } catch (err) {
      this.finishAudit(
        activityId,
        false,
        `写入 ${remotePath} 失败`,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  // ---------- 零拷贝流式下载 / 媒体预览 ----------

  async createDownloadStream(hostId: string, remotePath: string): Promise<DownloadStreamResult> {
    const record = this.requireHost(hostId);
    const client = await sshConnectionPool.ensureClient(record);
    const sftp = await this.getSftpForClient(client);
    const { resolvedPath } = await this.resolveTargetPath(client, sftp, remotePath);
    const filename = path.posix.basename(resolvedPath);
    const mimeType = detectMimeType(filename);

    const activityId = this.openAudit(
      record,
      `下载文件 ${resolvedPath}`,
      `download ${resolvedPath}`,
      { action: "下载", filePath: resolvedPath, transport: sftp ? "sftp" : "exec" },
    );

    if (sftp) {
      let stats: Stats;
      try {
        stats = await this.sftpStat(sftp, resolvedPath);
      } catch (err) {
        this.finishAudit(
          activityId,
          false,
          `下载 ${resolvedPath} 失败`,
          err instanceof Error ? err.message : String(err),
        );
        throw new FileTransferError(
          `无法读取文件 ${resolvedPath}：${err instanceof Error ? err.message : String(err)}`,
          { statusCode: isPermissionDeniedError(err) ? 403 : 404, code: "DOWNLOAD_STAT_FAILED" },
        );
      }

      if (modeToFileType(stats.mode ?? 0) === "directory") {
        this.finishAudit(activityId, false, "目标是目录，不支持直接下载");
        throw new FileTransferError("目标路径是一个目录，暂不支持直接下载目录。", {
          statusCode: 400,
          code: "EISDIR",
        });
      }

      const rs = sftp.createReadStream(resolvedPath);
      let closed = false;
      const finalize = (ok: boolean, errMsg?: string) => {
        if (closed) return;
        closed = true;
        this.finishAudit(
          activityId,
          ok,
          ok ? `下载完成 (${stats.size} bytes, sftp)` : "下载中断",
          errMsg,
        );
      };

      rs.once("end", () => finalize(true));
      rs.once("error", (err: Error) => finalize(false, err.message));

      return {
        stream: rs,
        size: Number(stats.size ?? 0),
        filename,
        mimeType,
        transport: "sftp",
        cleanup: () => {
          if (!rs.destroyed) rs.destroy();
          finalize(true);
        },
      };
    }

    // Exec 流式下载回退
    const pass = new PassThrough();
    const qPath = shellQuote(resolvedPath);
    let closed = false;
    const finalize = (ok: boolean, errMsg?: string) => {
      if (closed) return;
      closed = true;
      this.finishAudit(activityId, ok, ok ? "下载完成 (exec)" : "下载失败", errMsg);
    };

    client.exec(`cat ${qPath}`, (err, channel) => {
      if (err) {
        finalize(false, err.message);
        pass.destroy(err);
        return;
      }
      channel.pipe(pass);
      channel.once("close", (code: number | null) => {
        if (code === 0 || code === null) {
          finalize(true);
        } else {
          finalize(false, `退出码 ${code}`);
        }
      });
      channel.once("error", (e: Error) => {
        finalize(false, e.message);
        pass.destroy(e);
      });
    });

    return {
      stream: pass,
      filename,
      mimeType,
      transport: "exec",
      cleanup: () => {
        if (!pass.destroyed) pass.destroy();
        finalize(true);
      },
    };
  }

  // ---------- 零拷贝流式上传（原子落盘 + SHA-256 完整性校验） ----------

  async uploadStream(
    hostId: string,
    remotePath: string,
    sourceStream: Readable,
    options?: UploadStreamOptions,
  ): Promise<RemoteFileUploadResult> {
    const record = this.requireHost(hostId);
    const reason = options?.reason ?? `上传文件 ${remotePath}`;
    const activityId = this.openAudit(record, reason, `upload -> ${remotePath}`, {
      asRoot: Boolean(options?.asRoot),
      action: "上传",
      filePath: remotePath,
    });

    const hash = createHash("sha256");
    let totalBytes = 0;

    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_UPLOAD_BYTES) {
          callback(
            new FileTransferError(
              `上传文件超过单文件上限（${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB）。`,
              { statusCode: 413, code: "FILE_TOO_LARGE" },
            ),
          );
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });

    try {
      const result = await this.withConnection(record, async (client, sftp) => {
        const { resolvedPath } = await this.resolveTargetPath(client, sftp, remotePath);
        const dir = path.posix.dirname(resolvedPath);
        const name = path.posix.basename(resolvedPath);

        if (sftp && !options?.asRoot) {
          const tmpPath = path.posix.join(dir, `.hnc-upload-${randomUUID().slice(0, 12)}`);
          try {
            const ws = sftp.createWriteStream(tmpPath);
            await pipeline(sourceStream, meter, ws);
            const sha256 = hash.digest("hex");

            if (
              options?.expectedSha256 &&
              options.expectedSha256.toLowerCase() !== sha256.toLowerCase()
            ) {
              await this.sftpUnlink(sftp, tmpPath).catch(() => {});
              throw new FileTransferError(
                "上传文件 SHA-256 校验不匹配，传输可能已损坏，已自动丢弃。",
                {
                  statusCode: 422,
                  code: "CHECKSUM_MISMATCH",
                },
              );
            }

            await this.sftpAtomicRename(sftp, tmpPath, resolvedPath);
            return {
              path: resolvedPath,
              name,
              size: totalBytes,
              sha256,
              verified: Boolean(options?.expectedSha256),
              transport: "sftp" as const,
            };
          } catch (err) {
            await this.sftpUnlink(sftp, tmpPath).catch(() => {});
            if (isPermissionDeniedError(err)) {
              throw new FileTransferError(`没有权限上传到目录 ${dir}。`, {
                statusCode: 403,
                code: "EACCES",
              });
            }
            throw err;
          }
        }

        // Exec / Sudo 流式上传回退
        const tmpRemote = `/tmp/.hnc-upload-${randomUUID().slice(0, 12)}`;
        const qTmp = shellQuote(tmpRemote);
        const qTarget = shellQuote(resolvedPath);
        const sudoPrefix = options?.asRoot ? "sudo -n " : "";

        await new Promise<void>((resolve, reject) => {
          client.exec(`cat > ${qTmp}`, (err, channel) => {
            if (err) {
              reject(err);
              return;
            }
            let stderr = "";
            channel.stderr.on("data", (d: Buffer) => {
              stderr += d.toString("utf8");
            });
            channel.once("close", (code: number | null) => {
              if (code === 0) resolve();
              else reject(new Error(stderr.trim() || `写入临时文件失败 (exit ${code})`));
            });
            pipeline(sourceStream, meter, channel).catch(reject);
          });
        });

        const sha256 = hash.digest("hex");
        if (
          options?.expectedSha256 &&
          options.expectedSha256.toLowerCase() !== sha256.toLowerCase()
        ) {
          await execSshCommand(client, `rm -f ${qTmp}`).catch(() => {});
          throw new FileTransferError("上传文件 SHA-256 校验不匹配，已自动丢弃。", {
            statusCode: 422,
            code: "CHECKSUM_MISMATCH",
          });
        }

        const mvRes = await execSshCommand(client, `${sudoPrefix}mv -f ${qTmp} ${qTarget}`);
        if (mvRes.code !== 0) {
          await execSshCommand(client, `rm -f ${qTmp}`).catch(() => {});
          throw new FileTransferError(`移动上传文件失败：${mvRes.stderr.trim() || "权限不足"}`, {
            statusCode: 403,
            code: "UPLOAD_MOVE_FAILED",
          });
        }

        return {
          path: resolvedPath,
          name,
          size: totalBytes,
          sha256,
          verified: Boolean(options?.expectedSha256),
          transport: "exec" as const,
        };
      });

      this.finishAudit(
        activityId,
        true,
        `已上传 ${result.path} (${result.size} bytes, sha256=${result.sha256.slice(0, 12)}…, ${result.transport})`,
      );
      return result;
    } catch (err) {
      this.finishAudit(
        activityId,
        false,
        `上传 ${remotePath} 失败`,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  // ---------- 目录/文件变更操作：mkdir / rename / delete / chmod ----------

  async mkdir(hostId: string, remotePath: string): Promise<{ path: string }> {
    const record = this.requireHost(hostId);
    const activityId = this.openAudit(record, `新建目录 ${remotePath}`, `mkdir ${remotePath}`, {
      action: "新建目录",
      filePath: remotePath,
    });
    try {
      const resolved = await this.withConnection(record, async (client, sftp) => {
        const { resolvedPath } = await this.resolveTargetPath(client, sftp, remotePath);
        if (sftp) {
          try {
            await this.sftpMkdir(sftp, resolvedPath);
            return resolvedPath;
          } catch (err) {
            if (isPermissionDeniedError(err)) {
              throw new FileTransferError(
                `没有权限在 ${path.posix.dirname(resolvedPath)} 创建目录。`,
                {
                  statusCode: 403,
                  code: "EACCES",
                },
              );
            }
            throw new FileTransferError(
              `创建目录失败：${err instanceof Error ? err.message : String(err)}`,
              { statusCode: 400, code: "MKDIR_FAILED" },
            );
          }
        }
        const res = await execSshCommand(client, `mkdir -p ${shellQuote(resolvedPath)}`);
        if (res.code !== 0) {
          throw new FileTransferError(`创建目录失败：${res.stderr.trim()}`, {
            statusCode: 400,
            code: "MKDIR_FAILED",
          });
        }
        return resolvedPath;
      });
      this.finishAudit(activityId, true, `已创建目录 ${resolved}`);
      return { path: resolved };
    } catch (err) {
      this.finishAudit(
        activityId,
        false,
        `创建目录失败`,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  async rename(
    hostId: string,
    oldPath: string,
    newPath: string,
  ): Promise<{ oldPath: string; newPath: string }> {
    const record = this.requireHost(hostId);
    const activityId = this.openAudit(
      record,
      `重命名/移动 ${oldPath} -> ${newPath}`,
      `mv ${oldPath} ${newPath}`,
      { action: "重命名", filePath: newPath },
    );
    try {
      const result = await this.withConnection(record, async (client, sftp) => {
        const { resolvedPath: src } = await this.resolveTargetPath(client, sftp, oldPath);
        const { resolvedPath: dst } = await this.resolveTargetPath(client, sftp, newPath);
        if (src === "/" || dst === "/") {
          throw new FileTransferError("禁止对根目录执行重命名操作。", {
            statusCode: 400,
            code: "FORBIDDEN_ROOT",
          });
        }
        if (sftp) {
          try {
            await this.sftpAtomicRename(sftp, src, dst);
            return { oldPath: src, newPath: dst };
          } catch (err) {
            if (isPermissionDeniedError(err)) {
              throw new FileTransferError(`没有权限重命名 ${src}。`, {
                statusCode: 403,
                code: "EACCES",
              });
            }
            throw new FileTransferError(
              `重命名失败：${err instanceof Error ? err.message : String(err)}`,
              { statusCode: 400, code: "RENAME_FAILED" },
            );
          }
        }
        const res = await execSshCommand(client, `mv -f ${shellQuote(src)} ${shellQuote(dst)}`);
        if (res.code !== 0) {
          throw new FileTransferError(`重命名失败：${res.stderr.trim()}`, {
            statusCode: 400,
            code: "RENAME_FAILED",
          });
        }
        return { oldPath: src, newPath: dst };
      });
      this.finishAudit(activityId, true, `已重命名为 ${result.newPath}`);
      return result;
    } catch (err) {
      this.finishAudit(
        activityId,
        false,
        `重命名失败`,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  async deletePath(
    hostId: string,
    remotePath: string,
    options?: { recursive?: boolean },
  ): Promise<{ path: string }> {
    const record = this.requireHost(hostId);
    const activityId = this.openAudit(
      record,
      `删除 ${remotePath}`,
      `rm${options?.recursive ? " -rf" : ""} ${remotePath}`,
      { action: "删除", filePath: remotePath },
    );
    try {
      const deletedPath = await this.withConnection(record, async (client, sftp) => {
        const { resolvedPath } = await this.resolveTargetPath(client, sftp, remotePath);
        if (resolvedPath === "/" || resolvedPath === "/root" || resolvedPath === "/home") {
          throw new FileTransferError("安全拦截：禁止删除系统关键根目录。", {
            statusCode: 400,
            code: "FORBIDDEN_DELETE",
          });
        }

        if (sftp) {
          const lstat = await this.sftpLstat(sftp, resolvedPath).catch((err) => {
            throw new FileTransferError(
              `无法找到目标 ${resolvedPath}：${err instanceof Error ? err.message : String(err)}`,
              { statusCode: 404, code: "ENOENT" },
            );
          });
          const ftype = modeToFileType(lstat.mode ?? 0);
          if (ftype === "directory") {
            try {
              await this.sftpRmdir(sftp, resolvedPath);
              return resolvedPath;
            } catch (err) {
              if (!options?.recursive) {
                throw new FileTransferError(
                  `删除目录失败（目录非空或无权限）：${err instanceof Error ? err.message : String(err)}`,
                  { statusCode: 400, code: "RMDIR_FAILED" },
                );
              }
              // 递归删除非空目录
              const rmRes = await execSshCommand(client, `rm -rf -- ${shellQuote(resolvedPath)}`);
              if (rmRes.code !== 0) {
                throw new FileTransferError(`递归删除目录失败：${rmRes.stderr.trim()}`, {
                  statusCode: 403,
                  code: "RM_FAILED",
                });
              }
              return resolvedPath;
            }
          }

          try {
            await this.sftpUnlink(sftp, resolvedPath);
            return resolvedPath;
          } catch (err) {
            if (isPermissionDeniedError(err)) {
              throw new FileTransferError(`没有权限删除 ${resolvedPath}。`, {
                statusCode: 403,
                code: "EACCES",
              });
            }
            throw err;
          }
        }

        const flag = options?.recursive ? "-rf" : "-f";
        const res = await execSshCommand(client, `rm ${flag} -- ${shellQuote(resolvedPath)}`);
        if (res.code !== 0) {
          throw new FileTransferError(`删除失败：${res.stderr.trim()}`, {
            statusCode: 403,
            code: "RM_FAILED",
          });
        }
        return resolvedPath;
      });
      this.finishAudit(activityId, true, `已删除 ${deletedPath}`);
      return { path: deletedPath };
    } catch (err) {
      this.finishAudit(
        activityId,
        false,
        `删除失败`,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  async chmod(
    hostId: string,
    remotePath: string,
    mode: number,
  ): Promise<{ path: string; mode: number }> {
    const record = this.requireHost(hostId);
    const oct = mode.toString(8);
    const activityId = this.openAudit(
      record,
      `修改权限 ${oct} ${remotePath}`,
      `chmod ${oct} ${remotePath}`,
      { action: "修改权限", filePath: remotePath },
    );
    try {
      const resolved = await this.withConnection(record, async (client, sftp) => {
        const { resolvedPath } = await this.resolveTargetPath(client, sftp, remotePath);
        if (sftp) {
          try {
            await this.sftpChmod(sftp, resolvedPath, mode);
            return resolvedPath;
          } catch (err) {
            if (isPermissionDeniedError(err)) {
              throw new FileTransferError(`没有权限修改 ${resolvedPath} 的权限。`, {
                statusCode: 403,
                code: "EACCES",
              });
            }
            throw err;
          }
        }
        const res = await execSshCommand(client, `chmod ${oct} ${shellQuote(resolvedPath)}`);
        if (res.code !== 0) {
          throw new FileTransferError(`修改权限失败：${res.stderr.trim()}`, {
            statusCode: 403,
            code: "CHMOD_FAILED",
          });
        }
        return resolvedPath;
      });
      this.finishAudit(activityId, true, `已将 ${resolved} 权限修改为 ${oct}`);
      return { path: resolved, mode };
    } catch (err) {
      this.finishAudit(
        activityId,
        false,
        `修改权限失败`,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }
}

function execSshWithStdin(
  client: Client,
  command: string,
  stdinData: Buffer,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, channel) => {
      if (err) {
        reject(err);
        return;
      }
      let stdout = "";
      let stderr = "";
      channel.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      channel.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      channel.on("close", (code: number | null) => {
        resolve({ stdout, stderr, code });
      });
      channel.on("error", (e: Error) => reject(e));
      channel.end(stdinData);
    });
  });
}

/**
 * 解析 `ls -la` 输出（供无 SFTP 子系统的精简设备回退使用）。
 */
export function parseLsLaOutput(stdout: string, baseDir: string): RemoteFileEntry[] {
  const entries: RemoteFileEntry[] = [];
  const lines = stdout.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("total ")) continue;
    // 匹配: drwxr-xr-x 2 root root 4096 2026-12-17 12:00:00.000 +0800 name
    // 或:   -rw-r--r-- 1 root root 1234 Dec 17 12:00 name
    const match = trimmed.match(
      /^([dlcbps-])([rwxstST-]{9})[@+.]?\s+\d+\s+(\S+)\s+(\S+)\s+(\d+)\s+(.+)$/,
    );
    if (!match) continue;

    const [, typeChar, permStr, owner, group, sizeStr, rest] = match;
    let namePart = "";
    let mtime = 0;

    // 尝试匹配 --full-time 格式: YYYY-MM-DD HH:MM:SS(.nnnn) +ZZZZ name
    const fullTimeMatch = rest.match(
      /^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+[+-]\d{4})\s+(.+)$/,
    );
    if (fullTimeMatch) {
      const parsed = Date.parse(fullTimeMatch[1]!);
      mtime = Number.isFinite(parsed) ? parsed : 0;
      namePart = fullTimeMatch[2]!;
    } else {
      // 标准 ls -la 格式: Mon DD HH:MM name 或 Mon DD YYYY name
      const stdMatch = rest.match(/^([A-Z][a-z]{2}\s+\d+\s+(?:\d{2}:\d{2}|\d{4}))\s+(.+)$/);
      if (!stdMatch) continue;
      namePart = stdMatch[2]!;
    }

    let name = namePart;
    let linkTarget: string | undefined;
    if (typeChar === "l") {
      const arrowIdx = namePart.indexOf(" -> ");
      if (arrowIdx !== -1) {
        name = namePart.slice(0, arrowIdx);
        linkTarget = namePart.slice(arrowIdx + 4);
      }
    }
    if (!name || name === "." || name === "..") continue;

    const type: RemoteFileType =
      typeChar === "d"
        ? "directory"
        : typeChar === "-"
          ? "file"
          : typeChar === "l"
            ? "symlink"
            : "other";

    const fullPath = baseDir === "/" ? `/${name}` : `${baseDir}/${name}`;
    entries.push({
      name,
      path: fullPath,
      type,
      size: Number.parseInt(sizeStr!, 10) || 0,
      mode: permStringToOctal(permStr!),
      permissions: permStr!,
      owner,
      group,
      mtime,
      linkTarget,
    });
  }

  return entries;
}

function permStringToOctal(perm: string): number {
  let mode = 0;
  if (perm[0] === "r") mode |= 0o400;
  if (perm[1] === "w") mode |= 0o200;
  if (perm[2] === "x" || perm[2] === "s") mode |= 0o100;
  if (perm[3] === "r") mode |= 0o040;
  if (perm[4] === "w") mode |= 0o020;
  if (perm[5] === "x" || perm[5] === "s") mode |= 0o010;
  if (perm[6] === "r") mode |= 0o004;
  if (perm[7] === "w") mode |= 0o002;
  if (perm[8] === "x" || perm[8] === "t") mode |= 0o001;
  return mode;
}

export const sshFileTransfer = new SshFileTransferService();
