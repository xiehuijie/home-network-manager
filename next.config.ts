import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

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
  allowedDevOrigins: ["127.0.0.1", ...getLocalLanIpv4Origins(), "192.168.100.*"],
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
