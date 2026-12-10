import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 按需维护 Aceternity UI / Magic UI 组件清单，保持子包精简与极致 Tree-Shaking。
 * 新增组件时只需在此追加一条 registry URL 即可随 install / upgrade 自动同步。
 */
const COMPONENTS = [
  {
    name: "floating-dock",
    url: "https://ui.aceternity.com/registry/floating-dock.json",
    outFile: "floating-dock.tsx",
  },
];

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(__dirname, "..");
const srcDir = join(pkgDir, "src");
const utilsFile = join(srcDir, "lib", "utils.ts");
const metaFile = join(srcDir, ".registry-meta.json");

const args = new Set(process.argv.slice(2));
const force = args.has("--force");

const allExist =
  existsSync(utilsFile) && COMPONENTS.every((item) => existsSync(join(srcDir, item.outFile)));

if (!force && allExist) {
  console.log("[aceternity-ui] Sources already synced. Run upgrade to refresh.");
  process.exit(0);
}

console.log(
  `[aceternity-ui] ${force ? "Upgrading" : "Downloading"} ${COMPONENTS.length} component(s)...`,
);

if (force && existsSync(srcDir)) {
  rmSync(srcDir, { recursive: true, force: true });
}
mkdirSync(dirname(utilsFile), { recursive: true });

// 写入组件依赖的轻量 cn 工具函数
writeFileSync(
  utilsFile,
  `import { clsx, type ClassValue } from "clsx";\nimport { twMerge } from "tailwind-merge";\n\nexport function cn(...inputs: ClassValue[]) {\n  return twMerge(clsx(inputs));\n}\n`,
  "utf8",
);

for (const item of COMPONENTS) {
  const response = await fetch(item.url);
  if (!response.ok) {
    throw new Error(`[aceternity-ui] Failed to fetch ${item.url}: HTTP ${response.status}`);
  }
  const registry = await response.json();
  const primary = Array.isArray(registry.files) ? registry.files[0] : null;
  if (!primary?.content) {
    throw new Error(`[aceternity-ui] Empty registry content for ${item.name}`);
  }

  // 将 shadcn 风格的 @/lib/utils 重写为子包内部相对路径，确保跨工作区独立可用与 Tree-Shaking
  const rewritten = String(primary.content)
    .replaceAll('"@/lib/utils"', '"./lib/utils"')
    .replaceAll("'@/lib/utils'", "'./lib/utils'");

  const dest = join(srcDir, item.outFile);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, rewritten, "utf8");
}

writeFileSync(
  metaFile,
  JSON.stringify(
    {
      components: COMPONENTS,
      syncedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
  "utf8",
);

console.log(
  `[aceternity-ui] Synced ${COMPONENTS.length} component(s) into packages/aceternity-ui/src.`,
);
