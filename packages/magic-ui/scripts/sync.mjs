import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Magic UI 按需拉取组件清单：每个组件均通过独立子路径导出，支持完整 Tree-Shaking。
 */
const COMPONENTS = [
  {
    name: "number-ticker",
    url: "https://magicui.design/r/number-ticker.json",
    outFile: "number-ticker.tsx",
  },
  {
    name: "border-beam",
    url: "https://magicui.design/r/border-beam.json",
    outFile: "border-beam.tsx",
  },
  {
    name: "magic-card",
    url: "https://magicui.design/r/magic-card.json",
    outFile: "magic-card.tsx",
  },
  {
    name: "animated-list",
    url: "https://magicui.design/r/animated-list.json",
    outFile: "animated-list.tsx",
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
  console.log("[magic-ui] Sources already synced. Run upgrade to refresh.");
  process.exit(0);
}

console.log(
  `[magic-ui] ${force ? "Upgrading" : "Downloading"} ${COMPONENTS.length} component(s)...`,
);

if (force && existsSync(srcDir)) {
  rmSync(srcDir, { recursive: true, force: true });
}
mkdirSync(dirname(utilsFile), { recursive: true });

writeFileSync(
  utilsFile,
  `import { clsx, type ClassValue } from "clsx";\nimport { twMerge } from "tailwind-merge";\n\nexport function cn(...inputs: ClassValue[]) {\n  return twMerge(clsx(inputs));\n}\n`,
  "utf8",
);

for (const item of COMPONENTS) {
  const response = await fetch(item.url);
  if (!response.ok) {
    throw new Error(`[magic-ui] Failed to fetch ${item.url}: HTTP ${response.status}`);
  }
  const registry = await response.json();
  const primary = Array.isArray(registry.files) ? registry.files[0] : null;
  if (!primary?.content) {
    throw new Error(`[magic-ui] Empty registry content for ${item.name}`);
  }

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

console.log(`[magic-ui] Synced ${COMPONENTS.length} component(s) into packages/magic-ui/src.`);
