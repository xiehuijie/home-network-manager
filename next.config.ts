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
