import { execSync } from "node:child_process";
import { hostname } from "node:os";

export type RecentCommitItem = {
  shortSha: string;
  message: string;
  date: string;
  author: string;
};

export type AppAboutInfo = {
  appName: string;
  version: string;
  mode: "development" | "production";
  build: {
    commitSha: string;
    commitShort: string;
    branch: string;
    commitTime: string;
    commitMessage: string;
    buildTime: string;
    buildTarget: string;
    dirty: boolean;
  };
  runtime: {
    nodeVersion: string;
    nextVersion: string;
    reactVersion: string;
    platform: string;
    arch: string;
    hostname: string;
    uptimeSeconds: number;
    memoryRssMb: number;
    dataDir: string;
    previewProxyPort: string;
  };
  devInfo?: {
    dirtyFilesCount: number;
    recentCommits: RecentCommitItem[];
    cwd: string;
  };
};

function tryGit(command: string): string {
  try {
    return execSync(command, {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 2500,
    }).trim();
  } catch {
    return "";
  }
}

export function parseRecentCommits(raw: string): RecentCommitItem[] {
  const items: RecentCommitItem[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\u001f");
    if (parts.length < 4) continue;
    items.push({
      shortSha: parts[0] ?? "",
      date: parts[1] ?? "",
      author: parts[2] ?? "",
      message: parts[3] ?? "",
    });
  }
  return items;
}

/**
 * 获取当前应用的构建元数据与运行环境信息：
 * - 生产模式：直接读取 next.config.ts 编译期注入到产物中的 APP_BUILD_* 元数据；
 * - 开发模式：实时读取当前本地 Git 工作区信息（最新提交、分支、未提交变更数、最近提交列表等）。
 */
export function getAppAboutInfo(): AppAboutInfo {
  const isDev = process.env.NODE_ENV !== "production";

  let commitSha = process.env.APP_BUILD_COMMIT_SHA ?? "";
  let commitShort = process.env.APP_BUILD_COMMIT_SHORT ?? "";
  let branch = process.env.APP_BUILD_BRANCH ?? "";
  let commitTime = process.env.APP_BUILD_COMMIT_TIME ?? "";
  let commitMessage = process.env.APP_BUILD_COMMIT_MESSAGE ?? "";
  const buildTime = process.env.APP_BUILD_TIME ?? "";
  let buildTarget = process.env.APP_BUILD_TARGET ?? (isDev ? "dev-server" : "production");
  let dirty = process.env.APP_BUILD_DIRTY === "true";

  let devInfo: AppAboutInfo["devInfo"];

  if (isDev) {
    const liveSha = tryGit("git rev-parse HEAD");
    const liveBranch = tryGit("git rev-parse --abbrev-ref HEAD");
    const liveTime = tryGit("git log -1 --format=%cI");
    const liveMsg = tryGit("git log -1 --format=%s");
    const porcelain = tryGit("git status --porcelain");
    const dirtyLines = porcelain ? porcelain.split(/\r?\n/).filter(Boolean) : [];
    const recentRaw = tryGit("git log -n 5 --format=%h%x1f%cI%x1f%an%x1f%s");

    if (liveSha) {
      commitSha = liveSha;
      commitShort = liveSha.slice(0, 7);
    }
    if (liveBranch) branch = liveBranch;
    if (liveTime) commitTime = liveTime;
    if (liveMsg) commitMessage = liveMsg;
    dirty = dirtyLines.length > 0;
    buildTarget = "next-dev";

    devInfo = {
      dirtyFilesCount: dirtyLines.length,
      recentCommits: parseRecentCommits(recentRaw),
      cwd: process.cwd(),
    };
  }

  return {
    appName: "Home Network Console",
    version: process.env.APP_BUILD_VERSION || "0.1.0",
    mode: isDev ? "development" : "production",
    build: {
      commitSha,
      commitShort: commitShort || (commitSha ? commitSha.slice(0, 7) : ""),
      branch,
      commitTime,
      commitMessage,
      buildTime,
      buildTarget,
      dirty,
    },
    runtime: {
      nodeVersion: process.version,
      nextVersion: process.env.APP_BUILD_NEXT_VERSION || "16.5.1",
      reactVersion: process.env.APP_BUILD_REACT_VERSION || "19.3.1",
      platform: process.platform,
      arch: process.arch,
      hostname: hostname(),
      uptimeSeconds: Math.floor(process.uptime()),
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      dataDir: process.env.DATA_DIR?.trim() || "./data",
      previewProxyPort: process.env.PREVIEW_PROXY_PORT?.trim() || "3001",
    },
    devInfo,
  };
}
