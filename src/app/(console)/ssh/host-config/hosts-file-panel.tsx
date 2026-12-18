"use client";

import { GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useState } from "react";

import type { HostsFileEntry, HostsFileSnapshot } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

type HostsFilePanelProps = {
  host: SshHostPublic;
};

type EditableRow = {
  id: string;
  ip: string;
  hostnamesText: string;
  comment: string;
  enabled: boolean;
};

function toEditableRows(entries: HostsFileEntry[]): EditableRow[] {
  return entries.map((e) => ({
    id: e.id,
    ip: e.ip,
    hostnamesText: e.hostnames.join(" "),
    comment: e.comment ?? "",
    enabled: e.enabled,
  }));
}

export function HostsFilePanel({ host }: HostsFilePanelProps) {
  const [mode, setMode] = useState<"structured" | "raw">("structured");
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [rawText, setRawText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadHostsFile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/hosts-file`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostsFileSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "读取 /etc/hosts 失败。");
        return;
      }
      setRows(toEditableRows(data.snapshot.entries));
      setRawText(data.snapshot.raw);
    } catch {
      setError("网络请求失败，无法读取 /etc/hosts。");
    } finally {
      setLoading(false);
    }
  }, [host.id]);

  useEffect(() => {
    void loadHostsFile();
  }, [loadHostsFile]);

  function handleAddRow() {
    setRows((prev) => [
      ...prev,
      {
        id: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ip: "",
        hostnamesText: "",
        comment: "",
        enabled: true,
      },
    ]);
  }

  function handleUpdateRow(id: string, patch: Partial<EditableRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function handleDeleteRow(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const payload =
        mode === "structured"
          ? {
              mode: "structured" as const,
              entries: rows
                .filter((r) => r.ip.trim() || r.hostnamesText.trim())
                .map((r) => ({
                  ip: r.ip.trim(),
                  hostnames: r.hostnamesText
                    .split(/\s+/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                  comment: r.comment.trim() || undefined,
                  enabled: r.enabled,
                })),
            }
          : {
              mode: "raw" as const,
              raw: rawText,
            };

      const res = await fetch(`/api/ssh/hosts/${host.id}/config/hosts-file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostsFileSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "保存 /etc/hosts 失败。");
        return;
      }
      setRows(toEditableRows(data.snapshot.entries));
      setRawText(data.snapshot.raw);
      setSuccess("/etc/hosts 已备份并保存生效。");
    } catch {
      setError("保存 /etc/hosts 请求失败。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <GlassTabs
          aria-label="Hosts 编辑模式"
          size="sm"
          value={mode}
          onValueChange={(v) => setMode(v as "structured" | "raw")}
          options={[
            { value: "structured", label: `结构化条目 (${rows.length})` },
            { value: "raw", label: "原始文本编辑" },
          ]}
        />

        <div className="flex items-center gap-2">
          {mode === "structured" ? (
            <GlassButton size="sm" onClick={handleAddRow}>
              + 新增映射
            </GlassButton>
          ) : null}
          <GlassButton size="sm" disabled={loading || saving} onClick={() => void loadHostsFile()}>
            {loading ? "读取中…" : "重新读取"}
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={saving || loading}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存 /etc/hosts"}
          </GlassButton>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {success ? (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-200">
          {success}
        </div>
      ) : null}

      {mode === "structured" ? (
        <GlassCard className="flex max-h-[50vh] flex-col gap-2.5 overflow-auto p-3.5">
          {rows.length === 0 ? (
            <div className="py-8 text-center text-xs opacity-60">
              暂无解析条目，点击右上角「+ 新增映射」添加。
            </div>
          ) : (
            rows.map((row) => (
              <div
                key={row.id}
                className={`grid grid-cols-1 items-center gap-2 rounded-xl border p-2.5 sm:grid-cols-[auto_11rem_1fr_10rem_auto] ${
                  row.enabled
                    ? "border-black/8 bg-white/50 dark:border-white/10 dark:bg-white/[0.03]"
                    : "border-dashed border-black/10 bg-black/[0.02] opacity-60 dark:border-white/10"
                }`}
              >
                <input
                  type="checkbox"
                  checked={row.enabled}
                  title={row.enabled ? "已启用（取消勾选将注释该行）" : "已禁用（已注释）"}
                  onChange={(e) => handleUpdateRow(row.id, { enabled: e.target.checked })}
                  className="size-3.5 rounded accent-sky-600"
                />
                <GlassInput
                  size="sm"
                  placeholder="IP 地址"
                  value={row.ip}
                  onValueChange={(v) => handleUpdateRow(row.id, { ip: v })}
                />
                <GlassInput
                  size="sm"
                  placeholder="主机名（多个用空格分隔）"
                  value={row.hostnamesText}
                  onValueChange={(v) => handleUpdateRow(row.id, { hostnamesText: v })}
                />
                <GlassInput
                  size="sm"
                  placeholder="备注（可选）"
                  value={row.comment}
                  onValueChange={(v) => handleUpdateRow(row.id, { comment: v })}
                />
                <button
                  type="button"
                  onClick={() => handleDeleteRow(row.id)}
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-700 transition hover:bg-rose-500/20 dark:text-rose-300"
                >
                  删除
                </button>
              </div>
            ))
          )}
        </GlassCard>
      ) : (
        <textarea
          rows={16}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          spellCheck={false}
          className="w-full rounded-2xl border border-black/12 bg-slate-950/90 p-4 font-mono text-xs leading-relaxed text-slate-100 outline-none focus:border-sky-500 dark:border-white/12"
        />
      )}
    </div>
  );
}
