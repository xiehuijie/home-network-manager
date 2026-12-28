"use client";

import { GlassBadge, GlassButton, GlassCard } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useState } from "react";

import type {
  HostNetworkSnapshot,
  NetworkInterfaceInfo,
  NetworkSafeApplyResult,
} from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../../components/console-feedback";

type NetworkConfigPanelProps = {
  host: SshHostPublic;
  onHostUpdated?: (host: SshHostPublic) => void;
};

export function NetworkConfigPanel({ host, onHostUpdated }: NetworkConfigPanelProps) {
  const [snapshot, setSnapshot] = useState<HostNetworkSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyResult, setApplyResult] = useState<NetworkSafeApplyResult | null>(null);

  // 编辑选中的网卡
  const [selectedIface, setSelectedIface] = useState<string>("");
  const [method, setMethod] = useState<"dhcp" | "static">("static");
  const [ipv4Cidr, setIpv4Cidr] = useState("");
  const [ipv4Gateway, setIpv4Gateway] = useState("");
  const [globalDnsText, setGlobalDnsText] = useState("");
  const [onlyDns, setOnlyDns] = useState(false);

  // 安全回退探测配置
  const [probeHost, setProbeHost] = useState(host.host);
  const [probePort, setProbePort] = useState(String(host.port));
  const [rollbackTimeoutSec, setRollbackTimeoutSec] = useState("60");
  const [syncHostAddress, setSyncHostAddress] = useState(true);

  const selectInterfaceForEdit = useCallback(
    (iface: NetworkInterfaceInfo, defaultGw?: string) => {
      setSelectedIface(iface.name);
      const firstV4 = iface.addresses.find((a) => a.family === "ipv4");
      setMethod(iface.ipv4Method === "dhcp" ? "dhcp" : "static");
      setIpv4Cidr(firstV4 ? `${firstV4.address}/${firstV4.prefixLen}` : "");
      setIpv4Gateway(iface.ipv4Gateway ?? defaultGw ?? "");
      if (firstV4?.address && host.host === firstV4.address) {
        setProbeHost(firstV4.address);
      }
    },
    [host.host],
  );

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/network`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostNetworkSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "读取网络配置失败。");
        return;
      }
      setSnapshot(data.snapshot);
      setGlobalDnsText(data.snapshot.globalDns.join(", "));
      const primary =
        data.snapshot.interfaces.find((i) => i.name === data.snapshot!.defaultInterface) ??
        data.snapshot.interfaces.find((i) => !i.isVirtual) ??
        data.snapshot.interfaces[0];
      if (primary) {
        selectInterfaceForEdit(primary, data.snapshot.defaultGateway);
      }
    } catch {
      setError("网络请求失败，无法读取主机网络配置。");
    } finally {
      setLoading(false);
    }
  }, [host.id, selectInterfaceForEdit]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  // 当静态 IP 变更时，如果用户原先是通过 IPv4 连接该主机，自动给出新的探测地址建议
  function handleIpv4CidrChange(nextCidr: string) {
    setIpv4Cidr(nextCidr);
    const bareIp = nextCidr.split("/")[0]?.trim();
    if (bareIp && /^\d+\.\d+\.\d+\.\d+$/.test(bareIp) && /^\d+\.\d+\.\d+\.\d+$/.test(host.host)) {
      setProbeHost(bareIp);
    }
  }

  async function handleSafeApply() {
    if (applying) return;
    if (!probeHost.trim()) {
      setError("请填写变更后的连通性探测地址（用于在切换网络后验证主机是否仍在线）。");
      return;
    }
    if (!onlyDns && !selectedIface) {
      setError("请选择要修改的网络接口，或勾选「仅更新 DNS」。");
      return;
    }
    const timeoutSec = Math.min(180, Math.max(30, Number.parseInt(rollbackTimeoutSec, 10) || 60));
    if (
      !(await confirmAction(
        `即将以「安全回退模式」下发网络配置：\n- 探测目标：${probeHost.trim()}:${probePort || host.port}\n- 自动回退倒计时：${timeoutSec} 秒\n\n若在倒计时内无法通过探测地址建立 SSH 连接，目标主机将自动恢复原网络配置。确定继续？`,
        { title: "下发网络配置（安全回退）", confirmLabel: "确认下发", destructive: false },
      ))
    ) {
      return;
    }

    setApplying(true);
    setError(null);
    setApplyResult(null);
    try {
      const dnsList = globalDnsText
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch(`/api/ssh/hosts/${host.id}/config/network`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          interfaceChange: onlyDns
            ? undefined
            : {
                interfaceName: selectedIface,
                method,
                ipv4Cidr: method === "static" ? ipv4Cidr.trim() : undefined,
                ipv4Gateway: method === "static" ? ipv4Gateway.trim() || undefined : undefined,
                dnsServers: dnsList,
              },
          globalDns: dnsList,
          probeHost: probeHost.trim(),
          probePort: Number.parseInt(probePort, 10) || host.port,
          rollbackTimeoutSec: timeoutSec,
          syncHostAddressOnSuccess: syncHostAddress,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: NetworkSafeApplyResult;
        host?: SshHostPublic;
        error?: string;
      } | null;

      if (data?.result) {
        setApplyResult(data.result);
        if (data.host && onHostUpdated) {
          onHostUpdated(data.host);
        }
        if (data.result.ok) {
          await loadSnapshot();
        }
      } else {
        setError(data?.error ?? "下发网络配置失败。");
      }
    } catch {
      setError("请求超时或网络异常，请等待自动回退后刷新主机状态。");
    } finally {
      setApplying(false);
    }
  }

  const physicalInterfaces = (snapshot?.interfaces ?? []).filter((i) => !i.isLoopback);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">网络接口与 DNS 配置</h3>
          <p className="text-xs opacity-65">
            后端管理栈：
            <span className="font-mono font-medium">{snapshot?.backendDetail ?? "检测中…"}</span>
            {snapshot?.defaultGateway
              ? ` · 默认网关 ${snapshot.defaultGateway} (${snapshot.defaultInterface ?? ""})`
              : ""}
          </p>
        </div>
        <GlassButton size="sm" disabled={loading || applying} onClick={() => void loadSnapshot()}>
          {loading ? "读取中…" : "刷新网卡"}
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

      {applyResult ? (
        <div
          className={`rounded-2xl border px-4 py-3 text-xs ${
            applyResult.status === "committed"
              ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200"
              : "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-200"
          }`}
        >
          <div className="font-semibold">
            {applyResult.status === "committed"
              ? "✅ 配置已探测通过并正式生效"
              : applyResult.status === "rolled_back"
                ? "↩️ 探测未通过，已触发自动回退"
                : "❌ 下发失败"}
          </div>
          <p className="mt-1">{applyResult.message}</p>
          <ul className="mt-2 list-inside list-disc space-y-0.5 font-mono text-[11px] opacity-85">
            {applyResult.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 网卡列表 */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {physicalInterfaces.map((iface) => {
          const isSelected = iface.name === selectedIface && !onlyDns;
          return (
            <button
              key={iface.name}
              type="button"
              onClick={() => {
                setOnlyDns(false);
                selectInterfaceForEdit(iface, snapshot?.defaultGateway);
              }}
              className={`flex flex-col gap-1.5 rounded-2xl border p-3.5 text-left text-xs transition ${
                isSelected
                  ? "border-sky-500/60 bg-sky-500/10"
                  : "border-black/10 bg-white/45 hover:border-sky-500/35 dark:border-white/10 dark:bg-white/[0.03]"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold">{iface.name}</span>
                  {iface.isVirtual ? (
                    <span className="rounded bg-black/8 px-1.5 py-0.5 text-[10px] opacity-65 dark:bg-white/10">
                      虚拟
                    </span>
                  ) : null}
                  {iface.name === snapshot?.defaultInterface ? (
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                      默认出口
                    </span>
                  ) : null}
                </div>
                <GlassBadge
                  className={
                    iface.operstate === "UP"
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                  }
                >
                  {iface.operstate}
                </GlassBadge>
              </div>
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px] opacity-80">
                {iface.addresses.length > 0 ? (
                  iface.addresses.map((a) => (
                    <span
                      key={`${a.family}-${a.address}`}
                      className="rounded-md bg-black/[0.04] px-1.5 py-0.5 dark:bg-white/[0.06]"
                    >
                      {a.address}/{a.prefixLen}
                    </span>
                  ))
                ) : (
                  <span className="opacity-50">无 IP 地址</span>
                )}
              </div>
              <div className="text-[10px] opacity-55">
                MAC: {iface.mac ?? "—"} · 模式: {iface.ipv4Method.toUpperCase()}
              </div>
            </button>
          );
        })}
      </div>

      {/* 编辑表单 + 安全回退保护区 */}
      <GlassCard className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold">
            {onlyDns ? "仅修改全局 DNS 配置" : `配置网卡：${selectedIface || "未选择"}`}
          </h4>
          <label className="flex cursor-pointer items-center gap-2 text-xs opacity-80">
            <input
              type="checkbox"
              checked={onlyDns}
              onChange={(e) => setOnlyDns(e.target.checked)}
              className="size-3.5 rounded accent-sky-600"
            />
            <span>仅修改全局 DNS（不改动网卡 IP）</span>
          </label>
        </div>

        {!onlyDns ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <GlassSelect
              label="IPv4 获取方式"
              className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-10! [&>button]:text-sm!"
              value={method}
              options={[
                { value: "static", label: "静态 IP (Static)" },
                { value: "dhcp", label: "动态获取 (DHCP)" },
              ]}
              onValueChange={(v) => {
                if (v === "dhcp" || v === "static") setMethod(v);
              }}
            />

            {method === "static" ? (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium opacity-70">静态 IPv4 地址 (CIDR)</span>
                  <GlassInput
                    placeholder="例如 192.168.10.10/24"
                    value={ipv4Cidr}
                    onValueChange={handleIpv4CidrChange}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium opacity-70">默认网关 (Gateway)</span>
                  <GlassInput
                    placeholder="例如 192.168.10.1"
                    value={ipv4Gateway}
                    onValueChange={setIpv4Gateway}
                  />
                </label>
              </>
            ) : null}
          </div>
        ) : null}

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium opacity-70">DNS 服务器（逗号或空格分隔）</span>
          <GlassInput
            placeholder="例如 223.5.5.5, 114.114.114.114"
            value={globalDnsText}
            onValueChange={setGlobalDnsText}
          />
        </label>

        {/* 防断网安全确认区 */}
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/[0.07] p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <span>🛡️ 断网保护与自动回退验证（Commit-Confirm）</span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed opacity-80">
            修改网络前会在目标主机启动独立看门狗备份原配置。应用后，控制台会立即通过下方「探测地址」尝试建立
            SSH 连接：<strong>连上则确认生效，超时连不上则自动恢复原网络配置</strong>。
          </p>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-75">
                变更后连通性探测地址（IP 或域名）
              </span>
              <GlassInput
                placeholder="例如新静态 IP 或不变的 IPv6/域名"
                value={probeHost}
                onValueChange={setProbeHost}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-75">探测 SSH 端口</span>
              <GlassInput placeholder="22" value={probePort} onValueChange={setProbePort} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium opacity-75">
                自动回退倒计时（秒，30~180）
              </span>
              <GlassInput
                placeholder="60"
                value={rollbackTimeoutSec}
                onValueChange={setRollbackTimeoutSec}
              />
            </label>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs opacity-85">
              <input
                type="checkbox"
                checked={syncHostAddress}
                onChange={(e) => setSyncHostAddress(e.target.checked)}
                className="size-3.5 rounded accent-sky-600"
              />
              <span>探测成功后同步更新控制台保存的主机连接地址</span>
            </label>

            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={applying || loading}
              onClick={() => void handleSafeApply()}
            >
              {applying ? "正在应用并探测连通性…" : "安全应用并探测生效"}
            </GlassButton>
          </div>
        </div>
      </GlassCard>
    </div>
  );
}
