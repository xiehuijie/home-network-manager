"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { ProxySubscriptionProvider, TransparentProxyWorkspaceState } from "@/lib/proxy/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

interface SubscriptionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingSub: ProxySubscriptionProvider | null;
  onSaved: (
    payload: { state?: TransparentProxyWorkspaceState; configYaml?: string },
    notice: string,
  ) => void;
  onError: (message: string) => void;
}

export function SubscriptionModal({
  open,
  onOpenChange,
  editingSub,
  onSaved,
  onError,
}: SubscriptionModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [interval, setInterval] = useState("3600");
  const [healthUrl, setHealthUrl] = useState("https://www.gstatic.com/generate_204");

  useEffect(() => {
    if (!open) return;
    setName(editingSub?.name ?? "");
    setUrl(editingSub?.url ?? "");
    setInterval(String(editingSub?.intervalSeconds ?? 3600));
    setHealthUrl(editingSub?.healthCheckUrl ?? "https://www.gstatic.com/generate_204");
  }, [open, editingSub]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const data = await apiFetch<{
        ok?: boolean;
        state?: TransparentProxyWorkspaceState;
        configYaml?: string;
        error?: string;
      }>("/api/proxy/subscriptions", {
        method: "POST",
        fallbackError: "保存订阅源失败。",
        body: JSON.stringify({
          id: editingSub?.id,
          name,
          url,
          enabled: true,
          intervalSeconds: Number(interval) || 3600,
          healthCheckUrl: healthUrl,
        }),
      });
      onSaved(data, "订阅源已保存，点击「一键下发」同步到代理节点。");
      onOpenChange(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存订阅源失败。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editingSub ? "编辑订阅源" : "添加代理订阅源"}
      widthClassName="w-[min(92vw,38rem)]"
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
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">订阅名称 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={name}
            onValueChange={setName}
            placeholder="例如 主力机场"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">自动更新周期（秒）</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={interval}
            onValueChange={setInterval}
            placeholder="3600"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">订阅链接 (Clash/Mihomo YAML URL) *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={url}
            onValueChange={setUrl}
            placeholder="https://example.com/api/v1/client/subscribe?token=..."
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">延迟测速 URL</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={healthUrl}
            onValueChange={setHealthUrl}
            placeholder="https://www.gstatic.com/generate_204"
          />
        </div>
      </div>
    </DraggableGlassDialog>
  );
}
