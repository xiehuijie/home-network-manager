import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { NextConfig } from "next";

function readPackageMeta(): { version: string; nextVersion: string; reactVersion: string } {
  try {
    const raw = readFileSync(join(process.cwd(), "package.json"), "utf8");
    const pkg = JSON.parse(raw) as {
      version?: string;
      dependencies?: Record<string, string>;
    };
    return {
      version: pkg.version ?? "0.0.0",
      nextVersion: pkg.dependencies?.next ?? "unknown",
      reactVersion: pkg.dependencies?.react ?? "unknown",
    };
  } catch {
    return { version: "0.0.0", nextVersion: "unknown", reactVersion: "unknown" };
  }
}

function tryGit(command: string): string {
  try {
    return execSync(command, {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 3000,
    }).trim();
  } catch {
    return "";
  }
}

function collectBuildMetadata(): Record<string, string> {
  const pkg = readPackageMeta();
  const commitSha =
    process.env.BUILD_COMMIT_SHA?.trim() ||
    process.env.GITHUB_SHA?.trim() ||
    tryGit("git rev-parse HEAD");
  const commitShort = commitSha ? commitSha.slice(0, 7) : "";
  const branch =
    process.env.BUILD_BRANCH?.trim() ||
    process.env.GITHUB_REF_NAME?.trim() ||
    tryGit("git rev-parse --abbrev-ref HEAD");
  const commitTime = process.env.BUILD_COMMIT_TIME?.trim() || tryGit("git log -1 --format=%cI");
  const commitMessage =
    process.env.BUILD_COMMIT_MESSAGE?.trim() || tryGit("git log -1 --format=%s");
  const buildTime = process.env.BUILD_TIME?.trim() || new Date().toISOString();
  const dirty =
    process.env.BUILD_DIRTY?.trim() || (tryGit("git status --porcelain") ? "true" : "false");
  const buildTarget =
    process.env.BUILD_TARGET?.trim() || (process.env.GITHUB_ACTIONS ? "github-actions" : "local");

  return {
    APP_BUILD_VERSION: pkg.version,
    APP_BUILD_NEXT_VERSION: pkg.nextVersion,
    APP_BUILD_REACT_VERSION: pkg.reactVersion,
    APP_BUILD_COMMIT_SHA: commitSha,
    APP_BUILD_COMMIT_SHORT: commitShort,
    APP_BUILD_BRANCH: branch,
    APP_BUILD_COMMIT_TIME: commitTime,
    APP_BUILD_COMMIT_MESSAGE: commitMessage,
    APP_BUILD_TIME: buildTime,
    APP_BUILD_DIRTY: dirty,
    APP_BUILD_TARGET: buildTarget,
  };
}

const buildMetadataEnv = collectBuildMetadata();

function getLocalLanIpv4Origins(): string[] {
  const addresses = new Set<string>();
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) {
        addresses.add(entry.address);
      }
    }
  }
  return [...addresses];
}

const nextConfig: NextConfig = {
  output: "standalone",
  env: buildMetadataEnv,
  generateBuildId: async () => {
    const shortSha = buildMetadataEnv.APP_BUILD_COMMIT_SHORT;
    return shortSha ? `build-${shortSha}` : `build-${Date.now()}`;
  },
  allowedDevOrigins: [
    "127.0.0.1",
    ...getLocalLanIpv4Origins(),
    "192.168.100.*",
    "home-net.geek213.cn",
  ],
  /* config options here */
  serverExternalPackages: ["ssh2", "cpu-features", "acme-client"],
  transpilePackages: [
    "@home-network/liquid-glass",
    "@home-network/aceternity-ui",
    "@home-network/magic-ui",
  ],
  experimental: {
    agentFeedback: true,
    optimizePackageImports: [
      "@home-network/liquid-glass",
      "@home-network/aceternity-ui",
      "@home-network/magic-ui",
      "@tabler/icons-react",
    ],
  },
  reactCompiler: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
