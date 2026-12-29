"use client";

import type { TopologyFocusPath, TopologyViewMode } from "@/lib/mesh/topology-model";

import { SearchIcon } from "./icons";

type TopologyToolbarProps = {
  viewMode: TopologyViewMode;
  onViewModeChange: (mode: TopologyViewMode) => void;
  onlyOnlineRoaming: boolean;
  onOnlyOnlineRoamingChange: (next: boolean) => void;
  showSiteLinks: boolean;
  onShowSiteLinksChange: (next: boolean) => void;
  search: string;
  onSearchChange: (next: string) => void;
  clientCount: number;
  onlineRoamingCount: number;
  spot: TopologyFocusPath | null;
  onClearFocus: () => void;
};

const VIEW_OPTIONS: Array<{ value: TopologyViewMode; label: string }> = [
  { value: "all", label: "全网拓扑" },
  { value: "sites", label: "仅站点" },
  { value: "roaming", label: "仅漫游链路" },
];

export function TopologyToolbar({
  viewMode,
  onViewModeChange,
  onlyOnlineRoaming,
  onOnlyOnlineRoamingChange,
  showSiteLinks,
  onShowSiteLinksChange,
  search,
  onSearchChange,
  clientCount,
  onlineRoamingCount,
  spot,
  onClearFocus,
}: TopologyToolbarProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-900/10 bg-white/85 p-1 text-[11px] shadow-sm backdrop-blur-md dark:border-white/10 dark:bg-slate-900/85">
          {VIEW_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onViewModeChange(opt.value)}
              className={`rounded-lg px-2.5 py-1 font-medium transition ${
                viewMode === opt.value
                  ? "bg-sky-600 text-white shadow-xs"
                  : "opacity-70 hover:bg-slate-900/5 hover:opacity-100 dark:hover:bg-white/10"
              }`}
            >
              {opt.label}
            </button>
          ))}

          {clientCount > 0 && viewMode !== "sites" ? (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-slate-900/15 dark:bg-white/15" />
              <button
                type="button"
                onClick={() => onOnlyOnlineRoamingChange(!onlyOnlineRoaming)}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  onlyOnlineRoaming
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "opacity-70 hover:bg-slate-900/5 hover:opacity-100 dark:hover:bg-white/10"
                }`}
              >
                仅看在线漫游 ({onlineRoamingCount})
              </button>
            </>
          ) : null}

          {viewMode !== "roaming" ? (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-slate-900/15 dark:bg-white/15" />
              <button
                type="button"
                onClick={() => onShowSiteLinksChange(!showSiteLinks)}
                title="站点两两之间的全互联直连边（细虚线，弱化显示）"
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  showSiteLinks
                    ? "bg-slate-700 text-white shadow-xs dark:bg-slate-600"
                    : "opacity-70 hover:bg-slate-900/5 hover:opacity-100 dark:hover:bg-white/10"
                }`}
              >
                站点互联 {showSiteLinks ? "开" : "关"}
              </button>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex h-8 items-center gap-1.5 rounded-xl border border-slate-900/10 bg-white/85 px-2.5 text-[11px] shadow-sm backdrop-blur-md dark:border-white/10 dark:bg-slate-900/85">
            <SearchIcon />
            <input
              type="search"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索节点 / IP / 网段"
              aria-label="搜索拓扑节点"
              className="h-full w-36 bg-transparent text-[11px] outline-none placeholder:opacity-50 sm:w-44"
            />
          </label>
          {spot ? (
            <button
              type="button"
              onClick={onClearFocus}
              className="rounded-lg border border-slate-900/10 bg-white/85 px-2.5 py-1.5 text-[11px] font-medium shadow-sm transition hover:bg-slate-900/5 dark:border-white/10 dark:bg-slate-900/85 dark:hover:bg-white/10"
            >
              清除聚焦
            </button>
          ) : null}
        </div>
      </div>

      {spot ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-500/25 bg-sky-50/80 px-3 py-1.5 text-[11px] dark:border-sky-400/25 dark:bg-sky-950/40">
          <span className="font-medium text-sky-700 dark:text-sky-300">聚焦链路</span>
          <span className="font-mono text-slate-700 dark:text-slate-200">
            {spot.chain.join(" / ")}
          </span>
          {spot.routeText ? (
            <span className="rounded-full bg-sky-500/12 px-2 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
              {spot.routeText}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
