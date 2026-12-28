import { createHash, timingSafeEqual } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  BACKUP_FLAG_GZIP,
  BACKUP_HEADER_BYTES,
  BACKUP_MAGIC,
  BACKUP_WIRE_VERSION,
  MAX_BACKUP_UNCOMPRESSED_BYTES,
  type BackupDocumentV1,
  type ParsedBackupBinaryHeader,
} from "./types";

/**
 * 将结构化备份文档编码为 64 字节定长魔术头 + Gzip 压缩体的 `*.bin` 二进制缓冲。
 */
export function encodeBackupBinary(
  doc: BackupDocumentV1,
  options?: { compress?: boolean; exportedAtMs?: number },
): Buffer {
  const compress = options?.compress ?? true;
  const rawBuffer = Buffer.from(JSON.stringify(doc), "utf8");

  if (rawBuffer.byteLength > MAX_BACKUP_UNCOMPRESSED_BYTES) {
    throw new Error(
      `备份原始数据体积（${rawBuffer.byteLength} 字节）超出安全上限（${MAX_BACKUP_UNCOMPRESSED_BYTES} 字节）。`,
    );
  }

  const sha256Digest = createHash("sha256").update(rawBuffer).digest();
  const bodyBuffer = compress ? gzipSync(rawBuffer, { level: 6 }) : rawBuffer;
  const flags = compress ? BACKUP_FLAG_GZIP : 0;

  const parsedTs = Date.parse(doc.exportedAt);
  const exportedAtMs =
    options?.exportedAtMs ?? (Number.isFinite(parsedTs) && parsedTs >= 0 ? parsedTs : Date.now());

  const header = Buffer.alloc(BACKUP_HEADER_BYTES);
  BACKUP_MAGIC.copy(header, 0);
  header.writeUInt16BE(BACKUP_WIRE_VERSION, 8);
  header.writeUInt16BE(flags, 10);
  header.writeUInt32BE(doc.schemaVersion >>> 0, 12);
  header.writeBigUInt64BE(BigInt(Math.floor(exportedAtMs)), 16);
  header.writeUInt32BE(rawBuffer.byteLength >>> 0, 24);
  header.writeUInt32BE(bodyBuffer.byteLength >>> 0, 28);
  sha256Digest.copy(header, 32);

  return Buffer.concat([header, bodyBuffer]);
}

/**
 * 仅解析并校验 64 字节定长二进制文件头（O(1) 快速失败，不执行解压）。
 */
export function inspectBackupBinaryHeader(buffer: Buffer): ParsedBackupBinaryHeader {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < BACKUP_HEADER_BYTES) {
    throw new Error("无效的备份文件：文件体积过小或已损坏，缺少有效的二进制文件头。");
  }

  const magic = buffer.subarray(0, 8);
  if (!timingSafeEqual(magic, BACKUP_MAGIC)) {
    throw new Error(
      "无效的备份文件：未检测到合法的控制台备份魔术头（请上传本系统导出的 .bin 文件）。",
    );
  }

  const wireVersion = buffer.readUInt16BE(8);
  if (wireVersion !== BACKUP_WIRE_VERSION) {
    throw new Error(
      `不支持的备份容器协议版本（v${wireVersion}），当前控制台仅支持容器协议 v${BACKUP_WIRE_VERSION}。`,
    );
  }

  const flags = buffer.readUInt16BE(10);
  const unknownFlags = flags & ~BACKUP_FLAG_GZIP;
  if (unknownFlags !== 0) {
    throw new Error(
      `备份文件包含未知编码标志位（0x${flags.toString(16)}），请升级控制台版本后重试。`,
    );
  }

  const schemaVersion = buffer.readUInt32BE(12);
  if (schemaVersion <= 0) {
    throw new Error(`备份文件声明了非法的数据版本号（v${schemaVersion}）。`);
  }

  const exportedAtMsBig = buffer.readBigUInt64BE(16);
  const exportedAtMs = Number(exportedAtMsBig);
  const rawByteLength = buffer.readUInt32BE(24);
  const bodyByteLength = buffer.readUInt32BE(28);
  const sha256Hex = buffer.subarray(32, 64).toString("hex");

  const actualBodyLength = buffer.byteLength - BACKUP_HEADER_BYTES;
  if (actualBodyLength !== bodyByteLength) {
    throw new Error(
      `备份文件已截断或被破坏：文件头声明数据体 ${bodyByteLength} 字节，实际读取到 ${actualBodyLength} 字节。`,
    );
  }

  if (rawByteLength <= 0 || rawByteLength > MAX_BACKUP_UNCOMPRESSED_BYTES) {
    throw new Error(
      `备份文件声明的原始数据体积（${rawByteLength} 字节）超出安全限制，已拒绝解压。`,
    );
  }

  return {
    wireVersion,
    flags,
    compressed: (flags & BACKUP_FLAG_GZIP) !== 0,
    schemaVersion,
    exportedAtMs,
    rawByteLength,
    bodyByteLength,
    sha256Hex,
  };
}

/**
 * 完整解码 `*.bin` 二进制备份包：头部校验 -> 防炸弹解压 -> 严格 SHA-256 摘要比对 -> JSON 解析。
 */
export function decodeBackupBinary(
  buffer: Buffer,
  options?: { maxSupportedSchemaVersion?: number },
): { header: ParsedBackupBinaryHeader; rawJson: unknown } {
  const header = inspectBackupBinaryHeader(buffer);

  if (
    options?.maxSupportedSchemaVersion !== undefined &&
    header.schemaVersion > options.maxSupportedSchemaVersion
  ) {
    throw new Error(
      `该备份包的数据版本为 v${header.schemaVersion}，高于当前控制台支持的版本 v${options.maxSupportedSchemaVersion}。为避免配置字段丢失，请先升级控制台镜像后再执行导入。`,
    );
  }

  const bodySlice = buffer.subarray(BACKUP_HEADER_BYTES);
  let rawBuffer: Buffer;

  if (header.compressed) {
    try {
      rawBuffer = gunzipSync(bodySlice, {
        maxOutputLength: Math.min(header.rawByteLength, MAX_BACKUP_UNCOMPRESSED_BYTES),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Gzip 解压异常";
      throw new Error(`备份文件解压失败（可能已损坏或超出解压安全上限）：${reason}`);
    }
  } else {
    rawBuffer = bodySlice;
  }

  if (rawBuffer.byteLength !== header.rawByteLength) {
    throw new Error(
      `备份文件校验失败：解压后实际长度（${rawBuffer.byteLength} 字节）与文件头声明（${header.rawByteLength} 字节）不符。`,
    );
  }

  const actualSha256 = createHash("sha256").update(rawBuffer).digest();
  const expectedSha256 = buffer.subarray(32, 64);
  if (!timingSafeEqual(actualSha256, expectedSha256)) {
    throw new Error("备份文件完整性校验（SHA-256）未通过：文件内容已损坏或被篡改。");
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawBuffer.toString("utf8")) as unknown;
  } catch {
    throw new Error("备份文件内部数据结构无法解析为有效的 JSON 文档。");
  }

  return { header, rawJson };
}
