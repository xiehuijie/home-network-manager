"use client";

import { GlassBadge, GlassButton, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useState } from "react";

import type { HostTimeInfo } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

type TimeConfigPanelProps = {
  host: SshHostPublic;
};

const COMMON_TIMEZONES = [
  { value: "Asia/Shanghai", label: "Asia/Shanghai (北京时间 UTC+8)" },
  { value: "Asia/Hong_Kong", label: "Asia/Hong_Kong (香港时间 UTC+8)" },
  { value: "Asia/Taipei", label: "Asia/Taipei (台北时间 UTC+8)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (东京时间 UTC+9)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (新加坡 UTC+8)" },
  { value: "UTC", label: "UTC (协调世界时)" },
  { value: "Europe/London", label: "Europe/London (伦敦)" },
  { value: "America/New_York", label: "America/New_York (美东)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (美西)" },
];

export function TimeConfigPanel({ host }: TimeConfigPanelProps) {
  const [info, setInfo] = useState<HostTimeInfo | null>(null);
  const [timezone, setTimezone] = useState("Asia/Shanghai");
  const [customTimezone, setCustomTimezone] = useState("");
  const [ntpEnabled, setNtpEnabled] = useState(true);
  const [ntpServersText, setNtpServersText] = useState("");
  const [manualDateTime, setManualDateTime] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/time`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        info?: HostTimeInfo;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.info) {
        setError(data?.error ?? "读取时间与时区信息失败。");
        return;
      }
      setInfo(data.info);
      const isPreset = COMMON_TIMEZONES.some((t) => t.value === data.info!.timezone);
      if (isPreset) {
        setTimezone(data.info.timezone);
        setCustomTimezone("");
      } else {
        setCustomTimezone(data.info.timezone);
      }
      setNtpEnabled(data.info.ntpEnabled);
      setNtpServersText(data.info.ntpServers.join(" "));
    } catch {
      setError("网络异常，无法读取时间配置。");
    } finally {
      setLoading(false);
    }
  }, [host.id]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const targetTz = customTimezone.trim() || timezone;
      const ntpServers = ntpServersText
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch(`/api/ssh/hosts/${host.id}/config/time`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timezone: targetTz,
          ntpEnabled,
          ntpServers: ntpServers.length > 0 ? ntpServers : undefined,
          manualDateTime: !ntpEnabled && manualDateTime.trim() ? manualDateTime.trim() : undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        info?: HostTimeInfo;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.info) {
        setError(data?.error ?? "保存时间配置失败。");
        return;
      }
      setInfo(data.info);
      setSuccess("时间与时区配置已更新生效。");
    } catch {
      setError("提交时间配置请求失败。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">时间、时区与 NTP 校时</h3>
          <p className="text-xs opacity-65">
            管理远端主机的系统时区、NTP 自动对时服务及上游校时服务器。
          </p>
        </div>
        <GlassButton size="sm" disabled={loading} onClick={() => void loadInfo()}>
          {loading ? "读取中…" : "刷新时间"}
        </GlassButton>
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

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <GlassCard className="p-3.5 text-xs">
          <div className="text-[11px] opacity-60">当前本地时间</div>
          <div className="mt-1 font-mono font-semibold">{info?.localTime || "—"}</div>
          <div className="mt-0.5 font-mono text-[11px] opacity-55">{info?.utcTime || ""}</div>
        </GlassCard>
        <GlassCard className="p-3.5 text-xs">
          <div className="text-[11px] opacity-60">当前时区</div>
          <div className="mt-1 font-mono font-semibold">{info?.timezone || "—"}</div>
        </GlassCard>
        <GlassCard className="p-3.5 text-xs">
          <div className="text-[11px] opacity-60">NTP 同步状态</div>
          <div className="mt-1 flex items-center gap-2">
            <GlassBadge
              className={
                info?.ntpSynchronized
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
              }
            >
              {info?.ntpSynchronized ? "已同步" : info?.ntpEnabled ? "同步中" : "未启用"}
            </GlassBadge>
            <span className="font-mono text-[11px] opacity-60">{info?.ntpService ?? ""}</span>
          </div>
        </GlassCard>
      </div>

      <GlassCard className="flex flex-col gap-4 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <GlassSelect
            label="常用时区选择"
            className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-10! [&>button]:text-sm!"
            value={timezone}
            options={COMMON_TIMEZONES}
            onValueChange={(v) => {
              if (v) {
                setTimezone(v);
                setCustomTimezone("");
              }
            }}
          />
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium opacity-70">
              自定义 IANA 时区（留空则使用左侧所选）
            </span>
            <GlassInput
              placeholder="例如 Asia/Chongqing 或 Europe/Berlin"
              value={customTimezone}
              onValueChange={setCustomTimezone}
            />
          </label>
        </div>

        <div className="flex flex-col gap-3 border-t border-black/8 pt-3 dark:border-white/10">
          <label className="flex cursor-pointer items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={ntpEnabled}
              onChange={(e) => setNtpEnabled(e.target.checked)}
              className="size-3.5 rounded accent-sky-600"
            />
            <span className="font-medium">启用 NTP 网络自动校时（推荐）</span>
          </label>

          {ntpEnabled ? (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-70">
                NTP 服务器列表（空格分隔，留空保持系统默认）
              </span>
              <GlassInput
                placeholder="例如 ntp.aliyun.com cn.pool.ntp.org"
                value={ntpServersText}
                onValueChange={setNtpServersText}
              />
            </label>
          ) : (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-70">
                手动设置系统时间 (YYYY-MM-DD HH:MM:SS)
              </span>
              <GlassInput
                placeholder="例如 2026-12-18 23:30:00"
                value={manualDateTime}
                onValueChange={setManualDateTime}
              />
            </label>
          )}
        </div>

        <div className="flex justify-end">
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={saving || loading}
            onClick={() => void handleSave()}
          >
            {saving ? "应用中…" : "保存时间配置"}
          </GlassButton>
        </div>
      </GlassCard>
    </div>
  );
}
