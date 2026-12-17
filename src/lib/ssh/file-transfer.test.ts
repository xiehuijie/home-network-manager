import { describe, expect, it } from "vite-plus/test";

import { parseLsLaOutput } from "./file-transfer";
import {
  detectMonacoLanguage,
  detectPreviewKindByName,
  formatPosixMode,
  isBufferLikelyBinary,
  normalizeRemotePath,
  parseModeString,
  sanitizeEntryName,
  sortRemoteEntries,
} from "./file-types";

describe("remote file path & metadata utilities", () => {
  it("normalizes POSIX paths and blocks invalid control characters", () => {
    expect(normalizeRemotePath("")).toBe("/");
    expect(normalizeRemotePath("/etc/nginx//conf.d/")).toBe("/etc/nginx/conf.d");
    expect(normalizeRemotePath("/etc/nginx/../mihomo/config.yaml")).toBe("/etc/mihomo/config.yaml");
    expect(normalizeRemotePath("~")).toBe("~");
    expect(normalizeRemotePath("~/configs/./app.yaml")).toBe("~/configs/app.yaml");

    expect(() => normalizeRemotePath("/etc/\0passwd")).toThrow();
    expect(() => normalizeRemotePath("/etc/\npasswd")).toThrow();
    expect(() => normalizeRemotePath("~/../../etc/passwd")).toThrow();
  });

  it("sanitizes single entry names against traversal", () => {
    expect(sanitizeEntryName("config.yaml")).toBe("config.yaml");
    expect(() => sanitizeEntryName("..")).toThrow();
    expect(() => sanitizeEntryName("a/b")).toThrow();
    expect(() => sanitizeEntryName("a\\b")).toThrow();
    expect(() => sanitizeEntryName("   ")).toThrow();
  });

  it("formats and parses POSIX permissions", () => {
    expect(formatPosixMode(0o755)).toBe("rwxr-xr-x");
    expect(formatPosixMode(0o644)).toBe("rw-r--r--");
    expect(formatPosixMode(0o600)).toBe("rw-------");
    expect(parseModeString("644")).toBe(0o644);
    expect(parseModeString("0755")).toBe(0o755);
    expect(() => parseModeString("999")).toThrow();
  });

  it("detects Monaco languages and safe preview kinds", () => {
    expect(detectMonacoLanguage("config.yaml")).toBe("yaml");
    expect(detectMonacoLanguage("mihomo.service")).toBe("ini");
    expect(detectMonacoLanguage("Dockerfile")).toBe("dockerfile");
    expect(detectMonacoLanguage("deploy.sh")).toBe("shell");

    expect(detectPreviewKindByName("photo.webp")).toBe("image");
    expect(detectPreviewKindByName("manual.pdf")).toBe("pdf");
    expect(detectPreviewKindByName("archive.tar.gz")).toBe("binary");
    // 安全校验：HTML 和 SVG 不得作为同源富媒体直接渲染，需按文本/代码预览
    expect(detectPreviewKindByName("index.html")).toBe("text");
    expect(detectPreviewKindByName("icon.svg")).toBe("text");
  });

  it("detects binary vs UTF-8 text buffers", () => {
    expect(isBufferLikelyBinary(Buffer.from("server:\n  port: 8080\n中文注释\n", "utf8"))).toBe(
      false,
    );
    expect(isBufferLikelyBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a]))).toBe(true);
  });

  it("parses ls -la fallback output (full-time and standard) and sorts directories first", () => {
    const sample = [
      "total 24",
      "drwxr-xr-x 2 root root 4096 2026-12-17 12:00:00.000000000 +0800 conf.d",
      "-rw-r--r-- 1 root root 1024 2026-12-17 12:05:00.000000000 +0800 nginx.conf",
      "lrwxrwxrwx 1 root root   18 Dec 17 12:10 current -> /etc/nginx/conf.d",
    ].join("\n");

    const parsed = sortRemoteEntries(parseLsLaOutput(sample, "/etc/nginx"));
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({
      name: "conf.d",
      path: "/etc/nginx/conf.d",
      type: "directory",
      mode: 0o755,
    });
    expect(parsed[1]).toMatchObject({
      name: "current",
      type: "symlink",
      linkTarget: "/etc/nginx/conf.d",
    });
    expect(parsed[2]).toMatchObject({
      name: "nginx.conf",
      size: 1024,
      mode: 0o644,
    });
  });
});
