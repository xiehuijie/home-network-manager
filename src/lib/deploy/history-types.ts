import { randomUUID } from "node:crypto";

export type DeployHistoryModule = "mesh" | "services" | "proxy";

export type ConfigFileLanguage = "ini" | "nginx" | "yaml" | "text" | "html";

export type ConfigFileSnapshot = {
  id: string;
  label: string;
  path: string;
  language: ConfigFileLanguage;
  content: string;
  hostName?: string;
};

export type DeployHistoryNodeResult = {
  hostId: string;
  hostName: string;
  ok: boolean;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  error?: string;
  durationMs?: number;
};

export type DeployHistoryEntry = {
  id: string;
  module: DeployHistoryModule;
  deployedAt: string;
  overallOk: boolean;
  summary: string;
  nodeResults: DeployHistoryNodeResult[];
  files: ConfigFileSnapshot[];
};

export const DEFAULT_MAX_DEPLOY_HISTORY = 20;

export function createDeployHistoryEntry(
  input: Omit<DeployHistoryEntry, "id"> & { id?: string },
): DeployHistoryEntry {
  return {
    id: input.id ?? `dh-${input.module}-${randomUUID().slice(0, 8)}`,
    module: input.module,
    deployedAt: input.deployedAt,
    overallOk: input.overallOk,
    summary: input.summary,
    nodeResults: input.nodeResults,
    files: input.files,
  };
}

/**
 * 将新的下发记录插入队头，并按最大保留条数截断（默认保留最近 20 条）。
 */
export function appendDeployHistory(
  existing: DeployHistoryEntry[] | undefined,
  nextEntry: DeployHistoryEntry,
  maxEntries = DEFAULT_MAX_DEPLOY_HISTORY,
): DeployHistoryEntry[] {
  const list = Array.isArray(existing) ? existing : [];
  const deduped = list.filter((item) => item.id !== nextEntry.id);
  return [nextEntry, ...deduped].slice(0, Math.max(1, maxEntries));
}
