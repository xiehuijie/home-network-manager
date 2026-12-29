"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { useEffect, useState } from "react";

import type { MeshClientConfig, MeshClientLinkMode } from "@/lib/mesh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

type ClientQrDialogProps = {
  client: MeshClientConfig | null;
  onClose: () => void;
};

export function ClientQrDialog({ client, onClose }: ClientQrDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [configText, setConfigText] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [hubNodeName, setHubNodeName] = useState("");
  const [linkMode, setLinkMode] = useState<MeshClientLinkMode>("relay");
  const [peerNodeNames, setPeerNodeNames] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCopied(false);

    void (async () => {
      try {
        const res = await fetch(`/api/mesh/clients/${client.id}`);
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          config?: string;
          qrDataUrl?: string;
          hubNodeName?: string;
          linkMode?: MeshClientLinkMode;
          peerNodeNames?: string[];
          error?: string;
        } | null;

        if (cancelled) return;
        if (!res.ok || !data?.ok || !data.config) {
          setError(data?.error ?? "生成客户端配置失败。");
          return;
        }
        setConfigText(data.config);
        setQrDataUrl(data.qrDataUrl ?? "");
        setHubNodeName(data.hubNodeName ?? "");
        setLinkMode(data.linkMode === "direct" ? "direct" : "relay");
        setPeerNodeNames(Array.isArray(data.peerNodeNames) ? data.peerNodeNames : []);
      } catch {
        if (!cancelled) setError("获取客户端配置时发生网络错误。");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [client]);

  const handleCopy = async () => {
    if (!configText) return;
    try {
      await navigator.clipboard.writeText(configText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleDownload = () => {
    if (!configText || !client) return;
    const blob = new Blob([configText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = client.name.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase() || "client";
    a.href = url;
    a.download = `wg-${safeName}.conf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <DraggableGlassDialog
      open={Boolean(client)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={client ? `${client.name} · WireGuard 漫游配置` : "WireGuard 漫游配置"}
      subtitle={
        client ? (
          <>
            隧道 IP: <span className="font-mono">{client.wgAddress}/32</span>
            {linkMode === "direct"
              ? ` · 直连 ${peerNodeNames.length} 个节点${
                  peerNodeNames.length > 0 ? `：${peerNodeNames.join("、")}` : ""
                }`
              : hubNodeName
                ? ` · 经 Hub 转发: ${hubNodeName}`
                : ""}
          </>
        ) : undefined
      }
      widthClassName="w-[min(92vw,38rem)]"
      maxHeightClassName="max-h-[85vh]"
      bodyClassName="space-y-4 px-5 py-4"
    >
      {client ? (
        loading ? (
          <div className="flex h-56 items-center justify-center text-xs opacity-65">
            正在生成客户端配置与二维码…
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-200"
          >
            {error}
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-slate-900/10 bg-white/75 p-5 dark:border-white/10 dark:bg-white/[0.04]">
              {qrDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={qrDataUrl}
                  alt={`${client.name} WireGuard 配置二维码`}
                  className="size-56 rounded-xl bg-white p-2 shadow-sm"
                />
              ) : null}
              <p className="text-center text-xs opacity-65">
                使用手机 / 平板上的 WireGuard 客户端扫描上方二维码即可一键导入配置。
              </p>
              {linkMode === "direct" ? (
                <p className="text-center text-[11px] text-amber-600 dark:text-amber-400">
                  直连模式为每个节点各生成一条隧道，二维码可能较密；若扫码失败请改用「复制配置 /
                  下载 .conf」导入。切换组网方式后需重新导入本配置。
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium opacity-65">配置文件预览 (.conf)</span>
                <div className="flex items-center gap-2">
                  <GlassButton size="sm" onClick={() => void handleCopy()}>
                    {copied ? "已复制" : "复制配置"}
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="bg-sky-600 text-white"
                    onClick={handleDownload}
                  >
                    下载 .conf
                  </GlassButton>
                </div>
              </div>
              <pre className="max-h-56 overflow-auto rounded-2xl border border-slate-900/10 bg-slate-950/90 p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-200 dark:border-white/10">
                {configText}
              </pre>
            </div>
          </>
        )
      ) : null}
    </DraggableGlassDialog>
  );
}
