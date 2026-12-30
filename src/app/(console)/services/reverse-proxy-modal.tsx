"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import type { DeployHistoryEntry } from "@/lib/deploy/history-types";
import type {
  DefaultSiteSettings,
  IpAccessControl,
  NginxHostCapability,
  ProxyServiceConfig,
  ServiceNodeDeployResult,
  SslCertificatePublic,
  StreamForwardConfig,
} from "@/lib/services/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { IpAccessControlFields } from "./ip-access-control-fields";

export type ServicesPublicState = {
  version: number;
  targetHostIds: string[];
  capabilities: Record<string, NginxHostCapability>;
  proxies: ProxyServiceConfig[];
  streams: StreamForwardConfig[];
  certificates: SslCertificatePublic[];
  defaultSite: DefaultSiteSettings;
  lastDeploy?: {
    deployedAt: string;
    overallOk: boolean;
    results: ServiceNodeDeployResult[];
  };
  deployHistory?: DeployHistoryEntry[];
  updatedAt: string;
};

export interface ServicesPayloadUpdate {
  state?: ServicesPublicState;
  httpConfig?: string;
  streamConfig?: string;
}

interface ReverseProxyModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingProxy: ProxyServiceConfig | null;
  defaultCertId: string;
  certSelectOptions: Array<{ value: string; label: string }>;
  onSaved: (payload: ServicesPayloadUpdate, notice: string) => void;
  onError: (message: string) => void;
}

export function ReverseProxyModal({
  open,
  onOpenChange,
  editingProxy,
  defaultCertId,
  certSelectOptions,
  onSaved,
  onError,
}: ReverseProxyModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [domains, setDomains] = useState("");
  const [listenPort, setListenPort] = useState("80");
  const [scheme, setScheme] = useState<"http" | "https">("http");
  const [upstreamHost, setUpstreamHost] = useState("");
  const [upstreamPort, setUpstreamPort] = useState("8080");
  const [websocket, setWebsocket] = useState(true);
  const [sslEnabled, setSslEnabled] = useState(false);
  const [sslCertId, setSslCertId] = useState("");
  const [forceHttps, setForceHttps] = useState(true);
  const [http2, setHttp2] = useState(true);
  const [hsts, setHsts] = useState(false);
  const [maxBody, setMaxBody] = useState("100m");
  const [customNginx, setCustomNginx] = useState("");
  const [accessControl, setAccessControl] = useState<IpAccessControl>({ mode: "off", rules: [] });

  useEffect(() => {
    if (!open) return;
    setName(editingProxy?.name ?? "");
    setDomains(editingProxy?.domains.join(", ") ?? "");
    setListenPort(String(editingProxy?.listenPort ?? 80));
    setScheme(editingProxy?.upstreamScheme ?? "http");
    setUpstreamHost(editingProxy?.upstreamHost ?? "");
    setUpstreamPort(String(editingProxy?.upstreamPort ?? 8080));
    setWebsocket(editingProxy?.websocketSupport ?? true);
    setSslEnabled(editingProxy?.sslEnabled ?? false);
    setSslCertId(editingProxy?.sslCertId ?? defaultCertId);
    setForceHttps(editingProxy?.forceHttps ?? true);
    setHttp2(editingProxy?.http2 ?? true);
    setHsts(editingProxy?.hsts ?? false);
    setMaxBody(editingProxy?.clientMaxBodySize ?? "100m");
    setCustomNginx(editingProxy?.customNginxConfig ?? "");
    setAccessControl(editingProxy?.accessControl ?? { mode: "off", rules: [] });
  }, [open, editingProxy, defaultCertId]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const data = await apiFetch<ServicesPayloadUpdate & { ok?: boolean; error?: string }>(
        "/api/services/proxies",
        {
          method: "POST",
          fallbackError: "保存反向代理服务失败。",
          body: JSON.stringify({
            id: editingProxy?.id,
            name,
            domains,
            listenPort: Number(listenPort) || (sslEnabled ? 443 : 80),
            upstreamScheme: scheme,
            upstreamHost,
            upstreamPort: Number(upstreamPort),
            websocketSupport: websocket,
            sslEnabled,
            sslCertId: sslEnabled ? sslCertId : undefined,
            forceHttps,
            http2,
            hsts,
            clientMaxBodySize: maxBody,
            customNginxConfig: customNginx,
            accessControl,
          }),
        },
      );
      onSaved(data, "反向代理配置已保存，点击「一键下发」同步到各 Nginx 节点。");
      onOpenChange(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存反向代理服务失败。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editingProxy ? "编辑反向代理服务" : "添加反向代理服务"}
      widthClassName="w-[min(92vw,44rem)]"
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
          <span className="text-xs opacity-65">服务名称 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={name}
            onValueChange={setName}
            placeholder="例如 NAS 管理面板"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">网关监听端口</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={listenPort}
            onValueChange={setListenPort}
            placeholder="80 或 443"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">访问域名（多个用逗号分隔）*</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={domains}
            onValueChange={setDomains}
            placeholder="nas.example.com"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">内网目标地址 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={upstreamHost}
            onValueChange={setUpstreamHost}
            placeholder="192.168.10.20"
          />
        </div>
        <div className="grid min-w-0 grid-cols-2 gap-2.5">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">目标端口 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={upstreamPort}
              onValueChange={setUpstreamPort}
              placeholder="5000"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">最大请求体</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={maxBody}
              onValueChange={setMaxBody}
              placeholder="100m / 0"
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 pt-0.5">
        <div className="flex items-center gap-2">
          <span className="text-xs opacity-65">内网协议</span>
          <GlassTabs
            aria-label="内网协议"
            size="sm"
            value={scheme}
            onValueChange={(v) => setScheme(v as "http" | "https")}
            options={[
              { value: "http", label: "HTTP" },
              { value: "https", label: "HTTPS" },
            ]}
          />
        </div>
        <GlassCheckbox
          size="sm"
          checked={websocket}
          onChange={setWebsocket}
          label="支持 WebSocket"
        />
        <GlassCheckbox
          size="sm"
          checked={sslEnabled}
          onChange={(checked) => {
            setSslEnabled(checked);
            if (checked && listenPort === "80") setListenPort("443");
            if (!checked && listenPort === "443") setListenPort("80");
          }}
          label="启用 SSL / HTTPS"
        />
      </div>

      {sslEnabled ? (
        <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 dark:border-white/10 dark:bg-white/[0.04]">
          <GlassSelect
            label="绑定全局 SSL 证书"
            value={sslCertId || "__none__"}
            onValueChange={(v) => setSslCertId(!v || v === "__none__" ? "" : v)}
            options={certSelectOptions}
            className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:text-xs!"
          />
          <div className="flex flex-wrap items-center gap-4">
            <GlassCheckbox
              size="sm"
              checked={forceHttps}
              onChange={setForceHttps}
              label="强制 HTTP 跳转 HTTPS"
            />
            <GlassCheckbox size="sm" checked={http2} onChange={setHttp2} label="启用 HTTP/2" />
            <GlassCheckbox size="sm" checked={hsts} onChange={setHsts} label="启用 HSTS" />
          </div>
        </div>
      ) : null}

      <IpAccessControlFields value={accessControl} onChange={setAccessControl} />

      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs opacity-65">自定义 Nginx location 指令（可选）</span>
        <textarea
          rows={2}
          value={customNginx}
          onChange={(e) => setCustomNginx(e.target.value)}
          placeholder="例如 proxy_read_timeout 300s;"
          className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-2.5 font-mono text-xs outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
        />
        <span className="text-[11px] opacity-55">
          注意：在 location 内自定义 allow/deny 会覆盖上方访问控制。
        </span>
      </div>
    </DraggableGlassDialog>
  );
}
