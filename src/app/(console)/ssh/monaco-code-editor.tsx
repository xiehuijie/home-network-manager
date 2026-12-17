"use client";

import Editor, { loader, type OnMount } from "@monaco-editor/react";
import { useEffect, useRef, useState } from "react";

// 使用本地托管的 /monaco/vs 静态资源（由 scripts/sync-monaco.mjs 从 node_modules 同步），
// 既完全不依赖外网 CDN，又避免 Turbopack 打包 Web Worker 导致的 [object ErrorEvent] 异常。
loader.config({
  paths: {
    vs: "/monaco/vs",
  },
});

export type MonacoCodeEditorProps = {
  value: string;
  language: string;
  readOnly?: boolean;
  wordWrap?: boolean;
  onChange?: (nextValue: string) => void;
  onSave?: () => void;
  onCursorChange?: (pos: { line: number; column: number }) => void;
};

function detectIsDarkTheme(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.classList.contains("dark");
}

export function MonacoCodeEditor({
  value,
  language,
  readOnly = false,
  wordWrap = false,
  onChange,
  onSave,
  onCursorChange,
}: MonacoCodeEditorProps) {
  const [isDark, setIsDark] = useState<boolean>(() => detectIsDarkTheme());
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onCursorRef = useRef(onCursorChange);
  onCursorRef.current = onCursorChange;

  useEffect(() => {
    setIsDark(detectIsDarkTheme());
    const observer = new MutationObserver(() => {
      setIsDark(detectIsDarkTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  const handleMount: OnMount = (editor, monacoInstance) => {
    editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyS, () => {
      onSaveRef.current?.();
    });
    editor.onDidChangeCursorPosition((e) => {
      onCursorRef.current?.({
        line: e.position.lineNumber,
        column: e.position.column,
      });
    });
  };

  return (
    <div className="h-full w-full overflow-hidden">
      <Editor
        height="100%"
        width="100%"
        value={value}
        language={language}
        theme={isDark ? "vs-dark" : "vs"}
        onMount={handleMount}
        onChange={(next) => {
          if (typeof next === "string") {
            onChange?.(next);
          }
        }}
        loading={
          <div className="flex h-full items-center justify-center text-xs text-slate-400">
            正在初始化 Monaco 编辑器…
          </div>
        }
        options={{
          readOnly,
          wordWrap: wordWrap ? "on" : "off",
          minimap: { enabled: false },
          fontSize: 13,
          lineHeight: 20,
          tabSize: 2,
          scrollBeyondLastLine: false,
          automaticLayout: true,
          smoothScrolling: true,
          renderWhitespace: "selection",
          padding: { top: 10, bottom: 12 },
          fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        }}
      />
    </div>
  );
}
