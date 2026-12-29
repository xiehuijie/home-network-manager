"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";

import { DeviceIcon } from "./icons";
import type { TopologyFlowNode } from "./types";

const HIDDEN_HANDLE = "size-1! border-0! bg-transparent! opacity-0!";

export function RoamingFlowNode({ data }: NodeProps<TopologyFlowNode>) {
  const client = data.client;
  if (!client) return null;

  const statusDot = client.reachable
    ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]"
    : client.handshakeOnline
      ? "bg-amber-400"
      : "bg-slate-400";

  const borderClass = data.focused
    ? "border-indigo-500 ring-2 ring-indigo-500/35 shadow-indigo-500/20"
    : data.matched
      ? "border-amber-400 ring-2 ring-amber-400/45 shadow-amber-500/20"
      : client.reachable
        ? "border-indigo-500/50 shadow-indigo-500/10"
        : client.handshakeOnline
          ? "border-amber-400/50 shadow-amber-500/10"
          : "border-slate-900/12 dark:border-white/15";

  return (
    <div
      className={`w-44 cursor-pointer rounded-2xl border bg-white/92 px-3 py-2 text-slate-900 shadow-md backdrop-blur-md transition-opacity duration-200 dark:bg-slate-900/90 dark:text-slate-100 ${borderClass} ${
        data.dimmed ? "opacity-25" : "opacity-100"
      }`}
    >
      <Handle type="target" position={Position.Left} id="in-left" className={HIDDEN_HANDLE} />

      <div className="flex items-center gap-2">
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10">
          <DeviceIcon />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="truncate text-xs font-semibold">{client.name}</span>
          <span
            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
              client.linkMode === "direct"
                ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            }`}
          >
            {client.linkMode === "direct" ? "直连" : "转发"}
          </span>
        </div>
        <span className={`size-2 shrink-0 rounded-full ${statusDot}`} />
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10px] opacity-65">
        <span className="truncate">{client.wgAddress}</span>
        <span className="shrink-0">
          可达 {client.reachableNodeCount}/{client.totalNodeCount}
        </span>
      </div>
    </div>
  );
}
