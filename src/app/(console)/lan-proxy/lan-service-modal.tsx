"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useEffect, useMemo, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { LanProxyAccessContext, LanServiceView } from "@/lib/lan-proxy/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

export type LanProxyPayload = {
  ok?: boolean;
  error?: string;
  services?: LanServiceView[];
  access?: LanProxyAccessContext;
};

interface LanServiceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: LanServiceView | null;
  hosts: SshHostPublic[];
  onSaved: (payload: LanProxyPayload, notice: string) => void;
  onError: (message: string) => void;
}

export function LanServiceModal({
  open,
  onOpenChange,
  editing,
  hosts,
  onSaved,
  onError,
}: LanServiceModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [host, setHost] = useState("");
  const [hostId, setHostId] = useState("");
  const [port, setPort] = useState("80");
  const [scheme, setScheme] = useState<"http" | "https">("http");
  const [initialPath, setInitialPath] = useState("/");
  const [proxyEnabled, setProxyEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setDescription(editing?.description ?? "");
    setHost(editing?.host ?? "");
    setHostId(editing?.hostId ?? "");
    setPort(String(editing?.port ?? 80));
    setScheme(editing?.scheme ?? "http");
    setInitialPath(editing?.initialPath ?? "/");
    setProxyEnabled(editing?.proxyEnabled ?? true);
  }, [open, editing]);

  const hostSelectOptions = useMemo(
    () => [
      { value: "", label: hosts.length > 0 ? "不关联" : "暂无 SSH 主机" },
      ...hosts.map((host) => ({ value: host.id, label: host.name })),
    ],
    [hosts],
  );

  const normalizedPath = initialPath.startsWith("/") ? initialPath : `/${initialPath}`;
  const previewHost = host.trim() || "（留空则取关联主机的首个有效端点）";
  const previewUrl = `${scheme}://${previewHost}:${port}${normalizedPath}`;

  const handleSave = async () => {
    setSaving(true);
    try {
      const data = await apiFetch<LanProxyPayload>("/api/lan-proxy/services", {
        method: "POST",
        fallbackError: "保存内网服务失败。",
        body: JSON.stringify({
          id: editing?.id,
          name,
          description,
          host,
          hostId: hostId || undefined,
          port: Number(port),
          scheme,
          initialPath: normalizedPath,
          proxyEnabled,
        }),
      });
      onSaved(data, editing ? "内网服务已更新。" : "内网服务已登记到反向代理注册表。");
      onOpenChange(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存内网服务失败。");
    } finally {
      setSaving(false);
    }
  };

  const selectClass =
    "w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:text-xs!";

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? "编辑内网服务" : "添加内网服务"}
      subtitle={editing?.source === "auto" ? "保存后将标记为已定制，不再被自动同步覆盖" : undefined}
      widthClassName="w-[min(92vw,44rem)]"
      bodyClassName="space-y-3.5 px-5 py-4"
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate font-mono text-[11px] opacity-60" title={previewUrl}>
            {previewUrl}
          </span>
          <div className="flex shrink-0 gap-2">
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
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">服务名称 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={name}
            onValueChange={setName}
            placeholder="例如 路由器管理后台"
          />
        </div>
        <GlassSelect
          label="关联主机（可选）"
          value={hostId}
          onValueChange={(v) => setHostId(v ?? "")}
          options={hostSelectOptions}
          className={selectClass}
        />
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">内网地址</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={host}
            onValueChange={setHost}
            placeholder="192.168.1.1"
          />
          <span className="text-[11px] opacity-60">
            任意内网 IP 或域名，不必是已纳管的主机。留空则取关联主机的首个有效连接端点。
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">端口 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={port}
            onValueChange={setPort}
            placeholder="80"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">初始路径</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={initialPath}
            onValueChange={setInitialPath}
            placeholder="/"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">备注</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={description}
            onValueChange={setDescription}
            placeholder="用于区分同名服务，可留空"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 pt-0.5">
        <div className="flex items-center gap-2">
          <span className="text-xs opacity-65">协议</span>
          <GlassTabs
            aria-label="协议"
            size="sm"
            value={scheme}
            onValueChange={(v) => setScheme((v as "http" | "https") ?? "http")}
            options={[
              { value: "http", label: "HTTP" },
              { value: "https", label: "HTTPS" },
            ]}
          />
        </div>
        <GlassCheckbox
          size="sm"
          checked={proxyEnabled}
          onChange={setProxyEnabled}
          label="启用内网反向代理"
        />
      </div>

      <p className="text-[11px] opacity-60">
        初始路径可以直接带上面板需要的参数（如 <code>/ui/?token=abc</code>），
        打开时会被原样带到目标服务。
      </p>
    </DraggableGlassDialog>
  );
}
