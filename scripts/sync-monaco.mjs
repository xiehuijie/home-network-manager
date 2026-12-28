import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const rootDir = process.cwd();
const pkgPath = resolve(rootDir, "node_modules/monaco-editor/package.json");
const srcDir = resolve(rootDir, "node_modules/monaco-editor/min/vs");
const destDir = resolve(rootDir, "public/monaco/vs");
const stampPath = resolve(rootDir, "public/monaco/.version");

if (!existsSync(srcDir) || !existsSync(pkgPath)) {
  console.warn("[monaco] monaco-editor/min/vs 未找到，跳过静态资源同步。");
  process.exit(0);
}

const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const version = String(pkg.version || "unknown");

if (existsSync(destDir) && existsSync(stampPath)) {
  const current = readFileSync(stampPath, "utf8").trim();
  if (current === version) {
    console.log(`[monaco] Static assets already synced (v${version}).`);
    process.exit(0);
  }
}

rmSync(destDir, { recursive: true, force: true });
mkdirSync(destDir, { recursive: true });
cpSync(srcDir, destDir, { recursive: true });
writeFileSync(stampPath, `${version}\n`, "utf8");
console.log(`[monaco] Synced monaco-editor v${version} assets to public/monaco/vs.`);
