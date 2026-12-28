"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import { Switch as GlassSwitch } from "@home-network/liquid-glass/controls/Switch";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useEffect, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import { DNS_PROVIDERS, getDnsProviderMeta } from "@/lib/services/dns-provider-meta";
import type {
  DnsProviderId,
  ImportedDdnsGoProfile,
  SslCertificatePublic,
} from "@/lib/services/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import type { ServicesPayloadUpdate } from "./reverse-proxy-modal";

interface SslCertModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingCert: SslCertificatePublic | null;
  hosts: SshHostPublic[];
  hostSelectOptions: Array<{ value: string; label: string }>;
  onSaved: (payload: ServicesPayloadUpdate, notice: string) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

export function SslCertModal({
  open,
  onOpenChange,
  editingCert,
  hosts,
  hostSelectOptions,
  onSaved,
  onNotice,
  onError,
}: SslCertModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [domains, setDomains] = useState("");
  const [source, setSource] = useState<"acme" | "manual">("acme");
  const [email, setEmail] = useState("");
  const [provider, setProvider] = useState<DnsProviderId>("alidns");
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [certPem, setCertPem] = useState("");
  const [keyPem, setKeyPem] = useState("");
  const [autoRenew, setAutoRenew] = useState(true);
  const [ddnsHostId, setDdnsHostId] = useState("");
  const [importingDdns, setImportingDdns] = useState(false);

  useEffect(() => {
    if (!ddnsHostId && hosts[0]?.id) {
      setDdnsHostId(hosts[0].id);
    }
  }, [ddnsHostId, hosts]);

  useEffect(() => {
    if (!open) return;
    setName(editingCert?.name ?? "");
    setDomains(editingCert?.domains.join(", ") ?? "");
    setSource(editingCert?.source ?? "acme");
    setEmail(editingCert?.email ?? "");
    setProvider(editingCert?.dnsProvider ?? "alidns");
    setKeyId(editingCert?.dnsCredentials?.accessKeyId ?? "");
    setKeySecret(editingCert?.dnsCredentials?.accessKeySecret ?? "");
    setApiToken(editingCert?.dnsCredentials?.apiToken ?? "");
    setCertPem("");
    setKeyPem("");
    setAutoRenew(editingCert?.autoRenew !== false);
  }, [open, editingCert]);

  const handleImportDdnsGo = async () => {
    if (!ddnsHostId) return;
    setImportingDdns(true);
    try {
      const data = await apiFetch<{
        ok?: boolean;
        profiles?: ImportedDdnsGoProfile[];
        error?: string;
      }>("/api/services/certificates", {
        method: "POST",
        fallbackError: "未从该主机的 ddns-go 配置中找到可用的 DNS 凭证。",
        body: JSON.stringify({ action: "import-ddns-go", hostId: ddnsHostId }),
      });
      if (!data.profiles?.length) {
        onError("未从该主机的 ddns-go 配置中找到可用的 DNS 凭证。");
        return;
      }
      const first = data.profiles[0];
      setProvider(first.provider);
      setKeyId(first.accessKeyId ?? "");
      setKeySecret(first.accessKeySecret ?? "");
      setApiToken(first.apiToken ?? "");
      if (!domains.trim() && first.domains.length > 0) {
        const root = first.domains[0].split(".").slice(-2).join(".");
        setDomains(`*.${root}, ${root}`);
      }
      if (!name.trim()) {
        setName(`${first.providerLabel} 泛域名证书`);
      }
      onNotice(`已从 ${first.sourcePath} 导入 ${first.providerLabel} DNS 凭证。`);
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "未从该主机的 ddns-go 配置中找到可用的 DNS 凭证。",
      );
    } finally {
      setImportingDdns(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const data = await apiFetch<ServicesPayloadUpdate & { ok?: boolean; error?: string }>(
        "/api/services/certificates",
        {
          method: "POST",
          fallbackError: "保存 SSL 证书失败。",
          body: JSON.stringify({
            id: editingCert?.id,
            name,
            domains,
            source,
            email,
            dnsProvider: source === "acme" ? provider : undefined,
            accessKeyId: source === "acme" ? keyId : undefined,
            accessKeySecret: source === "acme" ? keySecret : undefined,
            apiToken: source === "acme" ? apiToken : undefined,
            autoRenew: source === "acme" ? autoRenew : undefined,
            certPem: source === "manual" ? certPem : undefined,
            keyPem: source === "manual" ? keyPem : undefined,
          }),
        },
      );
      onSaved(data, "证书配置已保存；如为 ACME 证书，请点击列表中的「立即签发」。");
      onOpenChange(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存 SSL 证书失败。");
    } finally {
      setSaving(false);
    }
  };

  const providerMeta = getDnsProviderMeta(provider);

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editingCert ? "编辑 SSL 证书" : "添加 / 签发全局 SSL 证书"}
      subtitle="由当前 Node 后端统一签发与保管，下发时自动推送到所有勾选的 Nginx 节点"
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
            {saving ? "保存中…" : "保存证书"}
          </GlassButton>
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs opacity-65">证书来源</span>
        <GlassTabs
          aria-label="证书来源"
          size="sm"
          value={source}
          onValueChange={(v) => setSource(v as "acme" | "manual")}
          options={[
            { value: "acme", label: "ACME DNS-01 自动签发" },
            { value: "manual", label: "手动上传 PEM" },
          ]}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">证书名称 *</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={name}
            onValueChange={setName}
            placeholder="例如 家庭泛域名证书"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs opacity-65">联系邮箱（可选）</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={email}
            onValueChange={setEmail}
            placeholder="admin@example.com"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">证书域名（支持泛域名，逗号分隔）*</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={domains}
            onValueChange={setDomains}
            placeholder="*.example.com, example.com"
          />
        </div>
      </div>

      {source === "acme" ? (
        <div className="space-y-3 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 dark:border-white/10 dark:bg-white/[0.04]">
          {hosts.length > 0 ? (
            <div className="flex flex-wrap items-end justify-between gap-2.5 border-b border-slate-900/8 pb-3 dark:border-white/10">
              <div className="min-w-0 flex-1">
                <GlassSelect
                  label="复用节点 DDNS-Go 配置"
                  value={ddnsHostId}
                  onValueChange={(v) => {
                    if (v) setDdnsHostId(v);
                  }}
                  options={hostSelectOptions}
                  className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:text-xs!"
                />
              </div>
              <GlassButton
                size="sm"
                className="h-9! shrink-0 px-3.5!"
                disabled={importingDdns || !ddnsHostId}
                onClick={() => void handleImportDdnsGo()}
              >
                {importingDdns ? "读取中…" : "从 DDNS-Go 导入凭证"}
              </GlassButton>
            </div>
          ) : null}

          <div className="min-w-0">
            <GlassSelect
              label="DNS 服务商"
              className="w-full!"
              value={provider}
              onValueChange={(v) => {
                if (v) setProvider(v as DnsProviderId);
              }}
              options={DNS_PROVIDERS.map((p) => ({
                value: p.id,
                label: p.label,
              }))}
            />
          </div>

          {providerMeta?.authMode === "token" ? (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs opacity-65">{providerMeta.tokenLabel ?? "API Token"}</span>
              <GlassInput
                size="sm"
                clearable={false}
                className="w-full! font-mono"
                value={apiToken}
                onValueChange={setApiToken}
                placeholder={providerMeta.tokenPlaceholder ?? "输入 API Token"}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs opacity-65">
                  {providerMeta?.idLabel ?? "AccessKey ID"}
                </span>
                <GlassInput
                  size="sm"
                  clearable={false}
                  className="w-full! font-mono"
                  value={keyId}
                  onValueChange={setKeyId}
                  placeholder={providerMeta?.idPlaceholder ?? "输入 ID / Key"}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs opacity-65">
                  {providerMeta?.secretLabel ?? "AccessKey Secret"}
                </span>
                <GlassInput
                  size="sm"
                  clearable={false}
                  className="w-full! font-mono"
                  value={keySecret}
                  onValueChange={setKeySecret}
                  placeholder={providerMeta?.secretPlaceholder ?? "输入 Secret / Token"}
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-slate-900/8 pt-3 dark:border-white/10">
            <div>
              <div className="text-xs font-medium">过期前 7 日自动续签</div>
              <div className="text-[11px] opacity-60">
                后台每 6 小时自动检测证书到期时间，不足 7 天时触发 ACME DNS-01 续签
              </div>
            </div>
            <GlassSwitch size="sm" label="" checked={autoRenew} onChange={setAutoRenew} />
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">证书链 Fullchain PEM *</span>
            <textarea
              rows={3}
              value={certPem}
              onChange={(e) => setCertPem(e.target.value)}
              placeholder="-----BEGIN CERTIFICATE-----"
              className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-2.5 font-mono text-[11px] outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">私钥 Private Key PEM *</span>
            <textarea
              rows={3}
              value={keyPem}
              onChange={(e) => setKeyPem(e.target.value)}
              placeholder="-----BEGIN PRIVATE KEY-----"
              className="w-full rounded-2xl border border-slate-900/12 bg-white/60 p-2.5 font-mono text-[11px] outline-none focus:border-sky-500 dark:border-white/15 dark:bg-white/8"
            />
          </div>
        </div>
      )}
    </DraggableGlassDialog>
  );
}
