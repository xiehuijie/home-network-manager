"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useEffect, useMemo, useState } from "react";

import { apiFetch } from "@/lib/client/api";
import {
  LAN_SERVICE_CATEGORY_LABELS,
  type LanProxyAccessContext,
  type LanServiceCategory,
  type LanServiceUpstreamHostPolicy,
  type LanServiceView,
} from "@/lib/lan-proxy/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

export type LanProxyPayload = {
  ok?: boolean;
  error?: string;
  services?: LanServiceView[];
  access?: LanProxyAccessContext;
};

const CATEGORY_OPTIONS = (Object.keys(LAN_SERVICE_CATEGORY_LABELS) as LanServiceCategory[]).map(
  (value) => ({ value, label: LAN_SERVICE_CATEGORY_LABELS[value] }),
);

const POLICY_OPTIONS: Array<{ value: LanServiceUpstreamHostPolicy; label: string }> = [
  { value: "endpoint", label: "首个有效连接端点" },
  { value: "loopback", label: "主机回环 127.0.0.1" },
  { value: "custom", label: "自定义内网地址" },
];

/** 直连模式下 127.0.0.1 指向跑控制台的本机而非目标主机，loopback 策略不可选 */
function policyOptionsFor(accessMode: "ssh" | "direct") {
  return accessMode === "direct"
    ? POLICY_OPTIONS.filter((option) => option.value !== "loopback")
    : POLICY_OPTIONS;
}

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
  const [category, setCategory] = useState<LanServiceCategory>("other");
  const [accessMode, setAccessMode] = useState<"ssh" | "direct">("ssh");
  const [hostId, setHostId] = useState("");
  const [policy, setPolicy] = useState<LanServiceUpstreamHostPolicy>("endpoint");
  const [customHost, setCustomHost] = useState("");
  const [port, setPort] = useState("80");
  const [scheme, setScheme] = useState<"http" | "https">("http");
  const [initialPath, setInitialPath] = useState("/");
  const [query, setQuery] = useState("");
  const [proxyEnabled, setProxyEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setDescription(editing?.description ?? "");
    setCategory(editing?.category ?? "other");
    setAccessMode(editing?.accessMode ?? "ssh");
    setHostId(editing?.hostId ?? hosts[0]?.id ?? "");
    setPolicy(editing?.upstreamHostPolicy ?? "endpoint");
    setCustomHost(editing?.customHost ?? "");
    setPort(String(editing?.port ?? 80));
    setScheme(editing?.scheme ?? "http");
    setInitialPath(editing?.initialPath ?? "/");
    setQuery(editing?.query ?? "");
    setProxyEnabled(editing?.proxyEnabled ?? true);
  }, [open, editing, hosts]);

  const hostSelectOptions = useMemo(
    () => [
      { value: "", label: hosts.length > 0 ? "请选择主机" : "暂无 SSH 主机" },
      ...hosts.map((host) => ({ value: host.id, label: host.name })),
    ],
    [hosts],
  );

  const previewHost =
    policy === "custom"
      ? customHost.trim() || "（待填写内网地址）"
      : policy === "loopback"
        ? "127.0.0.1"
        : (hosts.find((host) => host.id === hostId)?.host ?? "（首个有效连接端点）");
  const previewUrl = `${scheme}://${previewHost}:${port}${initialPath.startsWith("/") ? initialPath : `/${initialPath}`}${
    query.trim() ? `?${query.trim().replace(/^\?+/, "")}` : ""
  }`;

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
          category,
          accessMode,
          hostId: accessMode === "ssh" ? hostId : undefined,
          upstreamHostPolicy: policy,
          customHost: policy === "custom" ? customHost : undefined,
          port: Number(port),
          scheme,
          initialPath,
          query,
          proxyEnabled,
        }),
      });
      onSaved(data, editing ? "内网服务已更新。" : "内网服务已添加并登记到反向代理注册表。");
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
      widthClassName="w-[min(92vw,46rem)]"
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
          label="服务类别"
          value={category}
          onValueChange={(v) => setCategory((v as LanServiceCategory) ?? "other")}
          options={CATEGORY_OPTIONS}
          className={selectClass}
        />
        <GlassSelect
          label={policy === "endpoint" ? "目标主机 *" : "关联 SSH 主机（可选）"}
          value={hostId}
          onValueChange={(v) => setHostId(v ?? "")}
          options={hostSelectOptions}
          disabled={accessMode === "direct" && policy !== "endpoint"}
          className={selectClass}
        />
        <GlassSelect
          label="上游地址策略 *"
          value={policy}
          onValueChange={(v) => setPolicy((v as LanServiceUpstreamHostPolicy) ?? "custom")}
          options={policyOptionsFor(accessMode)}
          className={selectClass}
        />
        {policy === "custom" ? (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs opacity-65">内网地址 *</span>
            <GlassInput
              size="sm"
              clearable={false}
              className="w-full!"
              value={customHost}
              onValueChange={setCustomHost}
              placeholder="192.168.1.1"
            />
          </div>
        ) : null}
        <div className="grid min-w-0 grid-cols-2 gap-2.5">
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
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
          <span className="text-xs opacity-65">查询参数（免登录预填，可选）</span>
          <GlassInput
            size="sm"
            clearable={false}
            className="w-full!"
            value={query}
            onValueChange={setQuery}
            placeholder="pwd=abc123&lang=zh"
          />
          <span className="text-[11px] opacity-60">
            无需前导 ?；不能包含 #、空格与换行。敏感参数将以明文保存在 data/lan-proxy.json
            并出现在浏览器地址栏。
          </span>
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
          <span className="text-xs opacity-65">访问方式</span>
          <GlassTabs
            aria-label="访问方式"
            size="sm"
            value={accessMode}
            onValueChange={(v) => {
              const next = (v as "ssh" | "direct") ?? "ssh";
              setAccessMode(next);
              if (next === "direct" && policy === "loopback") setPolicy("custom");
              if (next === "ssh" && policy === "custom" && !customHost.trim())
                setPolicy("endpoint");
            }}
            options={[
              { value: "ssh", label: "经主机 SSH 隧道" },
              { value: "direct", label: "直连内网地址" },
            ]}
          />
        </div>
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
    </DraggableGlassDialog>
  );
}
