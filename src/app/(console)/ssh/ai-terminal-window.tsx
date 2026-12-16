"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import type { ApprovalPolicy, CommandRiskLevel } from "@/lib/ai/command-safety";
import type { AiTerminalSseEvent } from "@/lib/ai/terminal-agent";
import type { AiAssistantProfile, AiSettingsConfig } from "@/lib/ai/types";
import type { SshTerminalSessionInfo } from "@/lib/ssh/types";

import { FloatingWindowFrame, type FloatingWindowRect } from "../components/floating-window-frame";
import { TerminalPane } from "./terminal-pane";
import type { TerminalWindowState } from "./terminal-window";

type CommandExecutionItem = {
  toolCallId: string;
  approvalId?: string;
  command: string;
  riskLevel: CommandRiskLevel;
  aiReason: string;
  reasons: string[];
  status: "awaiting_approval" | "running" | "completed" | "rejected";
  autoApproved?: boolean;
  exitCode?: number | null;
  output?: string;
  durationMs?: number;
  timedOut?: boolean;
  truncated?: boolean;
  rejectReason?: string;
  submittingDecision?: boolean;
};

type ChatTurnMessage =
  | {
      id: string;
      role: "user";
      content: string;
    }
  | {
      id: string;
      role: "assistant";
      content: string;
      reasoning: string;
      commands: CommandExecutionItem[];
      error?: string;
      streaming: boolean;
      meta?: {
        model: string;
        profileName: string;
      };
    };

type AiTerminalWindowProps = {
  win: TerminalWindowState;
  isFocused: boolean;
  onFocus: (sessionId: string) => void;
  onUpdateRect: (
    sessionId: string,
    patch: Partial<Pick<FloatingWindowRect, "x" | "y" | "width" | "height">>,
  ) => void;
  onToggleMinimize: (sessionId: string) => void;
  onToggleMaximize: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onStatusChange: (
    sessionId: string,
    status: SshTerminalSessionInfo["status"],
    message?: string,
  ) => void;
  onOutput?: (sessionId: string) => void;
};

const QUICK_PROMPTS = [
  "看一下当前有哪些端口被占用了",
  "检查 CPU、内存和磁盘使用情况",
  "查看最近 30 条系统错误日志",
  "检查运行中的网络与代理服务状态",
];

function SparklesIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="m12 3-1.8 5.2L5 10l5.2 1.8L12 17l1.8-5.2L19 10l-5.2-1.8L12 3Z" />
      <path d="M5 3v3M3.5 4.5h3M19 17v4M17 19h4" />
    </svg>
  );
}

/** 轻量 Markdown 渲染：支持代码块、表格、标题、列表、粗体与行内代码 */
function renderInlineMarkdown(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={keyIdx++}
          className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-sky-300"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={keyIdx++} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function SimpleMarkdown({ content }: { content: string }) {
  const blocks = useMemo(() => {
    const result: Array<
      | { type: "code"; lang: string; text: string }
      | { type: "table"; headers: string[]; rows: string[][] }
      | { type: "text"; lines: string[] }
    > = [];

    const lines = content.split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (line.trim().startsWith("```")) {
        const lang = line.trim().slice(3).trim();
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
          codeLines.push(lines[i] ?? "");
          i += 1;
        }
        i += 1;
        result.push({ type: "code", lang, text: codeLines.join("\n") });
        continue;
      }

      // Markdown 表格检测
      if (
        line.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? "")
      ) {
        const parseRow = (row: string) =>
          row
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());

        const headers = parseRow(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim()) {
          rows.push(parseRow(lines[i] ?? ""));
          i += 1;
        }
        result.push({ type: "table", headers, rows });
        continue;
      }

      const textLines: string[] = [];
      while (
        i < lines.length &&
        !(lines[i] ?? "").trim().startsWith("```") &&
        !(
          (lines[i] ?? "").includes("|") &&
          i + 1 < lines.length &&
          /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? "")
        )
      ) {
        textLines.push(lines[i] ?? "");
        i += 1;
      }
      result.push({ type: "text", lines: textLines });
    }
    return result;
  }, [content]);

  return (
    <div className="space-y-2 text-[12.5px] leading-relaxed text-slate-200">
      {blocks.map((block, bIdx) => {
        if (block.type === "code") {
          return (
            <div
              key={bIdx}
              className="overflow-hidden rounded-xl border border-white/10 bg-slate-950/90"
            >
              {block.lang ? (
                <div className="border-b border-white/8 px-3 py-1 font-mono text-[10px] text-slate-400">
                  {block.lang}
                </div>
              ) : null}
              <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-sky-200">
                <code>{block.text}</code>
              </pre>
            </div>
          );
        }

        if (block.type === "table") {
          return (
            <div
              key={bIdx}
              className="overflow-x-auto rounded-xl border border-white/10 bg-slate-950/60"
            >
              <table className="w-full border-collapse text-left text-[11.5px]">
                <thead>
                  <tr className="border-b border-white/10 bg-white/5 text-slate-300">
                    {block.headers.map((h, hIdx) => (
                      <th key={hIdx} className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                        {renderInlineMarkdown(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-white/[0.03]">
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-2.5 py-1.5 align-top text-slate-200">
                          {renderInlineMarkdown(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        return (
          <div key={bIdx} className="space-y-1">
            {block.lines.map((line, lIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={lIdx} className="h-1" />;
              if (trimmed.startsWith("### ")) {
                return (
                  <h4 key={lIdx} className="pt-1 text-xs font-semibold text-sky-300">
                    {renderInlineMarkdown(trimmed.slice(4))}
                  </h4>
                );
              }
              if (trimmed.startsWith("## ")) {
                return (
                  <h3 key={lIdx} className="pt-1 text-[13px] font-semibold text-white">
                    {renderInlineMarkdown(trimmed.slice(3))}
                  </h3>
                );
              }
              if (/^[-*]\s+/.test(trimmed)) {
                return (
                  <div key={lIdx} className="flex gap-2 pl-1">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-sky-400/80" />
                    <span className="min-w-0 flex-1">
                      {renderInlineMarkdown(trimmed.replace(/^[-*]\s+/, ""))}
                    </span>
                  </div>
                );
              }
              if (/^\d+\.\s+/.test(trimmed)) {
                const numMatch = /^(\d+\.)\s+(.*)$/.exec(trimmed);
                return (
                  <div key={lIdx} className="flex gap-1.5 pl-1">
                    <span className="shrink-0 font-mono text-[11px] text-sky-400">
                      {numMatch?.[1]}
                    </span>
                    <span className="min-w-0 flex-1">
                      {renderInlineMarkdown(numMatch?.[2] ?? trimmed)}
                    </span>
                  </div>
                );
              }
              return (
                <p key={lIdx} className="break-words">
                  {renderInlineMarkdown(line)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function CommandCard({
  item,
  onApprove,
}: {
  item: CommandExecutionItem;
  onApprove: (approvalId: string, toolCallId: string, approved: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const isDanger = item.riskLevel === "danger";
  const isCaution = item.riskLevel === "caution";

  const borderClass =
    item.status === "awaiting_approval"
      ? isDanger
        ? "border-rose-500/60 bg-rose-950/35"
        : "border-amber-500/55 bg-amber-950/30"
      : item.status === "running"
        ? "border-sky-500/45 bg-sky-950/25"
        : item.status === "rejected"
          ? "border-white/10 bg-slate-900/60 opacity-75"
          : item.exitCode === 0
            ? "border-emerald-500/30 bg-slate-900/75"
            : "border-rose-500/35 bg-rose-950/20";

  const outputLines = item.output ? item.output.split("\n") : [];
  const hasLongOutput = outputLines.length > 6;
  const previewOutput =
    hasLongOutput && !expanded ? `${outputLines.slice(0, 6).join("\n")}\n…` : item.output;

  return (
    <div className={`rounded-xl border p-2.5 text-xs transition-colors ${borderClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {item.status === "awaiting_approval" ? (
            <span
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                isDanger ? "bg-rose-500/25 text-rose-300" : "bg-amber-500/25 text-amber-300"
              }`}
            >
              {isDanger ? "高危命令 · 需审批" : "变更操作 · 需确认"}
            </span>
          ) : item.status === "running" ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
              <span className="size-1.5 animate-pulse rounded-full bg-sky-400" />
              正在终端执行…
            </span>
          ) : item.status === "rejected" ? (
            <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
              已拒绝执行
            </span>
          ) : (
            <span
              className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                item.exitCode === 0
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-rose-500/20 text-rose-300"
              }`}
            >
              {item.timedOut
                ? "执行超时"
                : item.exitCode === 0
                  ? "已完成 (exit 0)"
                  : `失败 (exit ${item.exitCode ?? "?"})`}
            </span>
          )}

          {item.durationMs !== undefined && item.status === "completed" ? (
            <span className="font-mono text-[10px] text-slate-400">{item.durationMs}ms</span>
          ) : null}
        </div>

        <span className="truncate text-[10.5px] text-slate-400" title={item.aiReason}>
          {item.aiReason}
        </span>
      </div>

      <div className="mt-2 overflow-x-auto rounded-lg bg-slate-950/90 px-2.5 py-1.5 font-mono text-[11.5px] text-sky-200">
        <span className="mr-1.5 select-none text-slate-500">$</span>
        <span className={item.status === "rejected" ? "line-through opacity-60" : ""}>
          {item.command}
        </span>
      </div>

      {item.status === "awaiting_approval" && item.reasons.length > 0 ? (
        <ul className="mt-2 space-y-0.5 text-[11px] text-amber-200/90">
          {item.reasons.map((r, idx) => (
            <li key={idx} className="flex items-start gap-1.5">
              <span className="mt-1 size-1 shrink-0 rounded-full bg-current" />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {item.status === "awaiting_approval" && item.approvalId ? (
        <div className="mt-2.5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={item.submittingDecision}
            onClick={() => onApprove(item.approvalId!, item.toolCallId, false)}
            className="cursor-pointer rounded-lg border border-white/15 bg-white/8 px-3 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-white/15 disabled:opacity-50"
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={item.submittingDecision}
            onClick={() => onApprove(item.approvalId!, item.toolCallId, true)}
            className={`cursor-pointer rounded-lg px-3 py-1 text-[11px] font-semibold text-white transition disabled:opacity-50 ${
              isDanger
                ? "bg-rose-600 hover:bg-rose-500"
                : isCaution
                  ? "bg-amber-600 hover:bg-amber-500"
                  : "bg-sky-600 hover:bg-sky-500"
            }`}
          >
            {item.submittingDecision ? "提交中…" : "允许执行"}
          </button>
        </div>
      ) : null}

      {item.status === "completed" && item.output ? (
        <div className="mt-2">
          <pre className="max-h-48 overflow-auto rounded-lg bg-black/45 p-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-slate-300">
            {previewOutput}
          </pre>
          {hasLongOutput ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-1 cursor-pointer text-[10.5px] text-sky-400 hover:text-sky-300"
            >
              {expanded ? "收起输出" : `展开全部 ${outputLines.length} 行输出`}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function AiTerminalWindow({
  win,
  isFocused,
  onFocus,
  onUpdateRect,
  onToggleMinimize,
  onToggleMaximize,
  onClose,
  onStatusChange,
  onOutput,
}: AiTerminalWindowProps) {
  const { session } = win;
  const [splitRatio, setSplitRatio] = useState(52);
  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>("strict");
  const [aiSettings, setAiSettings] = useState<AiSettingsConfig | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [loadingProfiles, setLoadingProfiles] = useState(true);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const draggingSplitRef = useRef(false);

  // 拉取系统设置中的 AI 助手配置
  useEffect(() => {
    let active = true;
    setLoadingProfiles(true);
    fetch("/api/settings/ai")
      .then((res) => res.json())
      .then((data: { ok?: boolean; settings?: AiSettingsConfig }) => {
        if (!active) return;
        if (data.ok && data.settings) {
          setAiSettings(data.settings);
          const enabledProfiles = data.settings.profiles.filter((p) => p.enabled);
          const defaultId =
            data.settings.defaultProfileId &&
            enabledProfiles.some((p) => p.id === data.settings?.defaultProfileId)
              ? data.settings.defaultProfileId
              : (enabledProfiles[0]?.id ?? "");
          setSelectedProfileId(defaultId);
        }
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        if (active) setLoadingProfiles(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // 窗口卸载时中止未完成的 AI 流
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // 对话更新时自动滚动到底部
  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const enabledProfiles: AiAssistantProfile[] = useMemo(
    () => (aiSettings?.profiles ?? []).filter((p) => p.enabled),
    [aiSettings],
  );
  const aiReady = Boolean(aiSettings?.enabled && enabledProfiles.length > 0);

  const handleSplitPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    draggingSplitRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleSplitPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingSplitRef.current || !bodyRef.current) return;
    const rect = bodyRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setSplitRatio(Math.max(32, Math.min(68, pct)));
  };

  const handleSplitPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingSplitRef.current) return;
    draggingSplitRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleStop = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStreaming(false);
    setMessages((prev) =>
      prev.map((m) => (m.role === "assistant" && m.streaming ? { ...m, streaming: false } : m)),
    );
  }, []);

  const handleApproveCommand = useCallback(
    async (approvalId: string, toolCallId: string, approved: boolean) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.role === "assistant"
            ? {
                ...m,
                commands: m.commands.map((c) =>
                  c.toolCallId === toolCallId ? { ...c, submittingDecision: true } : c,
                ),
              }
            : m,
        ),
      );

      try {
        await fetch("/api/ai/terminal/approve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ approvalId, approved }),
        });
      } catch {
        setMessages((prev) =>
          prev.map((m) =>
            m.role === "assistant"
              ? {
                  ...m,
                  commands: m.commands.map((c) =>
                    c.toolCallId === toolCallId ? { ...c, submittingDecision: false } : c,
                  ),
                }
              : m,
          ),
        );
      }
    },
    [],
  );

  const sendMessage = useCallback(
    async (overridePrompt?: string) => {
      const prompt = (overridePrompt ?? inputValue).trim();
      if (!prompt || streaming || session.status !== "ready") return;

      const userMsgId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const assistantMsgId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const historyForApi = [
        ...messages.map((m) => ({
          role: m.role,
          content:
            m.role === "assistant"
              ? [
                  m.commands.length > 0
                    ? m.commands
                        .map(
                          (c) =>
                            `[命令: ${c.command} | 状态: ${c.status}${
                              c.exitCode !== undefined ? ` | exit=${c.exitCode}` : ""
                            }]`,
                        )
                        .join("\n")
                    : "",
                  m.content,
                ]
                  .filter(Boolean)
                  .join("\n\n")
              : m.content,
        })),
        { role: "user" as const, content: prompt },
      ];

      setInputValue("");
      setStreaming(true);
      setMessages((prev) => [
        ...prev,
        { id: userMsgId, role: "user", content: prompt },
        {
          id: assistantMsgId,
          role: "assistant",
          content: "",
          reasoning: "",
          commands: [],
          streaming: true,
        },
      ]);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const updateAssistant = (
        updater: (
          msg: Extract<ChatTurnMessage, { role: "assistant" }>,
        ) => Extract<ChatTurnMessage, { role: "assistant" }>,
      ) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId && m.role === "assistant" ? updater(m) : m)),
        );
      };

      try {
        const res = await fetch("/api/ai/terminal/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: session.id,
            messages: historyForApi,
            profileId: selectedProfileId || undefined,
            approvalPolicy,
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          let errText = `请求失败 (HTTP ${res.status})`;
          try {
            const data = (await res.json()) as { error?: string };
            if (data.error) errText = data.error;
          } catch {
            // ignore
          }
          updateAssistant((m) => ({ ...m, streaming: false, error: errText }));
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const handleEvent = (event: AiTerminalSseEvent) => {
          switch (event.type) {
            case "meta":
              updateAssistant((m) => ({
                ...m,
                meta: { model: event.model, profileName: event.profileName },
              }));
              break;
            case "reasoning_delta":
              updateAssistant((m) => ({ ...m, reasoning: m.reasoning + event.text }));
              break;
            case "text_delta":
              updateAssistant((m) => ({ ...m, content: m.content + event.text }));
              break;
            case "approval_required":
              updateAssistant((m) => ({
                ...m,
                commands: [
                  ...m.commands,
                  {
                    toolCallId: event.toolCallId,
                    approvalId: event.approvalId,
                    command: event.command,
                    riskLevel: event.riskLevel,
                    aiReason: event.aiReason,
                    reasons: event.reasons,
                    status: "awaiting_approval",
                  },
                ],
              }));
              break;
            case "command_start":
              updateAssistant((m) => {
                const exists = m.commands.some((c) => c.toolCallId === event.toolCallId);
                if (exists) {
                  return {
                    ...m,
                    commands: m.commands.map((c) =>
                      c.toolCallId === event.toolCallId
                        ? {
                            ...c,
                            status: "running",
                            autoApproved: event.autoApproved,
                            submittingDecision: false,
                          }
                        : c,
                    ),
                  };
                }
                return {
                  ...m,
                  commands: [
                    ...m.commands,
                    {
                      toolCallId: event.toolCallId,
                      command: event.command,
                      riskLevel: event.riskLevel,
                      aiReason: event.aiReason,
                      reasons: [],
                      status: "running",
                      autoApproved: event.autoApproved,
                    },
                  ],
                };
              });
              break;
            case "command_result":
              updateAssistant((m) => ({
                ...m,
                commands: m.commands.map((c) =>
                  c.toolCallId === event.toolCallId
                    ? {
                        ...c,
                        status: "completed",
                        exitCode: event.exitCode,
                        output: event.output,
                        durationMs: event.durationMs,
                        timedOut: event.timedOut,
                        truncated: event.truncated,
                      }
                    : c,
                ),
              }));
              break;
            case "command_rejected":
              updateAssistant((m) => ({
                ...m,
                commands: m.commands.map((c) =>
                  c.toolCallId === event.toolCallId
                    ? {
                        ...c,
                        status: "rejected",
                        rejectReason: event.reason,
                        submittingDecision: false,
                      }
                    : c,
                ),
              }));
              break;
            case "error":
              updateAssistant((m) => ({ ...m, error: event.message, streaming: false }));
              break;
            case "done":
              updateAssistant((m) => ({ ...m, streaming: false }));
              break;
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const chunks = buffer.split("\n\n");
          buffer = chunks.pop() ?? "";

          for (const rawChunk of chunks) {
            const dataLines = rawChunk
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (dataLines.length === 0) continue;
            try {
              const parsed = JSON.parse(dataLines.join("\n")) as AiTerminalSseEvent;
              handleEvent(parsed);
            } catch {
              // ignore malformed chunk
            }
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          updateAssistant((m) => ({
            ...m,
            streaming: false,
            error: err instanceof Error ? err.message : "网络连接异常。",
          }));
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setStreaming(false);
        updateAssistant((m) => ({ ...m, streaming: false }));
      }
    },
    [
      inputValue,
      streaming,
      session.status,
      session.id,
      messages,
      selectedProfileId,
      approvalPolicy,
    ],
  );

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  };

  const frameStatus =
    session.status === "closed"
      ? "closed"
      : session.status === "error"
        ? "error"
        : streaming
          ? "running"
          : "ready";

  const handleCloseWindow = (id: string) => {
    abortControllerRef.current?.abort();
    onClose(id);
  };

  return (
    <FloatingWindowFrame
      id={session.id}
      title={`AI 终端 · ${session.hostName}`}
      subtitle={`${session.username}@${session.hostAddress}`}
      status={frameStatus}
      rect={win}
      isFocused={isFocused}
      closeTitle="关闭 AI 终端会话"
      onFocus={onFocus}
      onUpdateRect={onUpdateRect}
      onToggleMinimize={onToggleMinimize}
      onToggleMaximize={onToggleMaximize}
      onClose={handleCloseWindow}
      extraTitleActions={
        messages.length > 0 ? (
          <button
            type="button"
            title="清空 AI 对话历史（保留终端会话）"
            disabled={streaming}
            onClick={() => setMessages([])}
            className="inline-flex h-6 cursor-pointer items-center rounded-md px-2 text-[11px] text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            清空对话
          </button>
        ) : null
      }
    >
      <div ref={bodyRef} className="flex h-full w-full min-w-0 overflow-hidden bg-[#0b1120]">
        {/* 左半边：真实 SSH 交互终端 */}
        <div
          style={{ width: `${splitRatio}%` }}
          className="flex h-full min-w-0 flex-col bg-[#0b1120]"
        >
          <div className="flex h-8 shrink-0 items-center justify-between border-b border-white/8 bg-slate-900/60 px-3 text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5 font-mono">
              <span
                className={`size-1.5 rounded-full ${
                  session.status === "ready"
                    ? "bg-emerald-400"
                    : session.status === "error"
                      ? "bg-rose-400"
                      : "bg-amber-400"
                }`}
              />
              交互式 SSH 终端
            </span>
            <span className="truncate opacity-70">AI 自动执行过程实时可见 · 可手动介入</span>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            <TerminalPane
              session={session}
              visible={!win.minimized}
              onStatusChange={onStatusChange}
              onOutput={onOutput}
            />
          </div>
        </div>

        {/* 中间可拖拽分隔条 */}
        <div
          role="separator"
          aria-orientation="vertical"
          title="拖动调整终端与对话框比例"
          onPointerDown={handleSplitPointerDown}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={handleSplitPointerUp}
          onPointerCancel={handleSplitPointerUp}
          className="group relative w-1.5 shrink-0 cursor-col-resize bg-white/6 transition-colors hover:bg-sky-500/45"
        >
          <span
            aria-hidden="true"
            className="absolute top-1/2 left-1/2 h-8 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/25 transition-colors group-hover:bg-sky-300"
          />
        </div>

        {/* 右半边：AI Agent 对话框 */}
        <div className="flex h-full min-w-0 flex-1 flex-col bg-slate-950/92 text-slate-100">
          {/* AI 顶部配置条 */}
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-white/8 bg-slate-900/75 px-3 text-[11px]">
            <div className="flex min-w-0 items-center gap-1.5">
              <SparklesIcon className="size-3.5 shrink-0 text-violet-400" />
              {enabledProfiles.length > 0 ? (
                <select
                  aria-label="选择 AI 模型配置"
                  value={selectedProfileId}
                  disabled={streaming}
                  onChange={(e) => setSelectedProfileId(e.target.value)}
                  className="max-w-[165px] cursor-pointer truncate rounded-md border border-white/10 bg-slate-950/80 px-1.5 py-0.5 text-[11px] text-slate-200 outline-none focus:border-violet-400/60"
                >
                  {enabledProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.model})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-slate-400">
                  {loadingProfiles ? "加载模型配置…" : "未配置 AI 助手"}
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={streaming}
              title="切换命令审批策略：严格模式下所有写操作与高危命令均需点击允许；仅高危模式下仅拦截破坏性命令"
              onClick={() => setApprovalPolicy((p) => (p === "strict" ? "danger-only" : "strict"))}
              className={`shrink-0 cursor-pointer rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition disabled:opacity-50 ${
                approvalPolicy === "strict"
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/35 bg-amber-500/15 text-amber-300"
              }`}
            >
              {approvalPolicy === "strict" ? "安全模式：变更均需审批" : "宽松模式：仅拦截高危"}
            </button>
          </div>

          {/* 消息流区域 */}
          <div
            ref={chatScrollRef}
            className="min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto px-3.5 py-3.5"
          >
            {!loadingProfiles && !aiReady ? (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs leading-relaxed text-amber-200">
                <div className="font-semibold text-amber-100">尚未启用可用的 AI 助手配置</div>
                <p className="mt-1 opacity-85">
                  请先前往系统设置页启用 AI 助手并配置至少一个模型服务商（支持
                  OpenAI、Claude、Gemini、DeepSeek、Ollama 及任意 OpenAI 兼容网关）。
                </p>
                <Link
                  href="/settings"
                  className="mt-3 inline-flex items-center rounded-lg bg-amber-500/25 px-3 py-1.5 font-medium text-amber-100 transition hover:bg-amber-500/35"
                >
                  前往系统设置配置 AI →
                </Link>
              </div>
            ) : null}

            {messages.length === 0 ? (
              <div className="flex flex-col gap-3 rounded-2xl border border-white/8 bg-white/[0.03] p-4">
                <div className="flex items-center gap-2">
                  <span className="inline-flex size-7 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500/30 to-sky-500/30 text-violet-300 ring-1 ring-violet-400/30">
                    <SparklesIcon className="size-4" />
                  </span>
                  <div>
                    <div className="text-xs font-semibold text-white">
                      AI 终端已就绪 · {session.hostName}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      用自然语言描述目标，AI 会自动在左侧终端执行命令并为你汇总结果
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={!aiReady || streaming || session.status !== "ready"}
                      onClick={() => void sendMessage(q)}
                      className="cursor-pointer rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-left text-[11px] text-slate-300 transition hover:border-sky-400/40 hover:bg-sky-500/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {messages.map((msg) =>
              msg.role === "user" ? (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[88%] rounded-2xl rounded-br-md bg-gradient-to-br from-sky-600 to-indigo-600 px-3.5 py-2 text-[12.5px] leading-relaxed whitespace-pre-wrap text-white shadow-sm">
                    {msg.content}
                  </div>
                </div>
              ) : (
                <div key={msg.id} className="space-y-2">
                  <div className="flex items-center gap-1.5 text-[10.5px] text-slate-400">
                    <SparklesIcon className="size-3 text-violet-400" />
                    <span>
                      {msg.meta ? `${msg.meta.profileName} · ${msg.meta.model}` : "AI 运维助手"}
                    </span>
                    {msg.streaming ? (
                      <span className="inline-flex items-center gap-1 text-sky-400">
                        <span className="size-1.5 animate-pulse rounded-full bg-sky-400" />
                        思考与执行中
                      </span>
                    ) : null}
                  </div>

                  {msg.reasoning ? (
                    <details className="rounded-xl border border-violet-500/20 bg-violet-950/20 px-3 py-2 text-[11px] text-violet-200/80">
                      <summary className="cursor-pointer select-none font-medium text-violet-300">
                        查看思考过程
                      </summary>
                      <pre className="mt-1.5 whitespace-pre-wrap font-sans leading-relaxed opacity-85">
                        {msg.reasoning}
                      </pre>
                    </details>
                  ) : null}

                  {msg.commands.length > 0 ? (
                    <div className="space-y-2">
                      {msg.commands.map((cmd) => (
                        <CommandCard
                          key={cmd.toolCallId}
                          item={cmd}
                          onApprove={(approvalId, toolCallId, approved) =>
                            void handleApproveCommand(approvalId, toolCallId, approved)
                          }
                        />
                      ))}
                    </div>
                  ) : null}

                  {msg.content ? (
                    <div className="rounded-2xl rounded-tl-md border border-white/8 bg-white/[0.04] px-3.5 py-2.5">
                      <SimpleMarkdown content={msg.content} />
                    </div>
                  ) : null}

                  {msg.error ? (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-500/35 bg-rose-950/35 px-3 py-2 text-xs text-rose-200"
                    >
                      {msg.error}
                    </div>
                  ) : null}
                </div>
              ),
            )}
          </div>

          {/* 底部输入框 */}
          <div className="shrink-0 border-t border-white/10 bg-slate-900/75 p-2.5">
            <div className="flex items-end gap-2 rounded-xl border border-white/12 bg-slate-950/90 px-3 py-2 focus-within:border-sky-400/55">
              <textarea
                rows={2}
                value={inputValue}
                disabled={!aiReady || session.status !== "ready"}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  session.status !== "ready"
                    ? "SSH 终端未就绪…"
                    : aiReady
                      ? "输入自然语言指令，例如：看一下当前有哪些端口被占用了（Enter 发送，Shift+Enter 换行）"
                      : "请先在系统设置中配置 AI 助手"
                }
                className="max-h-28 min-h-[38px] flex-1 resize-none bg-transparent text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
              />

              {streaming ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="shrink-0 cursor-pointer rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-rose-500"
                >
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!aiReady || !inputValue.trim() || session.status !== "ready"}
                  onClick={() => void sendMessage()}
                  className="shrink-0 cursor-pointer rounded-lg bg-gradient-to-r from-sky-500 to-indigo-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  发送
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </FloatingWindowFrame>
  );
}
