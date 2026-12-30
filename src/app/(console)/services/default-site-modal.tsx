"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import { Switch as GlassSwitch } from "@home-network/liquid-glass/controls/Switch";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useEffect, useMemo, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import { MAX_CUSTOM_HTML_LENGTH } from "@/lib/services/access-control";
import type {
  DefaultSiteMode,
  DefaultSiteSettings,
  SslCertificatePublic,
} from "@/lib/services/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import type { ServicesPayloadUpdate } from "./reverse-proxy-modal";

interface DefaultSiteModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings?: DefaultSiteSettings;
  certificates: SslCertificatePublic[];
  onSaved: (payload: ServicesPayloadUpdate, notice: string) => void;
  onError: (message: string) => void;
}

export function DefaultSiteModal({
  open,
  onOpenChange,
  settings,
  certificates,
  onSaved,
  onError,
}: DefaultSiteModalProps) {
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [mode, setMode] = useState<DefaultSiteMode>("built-in");
  const [customHtml, setCustomHtml] = useState("");
  const [redirectUrl, setRedirectUrl] = useState("");
  const [sslCertId, setSslCertId] = useState("");

  useEffect(() => {
    if (!open) return;
    setEnabled(settings?.enabled ?? true);
    setMode(settings?.mode ?? "built-in");
    setCustomHtml(settings?.customHtml ?? "");
    setRedirectUrl(settings?.redirectUrl ?? "");
    setSslCertId(settings?.sslCertId ?? "");
  }, [open, settings]);

  const certOptions = useMemo(
    () => [
      { value: "", label: "自动（第一张有效证书）" },
      ...certificates.map((c) => ({
        value: c.id,
        label: `${c.name} (${c.domains[0] ?? ""})${c.hasCertFiles ? "" : " · 待签发"}`,
      })),
    ],
    [certificates],
  );

  const handleSave = async () => {
    setSaving(true);
    try {
      const data = await apiFetch<ServicesPayloadUpdate & { ok?: boolean; error?: string }>(
        "/api/services",
        {
          method: "PUT",
          fallbackError: "保存默认站点设置失败。",
          body: JSON.stringify({
            defaultSite: { enabled, mode, customHtml, redirectUrl, sslCertId },
          }),
        },
      );
      onSaved(data, "默认站点设置已保存，点击「下发配置」同步到各 Nginx 节点。");
      onOpenChange(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存默认站点设置失败。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title="默认站点设置"
      widthClassName="w-[min(92vw,40rem)]"
      bodyClassName="space-y-3.5 px-5 py-4"
      footer={
        <div className="flex justify-end gap-2">
          <GlassButton size="sm" onClick={() => onOpenChange(false)}>
            取消
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存"}
          </GlassButton>
        </div>
      }
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs leading-relaxed opacity-65">
          兜底 IP 直接访问与未匹配任何服务域名的请求（80 恒覆盖；存在 SSL 服务时同时覆盖
          443）。关闭后未匹配请求将落到节点自身的默认站点。
        </p>
        <GlassSwitch
          size="sm"
          label="启用"
          labelSide="left"
          checked={enabled}
          onChange={setEnabled}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs opacity-65">站点内容</span>
        <GlassTabs
          aria-label="默认站点内容形态"
          size="sm"
          value={mode}
          onValueChange={(v) => setMode(v as DefaultSiteMode)}
          options={[
            { value: "built-in", label: "内置默认页" },
            { value: "html", label: "自定义 HTML" },
            { value: "redirect", label: "301 重定向" },
          ]}
        />
      </div>

      {mode === "html" ? (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">自定义 HTML（≤64KB）</span>
          <textarea
            rows={6}
            value={customHtml}
            onChange={(e) => setCustomHtml(e.target.value)}
            placeholder="<!DOCTYPE html>…"
            className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-2.5 font-mono text-xs outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
          />
          <span className="text-[11px] opacity-55">
            {customHtml.length} / {MAX_CUSTOM_HTML_LENGTH} 字符
          </span>
        </div>
      ) : null}

      {mode === "redirect" ? (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">重定向目标地址（http/https 绝对 URL）</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={redirectUrl}
            onValueChange={setRedirectUrl}
            placeholder="https://example.com/"
          />
          <span className="text-[11px] opacity-55">跳转到该地址本身，不携带原请求路径。</span>
        </div>
      ) : null}

      <GlassSelect
        label="443 默认站点证书"
        value={sslCertId}
        onValueChange={(v) => setSslCertId(v ?? "")}
        options={certOptions}
        className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:text-xs!"
      />
      <p className="text-[11px] leading-relaxed opacity-55">
        仅在存在启用 SSL 的服务时生成 443 默认站点；IP 的 HTTPS
        访问与证书域名不匹配，浏览器提示证书告警属预期现象。
      </p>
    </DraggableGlassDialog>
  );
}
