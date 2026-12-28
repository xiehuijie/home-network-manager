import { randomUUID } from "node:crypto";
import { jsonSchema, stepCountIs, streamText, tool, type ModelMessage } from "ai";

import { sshSessionManager } from "../ssh/session-manager";
import { getSshHostRecord } from "../ssh/store";

import { assessCommandRisk, type ApprovalPolicy, type CommandRiskLevel } from "./command-safety";
import { buildLanguageModel } from "./provider-registry";
import { resolveActiveAiProfile } from "./store";

export type AiTerminalHistoryCommand = {
  toolCallId?: string;
  command: string;
  reason?: string;
  status: "completed" | "failed" | "rejected";
  exitCode?: number | null;
  output?: string;
  rejectedReason?: string;
};

export type AiTerminalChatMessageInput = {
  role: "user" | "assistant";
  content: string;
  commands?: AiTerminalHistoryCommand[];
};

export type AiTerminalSseEvent =
  | {
      type: "meta";
      model: string;
      provider: string;
      profileName: string;
      hostName: string;
    }
  | { type: "reasoning_delta"; text: string }
  | { type: "text_delta"; text: string }
  | {
      type: "approval_required";
      approvalId: string;
      toolCallId: string;
      command: string;
      riskLevel: CommandRiskLevel;
      reasons: string[];
      aiReason: string;
    }
  | {
      type: "command_start";
      toolCallId: string;
      command: string;
      riskLevel: CommandRiskLevel;
      aiReason: string;
      autoApproved: boolean;
    }
  | {
      type: "command_result";
      toolCallId: string;
      command: string;
      exitCode: number | null;
      output: string;
      durationMs: number;
      timedOut: boolean;
      aborted: boolean;
      truncated: boolean;
    }
  | {
      type: "command_rejected";
      toolCallId: string;
      command: string;
      reason: string;
    }
  | { type: "error"; message: string }
  | { type: "done" };

type PendingApprovalEntry = {
  approvalId: string;
  sessionId: string;
  command: string;
  createdAt: number;
  resolve: (decision: { approved: boolean; note?: string }) => void;
};

declare global {
  var __hncAiTerminalApprovals: Map<string, PendingApprovalEntry> | undefined;
}

const pendingApprovals: Map<string, PendingApprovalEntry> =
  globalThis.__hncAiTerminalApprovals ??
  (globalThis.__hncAiTerminalApprovals = new Map<string, PendingApprovalEntry>());

/**
 * 供审批 API 调用：批准或拒绝一条正在等待人工确认的终端命令。
 */
export function resolveAiTerminalApproval(
  approvalId: string,
  approved: boolean,
  note?: string,
): boolean {
  const entry = pendingApprovals.get(approvalId);
  if (!entry) {
    return false;
  }
  pendingApprovals.delete(approvalId);
  entry.resolve({ approved, note });
  return true;
}

/**
 * 备份恢复前拒绝并清空所有等待人工确认的 AI 终端命令。
 */
export function clearPendingAiTerminalApprovals(reason = "系统正在导入备份配置，审批已取消"): void {
  for (const [approvalId, entry] of Array.from(pendingApprovals.entries())) {
    pendingApprovals.delete(approvalId);
    try {
      entry.resolve({ approved: false, note: reason });
    } catch {
      // ignore
    }
  }
}

function waitForApproval(
  sessionId: string,
  command: string,
  signal?: AbortSignal,
): {
  approvalId: string;
  promise: Promise<{ approved: boolean; note?: string }>;
} {
  const approvalId = randomUUID();
  const promise = new Promise<{ approved: boolean; note?: string }>((resolve) => {
    const cleanup = () => {
      pendingApprovals.delete(approvalId);
      signal?.removeEventListener("abort", handleAbort);
    };

    const handleAbort = () => {
      cleanup();
      resolve({ approved: false, note: "会话已中止，命令未执行。" });
    };

    if (signal?.aborted) {
      resolve({ approved: false, note: "会话已中止，命令未执行。" });
      return;
    }

    signal?.addEventListener("abort", handleAbort, { once: true });
    pendingApprovals.set(approvalId, {
      approvalId,
      sessionId,
      command,
      createdAt: Date.now(),
      resolve: (decision) => {
        cleanup();
        resolve(decision);
      },
    });
  });

  return { approvalId, promise };
}

type RunCommandToolInput = {
  command: string;
  reason: string;
  riskLevel?: CommandRiskLevel;
  timeoutSeconds?: number;
};

function buildTerminalAgentSystemPrompt(params: {
  globalPrompt: string;
  profilePrompt?: string;
  hostName: string;
  hostAddress: string;
  username: string;
  osVersion?: string;
  kernel?: string;
}): string {
  const hostInfoLines = [
    `- 节点名称：${params.hostName}`,
    `- SSH 连接：${params.username}@${params.hostAddress}`,
    params.osVersion ? `- 操作系统：${params.osVersion}` : null,
    params.kernel ? `- 内核版本：${params.kernel}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const corePrompt = `你是「AI 终端运维助手」，正直接连接在一台 Linux 主机的实时交互式 SSH 终端上，协助管理员通过自然语言完成运维诊断与操作。

当前目标主机信息：
${hostInfoLines}

核心工作准则：
1. **优先实测而非猜测**：当用户询问主机状态（如端口占用、进程、内存、磁盘、服务状态、网络配置、日志等）时，直接调用 \`run_terminal_command\` 工具在终端中执行非交互式命令获取真实输出，再基于真实输出回答。
2. **禁止使用会阻塞挂起的交互式命令**：严禁运行 \`top\`（请用 \`top -bn1 | head -n 25\` 或 \`ps aux --sort=-%cpu | head -n 15\`）、\`htop\`、\`vim\`、\`nano\`、\`less\`、\`more\`、\`tail -f\`、\`watch\` 等会持续占屏等待输入的命令。\`ping\` 必须加 \`-c 4\`，\`journalctl\` 必须加 \`--no-pager -n 50\`。
3. **命令简洁、精准、兼容**：例如查监听端口优先使用 \`ss -tulpn\`（若权限受限可提醒或结合 \`netstat\`），查服务用 \`systemctl status <name> --no-pager\`，输出过长时主动用 \`head\` / \`grep\` 过滤关键信息。
4. **安全与风险分级**：如实评估 \`riskLevel\`（只读查询填 \`safe\`，写文件/重启服务等填 \`caution\`，删除/关机/改防火墙/停止服务等填 \`danger\`）。高危或变更命令会先弹出给管理员审批；若管理员拒绝执行，请尊重决定并给出安全的替代建议或手动命令说明。
5. **清晰总结**：命令执行完成后，用简洁易读的中文 Markdown 给管理员总结关键结果（合适时使用表格或要点列表突出端口、进程、异常项与建议）。
6. **严禁伪造命令执行**：每当需要查询或修改主机状态（包括用户要求“重试”或“再次确认”时），必须真正调用 \`run_terminal_command\` 工具执行命令；严禁在纯文本回复中手写伪造的命令执行标记（如 \`[命令: ...]\`）或编造未实际执行的终端输出。`;

  return [params.globalPrompt, params.profilePrompt, corePrompt]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join("\n\n");
}

const HISTORY_COMMAND_OUTPUT_LIMIT = 2000;

function truncateHistoryOutput(raw: string | undefined): string {
  const text = (raw ?? "").trim();
  if (text.length <= HISTORY_COMMAND_OUTPUT_LIMIT) {
    return text || "(无输出)";
  }
  return `${text.slice(0, HISTORY_COMMAND_OUTPUT_LIMIT)}\n...(输出过长已截断)`;
}

/**
 * 将前端对话历史重建为标准的 AI SDK ModelMessage（含真实 tool-call / tool-result 消息对），
 * 避免把历史命令拼接进 assistant 纯文本导致模型模仿该文本格式“虚空调用命令”。
 */
export function buildTerminalModelMessages(
  messages: readonly AiTerminalChatMessageInput[],
): ModelMessage[] {
  const result: ModelMessage[] = [];
  const recent = messages.slice(-24);

  recent.forEach((m, msgIdx) => {
    const trimmedContent = m.content.trim();
    if (m.role === "user") {
      if (trimmedContent.length > 0) {
        result.push({ role: "user", content: m.content });
      }
      return;
    }

    const validCommands = (m.commands ?? []).filter(
      (c) => typeof c.command === "string" && c.command.trim().length > 0,
    );

    if (validCommands.length > 0) {
      const resolvedCalls = validCommands.map((c, cmdIdx) => ({
        ...c,
        toolCallId:
          typeof c.toolCallId === "string" && c.toolCallId.trim().length > 0
            ? c.toolCallId.trim()
            : `hist_${msgIdx}_${cmdIdx}`,
      }));

      result.push({
        role: "assistant",
        content: resolvedCalls.map((c) => ({
          type: "tool-call" as const,
          toolCallId: c.toolCallId,
          toolName: "run_terminal_command",
          input: {
            command: c.command.trim(),
            reason: c.reason?.trim() || "执行终端诊断命令",
          },
        })),
      });

      result.push({
        role: "tool",
        content: resolvedCalls.map((c) => ({
          type: "tool-result" as const,
          toolCallId: c.toolCallId,
          toolName: "run_terminal_command",
          output: {
            type: "json" as const,
            value:
              c.status === "rejected"
                ? {
                    executed: false,
                    rejectedByAdmin: true,
                    message: c.rejectedReason?.trim() || "管理员拒绝了该命令。",
                  }
                : {
                    executed: true,
                    exitCode: c.exitCode ?? null,
                    output: truncateHistoryOutput(c.output),
                  },
          },
        })),
      });
    }

    if (trimmedContent.length > 0) {
      result.push({ role: "assistant", content: m.content });
    }
  });

  return result;
}

/**
 * 执行一轮 AI 终端对话：支持多步自动调用 SSH 终端命令、高危命令人工审批拦截与流式输出总结。
 */
export async function runAiTerminalTurn(params: {
  sessionId: string;
  messages: AiTerminalChatMessageInput[];
  profileId?: string;
  approvalPolicy?: ApprovalPolicy;
  signal?: AbortSignal;
  emit: (event: AiTerminalSseEvent) => void;
}): Promise<void> {
  const sessionInfo = sshSessionManager.getSessionInfo(params.sessionId);
  if (!sessionInfo || sessionInfo.status !== "ready") {
    throw new Error("关联的 SSH 终端会话未就绪或已关闭，请重新打开 AI 终端。");
  }

  const hostRecord = getSshHostRecord(sessionInfo.hostId);
  const { settings, profile } = resolveActiveAiProfile(params.profileId);
  const model = buildLanguageModel(profile);
  const approvalPolicy: ApprovalPolicy = params.approvalPolicy ?? "strict";

  params.emit({
    type: "meta",
    model: profile.model,
    provider: profile.provider,
    profileName: profile.name,
    hostName: sessionInfo.hostName,
  });

  const systemPrompt = buildTerminalAgentSystemPrompt({
    globalPrompt: settings.globalSystemPrompt,
    profilePrompt: profile.systemPrompt,
    hostName: sessionInfo.hostName,
    hostAddress: sessionInfo.hostAddress,
    username: sessionInfo.username,
    osVersion: hostRecord?.lastTelemetry?.osVersion,
    kernel: hostRecord?.lastTelemetry?.kernel,
  });

  const modelMessages = buildTerminalModelMessages(params.messages);

  const runTerminalCommandTool = tool({
    description:
      "在当前主机的真实交互式 SSH 终端中执行一条非交互式 Shell 命令，并返回标准输出与退出码。管理员会实时在左侧终端看到命令与结果。",
    inputSchema: jsonSchema<RunCommandToolInput>({
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "要执行的单行非交互式 Linux Shell 命令（禁止 top/vim/tail -f 等阻塞命令）",
        },
        reason: {
          type: "string",
          description: "简短中文说明执行该命令的目的（展示给管理员看）",
        },
        riskLevel: {
          type: "string",
          enum: ["safe", "caution", "danger"],
          description:
            "命令风险等级：safe=纯只读查询，caution=轻度状态变更/写文件/重启服务，danger=删除/停服/关机/防火墙等高危操作",
        },
        timeoutSeconds: {
          type: "number",
          description: "可选超时秒数（默认 25 秒，范围 5-90）",
        },
      },
      required: ["command", "reason"],
    }),
    execute: async (input, { toolCallId, abortSignal }) => {
      const effectiveSignal = abortSignal ?? params.signal;
      const trimmedCmd = input.command.trim();
      const aiReason = input.reason?.trim() || "执行终端诊断命令";

      const assessment = assessCommandRisk(trimmedCmd, {
        aiSuggestedRisk: input.riskLevel,
        policy: approvalPolicy,
      });

      let autoApproved = true;
      if (assessment.requiresApproval) {
        autoApproved = false;
        const { approvalId, promise } = waitForApproval(
          params.sessionId,
          trimmedCmd,
          effectiveSignal,
        );

        params.emit({
          type: "approval_required",
          approvalId,
          toolCallId,
          command: trimmedCmd,
          riskLevel: assessment.riskLevel,
          reasons: assessment.reasons,
          aiReason,
        });

        const decision = await promise;
        if (!decision.approved) {
          const rejectReason = decision.note?.trim() || "管理员拒绝执行该命令。";
          params.emit({
            type: "command_rejected",
            toolCallId,
            command: trimmedCmd,
            reason: rejectReason,
          });
          return {
            executed: false,
            rejected: true,
            reason: rejectReason,
          };
        }
      }

      params.emit({
        type: "command_start",
        toolCallId,
        command: trimmedCmd,
        riskLevel: assessment.riskLevel,
        aiReason,
        autoApproved,
      });

      try {
        const timeoutMs =
          typeof input.timeoutSeconds === "number" && Number.isFinite(input.timeoutSeconds)
            ? Math.max(5_000, Math.min(90_000, Math.round(input.timeoutSeconds * 1000)))
            : 25_000;

        const execResult = await sshSessionManager.runCommandInSession(
          params.sessionId,
          trimmedCmd,
          {
            timeoutMs,
            signal: effectiveSignal,
          },
        );

        params.emit({
          type: "command_result",
          toolCallId,
          command: trimmedCmd,
          exitCode: execResult.exitCode,
          output: execResult.output,
          durationMs: execResult.durationMs,
          timedOut: execResult.timedOut,
          aborted: execResult.aborted,
          truncated: execResult.truncated,
        });

        return {
          executed: true,
          exitCode: execResult.exitCode,
          timedOut: execResult.timedOut,
          aborted: execResult.aborted,
          truncated: execResult.truncated,
          output: execResult.output || "（命令无输出）",
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "终端命令执行失败。";
        params.emit({
          type: "command_result",
          toolCallId,
          command: trimmedCmd,
          exitCode: -1,
          output: message,
          durationMs: 0,
          timedOut: false,
          aborted: false,
          truncated: false,
        });
        return {
          executed: false,
          error: message,
        };
      }
    },
  });

  const result = streamText({
    model,
    system: systemPrompt,
    messages: modelMessages,
    tools: {
      run_terminal_command: runTerminalCommandTool,
    },
    stopWhen: stepCountIs(8),
    temperature: profile.temperature ?? 0.2,
    ...(profile.maxOutputTokens ? { maxOutputTokens: profile.maxOutputTokens } : {}),
    abortSignal: params.signal,
  });

  for await (const part of result.fullStream) {
    if (part.type === "text-delta") {
      if (part.text) {
        params.emit({ type: "text_delta", text: part.text });
      }
    } else if (part.type === "reasoning-delta") {
      if (part.text) {
        params.emit({ type: "reasoning_delta", text: part.text });
      }
    } else if (part.type === "error") {
      const errMsg =
        part.error instanceof Error
          ? part.error.message
          : typeof part.error === "string"
            ? part.error
            : "模型流式响应发生错误。";
      params.emit({ type: "error", message: errMsg });
    }
  }

  params.emit({ type: "done" });
}
