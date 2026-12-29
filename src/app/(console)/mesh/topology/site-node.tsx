"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";

import { formatBytesShort } from "@/lib/format";

import { ServerHubIcon } from "./icons";
import type { TopologyFlowNode } from "./types";

const HIDDEN_HANDLE = "size-1! border-0! bg-transparent! opacity-0!";

function statusDotClass(active: boolean | null): string {
  if (active === true) return "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]";
  if (active === false) return "bg-rose-500";
  return "bg-slate-400";
}

export function SiteFlowNode({ data }: NodeProps<TopologyFlowNode>) {
  const site = data.site;
  if (!site) return null;

  const borderClass = data.focused
    ? "border-sky-500 ring-2 ring-sky-500/35 shadow-sky-500/20"
    : data.matched
      ? "border-amber-400 ring-2 ring-amber-400/45 shadow-amber-500/20"
      : site.active === true
        ? site.isHub
          ? "border-emerald-500/50 shadow-emerald-500/10"
          : "border-sky-500/40 shadow-sky-500/10"
        : site.active === false
          ? "border-rose-500/50 shadow-rose-500/10"
          : "border-slate-900/15 dark:border-white/15";

  return (
    <div
      className={`w-52 cursor-pointer rounded-2xl border bg-white/92 px-3 py-2.5 text-slate-900 shadow-md backdrop-blur-md transition-opacity duration-200 dark:bg-slate-900/90 dark:text-slate-100 ${borderClass} ${
        data.dimmed ? "opacity-25" : "opacity-100"
      }`}
    >
      <Handle type="target" position={Position.Top} id="site-top-in" className={HIDDEN_HANDLE} />
      <Handle type="source" position={Position.Top} id="site-top-out" className={HIDDEN_HANDLE} />
      <Handle
        type="source"
        position={Position.Bottom}
        id="site-bottom-out"
        className={HIDDEN_HANDLE}
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id="site-bottom-in"
        className={HIDDEN_HANDLE}
      />
      <Handle type="source" position={Position.Right} id="out-right" className={HIDDEN_HANDLE} />

      <div className="flex items-center gap-2">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-xl bg-slate-900/5 dark:bg-white/10">
          <ServerHubIcon isHub={site.isHub} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold">{site.name}</span>
            {site.isHub ? (
              <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                Hub
              </span>
            ) : null}
          </div>
          <p className="truncate font-mono text-[10px] opacity-60">
            {site.wgAddress}
            {site.listenPort ? ` · :${site.listenPort}` : ""}
          </p>
        </div>
        <span className={`size-2.5 shrink-0 rounded-full ${statusDotClass(site.active)}`} />
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10px]">
        <span className="truncate opacity-60">{site.lanCidr || "—"}</span>
        <span className="shrink-0 opacity-70">
          ↓{formatBytesShort(site.totalRx)} / ↑{formatBytesShort(site.totalTx)}
        </span>
      </div>
    </div>
  );
}
