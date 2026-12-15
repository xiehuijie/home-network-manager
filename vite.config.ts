import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [
      "packages/liquid-glass/src/**",
      "packages/aceternity-ui/src/**",
      "packages/magic-ui/src/**",
      "**/node_modules/**",
    ],
  },
  lint: {
    ignorePatterns: [
      "packages/liquid-glass/src/**",
      "packages/aceternity-ui/src/**",
      "packages/magic-ui/src/**",
      "**/node_modules/**",
    ],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});
