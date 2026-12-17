import path from "node:path";

export type RemoteFileType = "file" | "directory" | "symlink" | "other";

export type FilePreviewKind = "text" | "image" | "pdf" | "audio" | "video" | "binary";

export type RemoteFileEntry = {
  name: string;
  path: string;
  type: RemoteFileType;
  size: number;
  /** POSIX 八进制权限，如 0o644 */
  mode: number;
  /** 可读权限字符串，如 rw-r--r-- */
  permissions: string;
  uid?: number;
  gid?: number;
  owner?: string;
  group?: string;
  /** 修改时间（毫秒时间戳） */
  mtime: number;
  /** 若为符号链接，尽可能记录目标路径 */
  linkTarget?: string;
  /** 若为符号链接，是否指向目录 */
  isSymlinkToDir?: boolean;
};

export type RemoteDirectoryListing = {
  hostId: string;
  path: string;
  parentPath: string | null;
  homePath?: string;
  transport: "sftp" | "exec";
  entries: RemoteFileEntry[];
};

export type RemoteFileReadResult = {
  path: string;
  name: string;
  size: number;
  mode: number;
  permissions: string;
  mtime: number;
  sha256: string;
  mimeType: string;
  previewKind: FilePreviewKind;
  language: string;
  isBinary: boolean;
  truncated: boolean;
  content: string;
  transport: "sftp" | "exec";
};

export type RemoteFileWriteResult = {
  path: string;
  size: number;
  mtime: number;
  sha256: string;
  usedSudo: boolean;
  transport: "sftp" | "exec";
};

export type RemoteFileUploadResult = {
  path: string;
  name: string;
  size: number;
  sha256: string;
  verified: boolean;
  transport: "sftp" | "exec";
};

/** 文本编辑器在线读取/编辑上限（2 MB） */
export const MAX_TEXT_EDIT_BYTES = 2 * 1024 * 1024;

/** 文本强制预览上限（512 KB） */
export const MAX_TEXT_PREVIEW_HEAD_BYTES = 512 * 1024;

/** 单文件流式上传上限（512 MB） */
export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

/**
 * 规范化远端 POSIX 路径，防止控制字符、空字节注入与畸形路径。
 */
export function normalizeRemotePath(input: string): string {
  if (typeof input !== "string") {
    throw new Error("文件路径无效。");
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return "/";
  }
  if (trimmed.includes("\0") || /[\r\n]/.test(trimmed)) {
    throw new Error("文件路径包含非法控制字符。");
  }
  if (trimmed === "~") {
    return "~";
  }
  if (trimmed.startsWith("~/")) {
    const rest = path.posix.normalize(trimmed.slice(2));
    if (rest === "." || rest === "") return "~";
    if (rest.startsWith("..")) {
      throw new Error("路径越界，请使用绝对路径。");
    }
    return `~/${rest}`;
  }

  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const normalized = path.posix.normalize(withLeadingSlash);
  if (normalized.length > 1 && normalized.endsWith("/")) {
    return normalized.slice(0, -1);
  }
  return normalized || "/";
}

/**
 * 校验单个文件名或目录名（禁止包含 `/`、`..`、空字节与换行符）。
 */
export function sanitizeEntryName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    throw new Error("文件名无效。");
  }
  if (
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    /[\r\n]/.test(trimmed)
  ) {
    throw new Error("文件名不能包含路径分隔符或控制字符。");
  }
  return trimmed;
}

export function getParentRemotePath(normalizedPath: string): string | null {
  if (normalizedPath === "/" || normalizedPath === "~") {
    return null;
  }
  const parent = path.posix.dirname(normalizedPath);
  return parent === normalizedPath ? null : parent;
}

export function formatPosixMode(mode: number): string {
  const perm = mode & 0o777;
  const bits = [
    perm & 0o400 ? "r" : "-",
    perm & 0o200 ? "w" : "-",
    perm & 0o100 ? "x" : "-",
    perm & 0o040 ? "r" : "-",
    perm & 0o020 ? "w" : "-",
    perm & 0o010 ? "x" : "-",
    perm & 0o004 ? "r" : "-",
    perm & 0o002 ? "w" : "-",
    perm & 0o001 ? "x" : "-",
  ];
  return bits.join("");
}

export function parseModeString(raw: string): number {
  const cleaned = raw.trim().replace(/^0o/i, "");
  if (!/^[0-7]{3,4}$/.test(cleaned)) {
    throw new Error("权限格式无效，请输入 3~4 位八进制数（例如 644 或 0755）。");
  }
  return Number.parseInt(cleaned, 8);
}

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".avif",
]);

const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv"]);

const BINARY_EXTENSIONS = new Set([
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".zst",
  ".deb",
  ".rpm",
  ".apk",
  ".iso",
  ".img",
  ".bin",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".mmdb",
  ".metadb",
  ".dat",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pyc",
  ".class",
  ".jar",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".json": "application/json; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".conf": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".html": "text/plain; charset=utf-8",
  ".htm": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
};

const MONACO_LANG_BY_EXT: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".json": "json",
  ".jsonc": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "ini",
  ".ini": "ini",
  ".cfg": "ini",
  ".conf": "ini",
  ".service": "ini",
  ".timer": "ini",
  ".socket": "ini",
  ".mount": "ini",
  ".env": "ini",
  ".properties": "ini",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".fish": "shell",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".hpp": "cpp",
  ".java": "java",
  ".rb": "ruby",
  ".php": "php",
  ".lua": "lua",
  ".sql": "sql",
  ".md": "markdown",
  ".markdown": "markdown",
  ".html": "html",
  ".htm": "html",
  ".xml": "xml",
  ".svg": "xml",
  ".css": "css",
  ".scss": "scss",
  ".less": "less",
  ".dockerfile": "dockerfile",
  ".nginx": "ini",
  ".log": "plaintext",
  ".txt": "plaintext",
  ".pem": "plaintext",
  ".crt": "plaintext",
  ".key": "plaintext",
  ".pub": "plaintext",
};

const MONACO_LANG_BY_BASENAME: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  ".bashrc": "shell",
  ".zshrc": "shell",
  ".profile": "shell",
  ".bash_profile": "shell",
  ".env": "ini",
  ".gitignore": "plaintext",
  ".dockerignore": "plaintext",
  hosts: "plaintext",
  fstab: "plaintext",
  crontab: "plaintext",
  passwd: "plaintext",
  "nginx.conf": "ini",
  sshd_config: "ini",
  ssh_config: "ini",
};

export function detectMimeType(filename: string): string {
  const ext = path.posix.extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function detectMonacoLanguage(filename: string): string {
  const lowerBase = path.posix.basename(filename).toLowerCase();
  if (MONACO_LANG_BY_BASENAME[lowerBase]) {
    return MONACO_LANG_BY_BASENAME[lowerBase];
  }
  const ext = path.posix.extname(lowerBase);
  if (ext && MONACO_LANG_BY_EXT[ext]) {
    return MONACO_LANG_BY_EXT[ext];
  }
  return "plaintext";
}

/**
 * 基于文件名推断预览类型（注意：HTML/SVG 为防止同源 XSS 一律按文本/代码预览，不作为同源富媒体直接渲染）。
 */
export function detectPreviewKindByName(filename: string): FilePreviewKind {
  const ext = path.posix.extname(filename).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (BINARY_EXTENSIONS.has(ext)) return "binary";
  return "text";
}

/**
 * 检测二进制内容（检查前 8KB 是否包含 NUL 字节或高比例不可打印控制字符）。
 */
export function isBufferLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  if (sampleLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const byte = buf[i]!;
    if (byte === 0) return true;
    // 允许 TAB(9), LF(10), CR(13), ESC(27)
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 27) {
      suspicious += 1;
    }
  }
  return suspicious / sampleLen > 0.15;
}

export function sortRemoteEntries(entries: RemoteFileEntry[]): RemoteFileEntry[] {
  return [...entries].sort((a, b) => {
    const aIsDir = a.type === "directory" || Boolean(a.isSymlinkToDir);
    const bIsDir = b.type === "directory" || Boolean(b.isSymlinkToDir);
    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}
