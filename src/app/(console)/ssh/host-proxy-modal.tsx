"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { Checkbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useEffect, useState, type FormEvent } from "react";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

import type { SshHostPublic } from "@/lib/ssh/types";

const DEFAULT_NO_PROXY_PLACEHOLDER =
  "127.0.0.1,localhost,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10";

type HostProxyModalProps = {
  host: SshHostPublic | null;
  onClose: () => void;
  onSaved: (host: SshHostPublic) => void;
};

export function HostProxyModal({ host, onClose, onSaved }: HostProxyModalProps) {
  const [enabled, setEnabled] = useState(false);
  const [url, setUrl] = useState("");
  const [noProxy, setNoProxy] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!host) return;
    setEnabled(Boolean(host.proxy?.enabled));
    setUrl(host.proxy?.url ?? "");
    setNoProxy(host.proxy?.noProxy ?? "");
    setError(null);
  }, [host]);

  if (!host) return null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!host) return;
    setError(null);
    setSaving(true);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proxy: {
            enabled,
            url: url.trim(),
            noProxy: noProxy.trim() || undefined,
          },
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        host?: SshHostPublic;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.host) {
        setError(data?.error ?? "保存主机代理配置失败。");
        return;
      }
      onSaved(data.host);
      onClose();
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <DraggableGlassDialog
      open={Boolean(host)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={`主机代理设置 · ${host.name}`}
      subtitle={`${host.username}@${host.host}:${host.port}`}
      widthClassName="w-[min(92vw,34rem)]"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-slate-100/75 px-4 py-3 dark:bg-white/[0.05]">
          <Checkbox
            checked={enabled}
            onChange={(checked) => {
              setEnabled(checked);
              setError(null);
            }}
            label="为该主机的所有 SSH 会话启用代理前置 Hook"
          />
          <GlassBadge
            tint={0.78}
            className={enabled ? "bg-emerald-500 text-white" : "bg-slate-400 text-white"}
          >
            {enabled ? "已启用" : "未启用"}
          </GlassBadge>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">
            代理地址（支持 http / https / socks5 / socks5h）{enabled ? " *" : ""}
          </span>
          <GlassInput
            type="text"
            className="w-full! min-w-0 font-mono"
            placeholder="例如 http://192.168.10.10:7890 或 socks5://127.0.0.1:7890"
            value={url}
            onValueChange={(val) => {
              setUrl(val);
              setError(null);
            }}
            clearable={false}
            required={enabled}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">
            免代理地址（no_proxy，留空使用局域网默认白名单）
          </span>
          <GlassInput
            type="text"
            className="w-full! min-w-0 font-mono text-xs"
            placeholder={DEFAULT_NO_PROXY_PLACEHOLDER}
            value={noProxy}
            onValueChange={setNoProxy}
            clearable={false}
          />
        </label>

        <div className="rounded-2xl bg-slate-100/75 px-3.5 py-2.5 text-[11px] leading-relaxed opacity-75 dark:bg-white/[0.04]">
          启用后将通过统一 SSH 前置 Hook 自动注入{" "}
          <code className="font-mono">http_proxy / https_proxy / all_proxy / no_proxy</code>
          （并在 <code className="font-mono">sudo</code> 提权内部透传），覆盖手动终端、AI
          终端、软件下载安装、版本检测、配置下发与主机探活。保存后将自动重置该主机后台长连接使配置立即生效。
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
          >
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-1">
          <GlassButton type="button" size="sm" onClick={onClose} disabled={saving}>
            取消
          </GlassButton>
          <GlassButton
            type="submit"
            size="sm"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={saving}
          >
            {saving ? "保存中…" : "保存并生效"}
          </GlassButton>
        </div>
      </form>
    </DraggableGlassDialog>
  );
}
