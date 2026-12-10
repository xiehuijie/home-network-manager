import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  serverExternalPackages: ["ssh2", "cpu-features"],
  transpilePackages: ["@home-network/liquid-glass", "@home-network/aceternity-ui"],
  experimental: {
    agentFeedback: true,
    optimizePackageImports: [
      "@home-network/liquid-glass",
      "@home-network/aceternity-ui",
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
