"use client";

import { DiffEditor, loader } from "@monaco-editor/react";

import { useIsDarkMode } from "./echarts-box";

// 复用本地托管的 /monaco/vs 静态资源，不依赖外网 CDN
loader.config({
  paths: {
    vs: "/monaco/vs",
  },
});

export interface MonacoDiffViewerProps {
  original: string;
  modified: string;
  filePath: string;
  sideBySide?: boolean;
  hideUnchanged?: boolean;
}

function inferLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".sh") || lower.endsWith(".bash")) return "shell";
  if (
    lower.endsWith(".ini") ||
    lower.endsWith(".conf") ||
    lower.endsWith(".service") ||
    lower.endsWith(".network") ||
    lower.endsWith(".local")
  ) {
    return "ini";
  }
  return "plaintext";
}

export function MonacoDiffViewer({
  original,
  modified,
  filePath,
  sideBySide = true,
  hideUnchanged = true,
}: MonacoDiffViewerProps) {
  const isDark = useIsDarkMode();
  const language = inferLanguageFromPath(filePath);

  return (
    <div className="h-full min-h-[360px] w-full">
      <DiffEditor
        height="100%"
        language={language}
        original={original}
        modified={modified}
        theme={isDark ? "vs-dark" : "vs"}
        loading={
          <div className="flex h-full items-center justify-center text-xs text-slate-400">
            正在加载 Monaco 差分对比视图...
          </div>
        }
        options={{
          readOnly: true,
          originalEditable: false,
          renderSideBySide: sideBySide,
          enableSplitViewResizing: true,
          hideUnchangedRegions: {
            enabled: hideUnchanged,
            contextLineCount: 3,
            minimumLineCount: 4,
            revealLineCount: 10,
          },
          minimap: { enabled: false },
          fontSize: 12,
          lineHeight: 20,
          scrollBeyondLastLine: false,
          wordWrap: "on",
          automaticLayout: true,
          renderOverviewRuler: true,
          diffWordWrap: "on",
        }}
      />
    </div>
  );
}
