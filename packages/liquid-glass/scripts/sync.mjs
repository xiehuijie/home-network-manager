import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REGISTRY_URL = "https://liquidglass.onemorethink.dev/r/liquid-glass.json";
const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(__dirname, "..");
const srcDir = join(pkgDir, "src");
const metaFile = join(srcDir, ".registry-meta.json");

const args = new Set(process.argv.slice(2));
const force = args.has("--force");

if (!force && existsSync(join(srcDir, "index.ts"))) {
  console.log("[liquid-glass] Source already synced. Run upgrade to refresh.");
  process.exit(0);
}

console.log(
  `[liquid-glass] ${force ? "Upgrading" : "Downloading"} components from ${REGISTRY_URL} ...`,
);

const response = await fetch(REGISTRY_URL);
if (!response.ok) {
  throw new Error(`[liquid-glass] Failed to fetch registry: HTTP ${response.status}`);
}

const registry = await response.json();
if (!Array.isArray(registry.files) || registry.files.length === 0) {
  throw new Error("[liquid-glass] Registry response contains no files.");
}

if (force && existsSync(srcDir)) {
  rmSync(srcDir, { recursive: true, force: true });
}
mkdirSync(srcDir, { recursive: true });

let count = 0;
for (const file of registry.files) {
  const rawPath = String(file.target ?? file.path ?? "").replaceAll("\\", "/");
  const relPath = rawPath
    .replace(/^src\/components\/liquid-glass\//, "")
    .replace(/^components\/liquid-glass\//, "");

  if (!relPath || relPath.startsWith("..") || relPath.startsWith("/")) {
    throw new Error(`[liquid-glass] Unexpected registry file path: ${rawPath}`);
  }

  const dest = join(srcDir, relPath);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, String(file.content ?? ""), "utf8");
  count += 1;
}

writeFileSync(
  metaFile,
  JSON.stringify(
    {
      registry: REGISTRY_URL,
      dependencies: registry.dependencies ?? [],
      syncedAt: new Date().toISOString(),
      fileCount: count,
    },
    null,
    2,
  ),
  "utf8",
);

console.log(`[liquid-glass] Synced ${count} source files into packages/liquid-glass/src.`);
