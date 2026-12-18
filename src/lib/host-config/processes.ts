import { sshExecutor } from "../ssh/executor";

import type {
  HostListeningPort,
  HostLoadSummary,
  HostProcessEntry,
  HostTaskManagerSnapshot,
} from "./types";

const PROTECTED_PIDS = new Set([1]);

/**
 * 解析 `ss -tulnpH` 输出为端口占用列表
 */
export function parseListeningPortsOutput(raw: string): HostListeningPort[] {
  const ports: HostListeningPort[] = [];
  const seen = new Set<string>();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 5) continue;

    const protocol = cols[0] ?? "";
    const state = cols[1] ?? "";
    const localAddrPort = cols[4] ?? "";
    const procCol = cols.slice(6).join(" ");

    // 提取端口号（支持 [::]:80, 0.0.0.0:22, *:443, 127.0.0.1%lo:53）
    const lastColon = localAddrPort.lastIndexOf(":");
    if (lastColon < 0) continue;
    const localAddress = localAddrPort.slice(0, lastColon).replace(/^\[|\]$/g, "");
    const portStr = localAddrPort.slice(lastColon + 1);
    const port = Number.parseInt(portStr, 10);
    if (!Number.isFinite(port)) continue;

    let pid: number | undefined;
    let processName: string | undefined;
    const procMatch = /"([^"]+)",pid=(\d+)/.exec(procCol);
    if (procMatch) {
      processName = procMatch[1];
      pid = Number.parseInt(procMatch[2], 10);
    }

    const dedupKey = `${protocol}|${localAddress}|${port}|${pid ?? ""}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    ports.push({
      protocol,
      state,
      localAddress,
      port,
      pid,
      processName,
    });
  }

  return ports.sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol));
}

/**
 * 解析 `ps -eo pid=,ppid=,user:20=,stat=,pcpu=,pmem=,rss=,etime=,comm=,args=` 输出
 */
export function parseProcessesOutput(
  raw: string,
  portsByPid: Map<number, string[]>,
): HostProcessEntry[] {
  const entries: HostProcessEntry[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // 前 9 列无空格，第 10 列为完整命令行 args
    const match =
      /^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(
        trimmed,
      );
    if (!match) continue;

    const pid = Number.parseInt(match[1], 10);
    const ppid = Number.parseInt(match[2], 10);
    if (!Number.isFinite(pid)) continue;

    const comm = match[9];
    const command = match[10]?.trim() || comm;

    entries.push({
      pid,
      ppid,
      user: match[3],
      state: match[4],
      cpuPercent: Number.parseFloat(match[5]) || 0,
      memPercent: Number.parseFloat(match[6]) || 0,
      rssKb: Number.parseInt(match[7], 10) || 0,
      elapsed: match[8],
      comm,
      command,
      listeningPorts: portsByPid.get(pid) ?? [],
    });
  }

  return entries;
}

export function parseTaskManagerOutput(stdout: string): HostTaskManagerSnapshot {
  const extract = (name: string) => {
    const regex = new RegExp(`___${name}_BEGIN___\\r?\\n([\\s\\S]*?)___${name}_END___`);
    return regex.exec(stdout)?.[1]?.trim() ?? "";
  };

  const loadRaw = extract("LOAD");
  const loadParts = loadRaw.split(/\s+/);
  const load1m = Number.parseFloat(loadParts[0] ?? "0") || 0;
  const load5m = Number.parseFloat(loadParts[1] ?? "0") || 0;
  const load15m = Number.parseFloat(loadParts[2] ?? "0") || 0;
  const procRatio = (loadParts[3] ?? "0/0").split("/");
  const runningProcesses = Number.parseInt(procRatio[0] ?? "0", 10) || 0;
  const totalFromLoad = Number.parseInt(procRatio[1] ?? "0", 10) || 0;

  const cpuCores = Number.parseInt(extract("CORES"), 10) || 1;
  const uptimeSeconds =
    Math.floor(Number.parseFloat(extract("UPTIME").split(/\s+/)[0] ?? "0")) || 0;

  const memMap = new Map<string, number>();
  for (const line of extract("MEM").split(/\r?\n/)) {
    const m = /^(\w+):\s+(\d+)/.exec(line.trim());
    if (m) {
      memMap.set(m[1], Number.parseInt(m[2], 10));
    }
  }
  const memTotalKb = memMap.get("MemTotal") ?? 0;
  const memAvailKb = memMap.get("MemAvailable") ?? memMap.get("MemFree") ?? 0;
  const swapTotalKb = memMap.get("SwapTotal") ?? 0;
  const swapFreeKb = memMap.get("SwapFree") ?? 0;

  const listeningPorts = parseListeningPortsOutput(extract("PORTS"));
  const portsByPid = new Map<number, string[]>();
  for (const p of listeningPorts) {
    if (p.pid === undefined) continue;
    const list = portsByPid.get(p.pid) ?? [];
    const label = `${p.protocol}/${p.port}`;
    if (!list.includes(label)) list.push(label);
    portsByPid.set(p.pid, list);
  }

  const processes = parseProcessesOutput(extract("PS"), portsByPid);

  const summary: HostLoadSummary = {
    load1m,
    load5m,
    load15m,
    cpuCores,
    memTotalMb: Math.round(memTotalKb / 1024),
    memAvailableMb: Math.round(memAvailKb / 1024),
    memUsedMb: Math.max(0, Math.round((memTotalKb - memAvailKb) / 1024)),
    swapTotalMb: Math.round(swapTotalKb / 1024),
    swapUsedMb: Math.max(0, Math.round((swapTotalKb - swapFreeKb) / 1024)),
    uptimeSeconds,
    totalProcesses: processes.length || totalFromLoad,
    runningProcesses,
  };

  return {
    collectedAt: new Date().toISOString(),
    summary,
    processes,
    listeningPorts,
  };
}

export async function getHostTaskManagerSnapshot(hostId: string): Promise<HostTaskManagerSnapshot> {
  const script = [
    "echo '___LOAD_BEGIN___'",
    "cat /proc/loadavg 2>/dev/null || true",
    "echo '___LOAD_END___'",
    "echo '___CORES_BEGIN___'",
    "nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null || echo 1",
    "echo '___CORES_END___'",
    "echo '___UPTIME_BEGIN___'",
    "cat /proc/uptime 2>/dev/null || true",
    "echo '___UPTIME_END___'",
    "echo '___MEM_BEGIN___'",
    "grep -E '^(MemTotal|MemFree|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null || true",
    "echo '___MEM_END___'",
    "echo '___PORTS_BEGIN___'",
    "ss -tulnpH 2>/dev/null || true",
    "echo '___PORTS_END___'",
    "echo '___PS_BEGIN___'",
    "ps -eo pid=,ppid=,user:20=,stat=,pcpu=,pmem=,rss=,etime=,comm=,args= --sort=-pcpu 2>/dev/null | head -n 300 || true",
    "echo '___PS_END___'",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: "采集任务管理器进程与端口信息",
      metadata: { action: "任务管理器采集" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.includes("___PS_BEGIN___")) {
    throw new Error(res.stderr.trim() || "采集进程与端口信息失败。");
  }

  return parseTaskManagerOutput(res.stdout);
}

export async function killHostProcess(
  hostId: string,
  pid: number,
  signal: "TERM" | "KILL" = "TERM",
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("无效的进程 PID。");
  }
  if (PROTECTED_PIDS.has(pid)) {
    throw new Error(`禁止终止关键系统进程 PID ${pid}。`);
  }
  const sig = signal === "KILL" ? "KILL" : "TERM";
  const res = await sshExecutor.exec(hostId, `kill -s ${sig} ${pid}`, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `向进程 PID ${pid} 发送 SIG${sig}`,
      metadata: { action: `终止进程 (SIG${sig})`, target: `PID ${pid}` },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || `终止进程 PID ${pid} 失败。`);
  }
}
