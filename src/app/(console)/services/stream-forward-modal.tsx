"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { IpAccessControl, StreamForwardConfig, StreamProtocol } from "@/lib/services/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { IpAccessControlFields } from "./ip-access-control-fields";
import type { ServicesPayloadUpdate } from "./reverse-proxy-modal";

interface StreamForwardModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingStream: StreamForwardConfig | null;
  onSaved: (payload: ServicesPayloadUpdate, notice: string) => void;
  onError: (message: string) => void;
}

export function StreamForwardModal({
  open,
  onOpenChange,
  editingStream,
  onSaved,
  onError,
}: StreamForwardModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [listenPort, setListenPort] = useState("");
  const [protocol, setProtocol] = useState<StreamProtocol>("tcp");
  const [upstreamHost, setUpstreamHost] = useState("");
  const [upstreamPort, setUpstreamPort] = useState("");
  const [timeout, setTimeout] = useState("300s");
  const [accessControl, setAccessControl] = useState<IpAccessControl>({ mode: "off", rules: [] });

  useEffect(() => {
    if (!open) return;
    setName(editingStream?.name ?? "");
    setListenPort(editingStream ? String(editingStream.listenPort) : "");
    setProtocol(editingStream?.protocol ?? "tcp");
    setUpstreamHost(editingStream?.upstreamHost ?? "");
    setUpstreamPort(editingStream ? String(editingStream.upstreamPort) : "");
    setTimeout(editingStream?.proxyTimeout ?? "300s");
    setAccessControl(editingStream?.accessControl ?? { mode: "off", rules: [] });
  }, [open, editingStream]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const data = await apiFetch<ServicesPayloadUpdate & { ok?: boolean; error?: string }>(
        "/api/services/streams",
        {
          method: "POST",
          fallbackError: "保存端口转发规则失败。",
          body: JSON.stringify({
            id: editingStream?.id,
            name,
            listenPort: Number(listenPort),
            protocol,
            upstreamHost,
            upstreamPort: Number(upstreamPort),
            proxyTimeout: timeout,
            accessControl,
          }),
        },
      );
      onSaved(data, "端口转发规则已保存，点击「一键下发」同步到各 Nginx 节点。");
      onOpenChange(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存端口转发规则失败。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editingStream ? "编辑端口转发" : "添加 TCP/UDP 端口转发"}
      widthClassName="w-[min(92vw,36rem)]"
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
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">规则名称 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={name}
            onValueChange={setName}
            placeholder="例如 远程桌面 / Minecraft"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">网关监听端口 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={listenPort}
            onValueChange={setListenPort}
            placeholder="13389"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">超时时间</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={timeout}
            onValueChange={setTimeout}
            placeholder="300s"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">目标内网 IP *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={upstreamHost}
            onValueChange={setUpstreamHost}
            placeholder="192.168.10.50"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">目标内网端口 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={upstreamPort}
            onValueChange={setUpstreamPort}
            placeholder="3389"
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs opacity-65">转发协议</span>
        <GlassTabs
          aria-label="转发协议"
          size="sm"
          value={protocol}
          onValueChange={(v) => setProtocol(v as StreamProtocol)}
          options={[
            { value: "tcp", label: "TCP" },
            { value: "udp", label: "UDP" },
            { value: "both", label: "TCP + UDP" },
          ]}
        />
      </div>
      <IpAccessControlFields
        value={accessControl}
        onChange={setAccessControl}
        extraHint="四层转发命中拒绝时直接断开连接（无 403 页面）。"
      />
    </DraggableGlassDialog>
  );
}
