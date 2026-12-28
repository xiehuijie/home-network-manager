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
  poweredByHeader: false,
  // 只做低风险加固头，不上完整 CSP（会打断 WebGL2 折射 / xterm / Tailwind 内联样式）
  async headers() {
    const securityHeaders: Array<{ key: string; value: string }> = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "DENY" },
      // 与 X-Frame-Options 双保险：现代浏览器以 CSP frame-ancestors 为准
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    // HSTS 默认关闭：①内网直连与②裸 IP 入口都是纯 HTTP，
    // 无条件下发会把浏览器永久升级到 HTTPS 从而彻底打不开面板。
    // 仅在确认入口为纯 HTTPS（反代终结 TLS）时用 SECURITY_HEADERS_HSTS=true 打开。
    if (process.env.SECURITY_HEADERS_HSTS === "true") {
      securityHeaders.push({
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains",
      });
    }
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  transpilePackages: ["@home-network/liquid-glass", "@home-network/magic-ui"],
  experimental: {
    agentFeedback: true,
    optimizePackageImports: [
      "@home-network/liquid-glass",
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
