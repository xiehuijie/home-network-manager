"use client";

import { GlassBadge, GlassButton, GlassCard } from "@home-network/liquid-glass";
import { Switch } from "@home-network/liquid-glass/controls/Switch";
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "@home-network/liquid-glass/glass-dialog";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useState } from "react";

import type {
  GeneratedSshKeyPairResult,
  SshAuthorizedKeyEntry,
  SshConfigSnapshot,
  SshDaemonConfig,
  SshKeyAlgorithm,
} from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../../components/console-feedback";

type SshKeysManagerProps = {
  host: SshHostPublic;
  snapshot: SshConfigSnapshot | null;
  effectiveDaemon: Pick<
    SshDaemonConfig,
    "pubkeyAuthentication" | "passwordAuthentication" | "permitRootLogin" | "allowUsers"
  >;
  selectedUser: string;
  onSelectUser: (user: string) => void;
  onSnapshotUpdated: (snapshot: SshConfigSnapshot) => void;
  onError: (msg: string | null) => void;
  onSuccess: (msg: string | null) => void;
};

const ALGORITHM_OPTIONS: Array<{ value: SshKeyAlgorithm; label: string }> = [
  { value: "ed25519", label: "Ed25519（推荐，高安全短密钥）" },
  { value: "rsa-4096", label: "RSA 4096（兼容老旧 SSH 客户端）" },
];

function formatKeyTypeBadge(keyType: string): string {
  if (keyType === "ssh-ed25519") return "ED25519";
  if (keyType === "ssh-rsa") return "RSA";
  if (keyType.startsWith("ecdsa-sha2-nistp")) {
    return `ECDSA-${keyType.slice("ecdsa-sha2-nistp".length)}`;
  }
  if (keyType.startsWith("sk-")) return "FIDO2";
  return keyType.toUpperCase();
}

function getUserKeyLoginStatus(
  user: string,
  daemon: SshKeysManagerProps["effectiveDaemon"],
): { allowed: boolean; label: string; tone: "emerald" | "amber" | "rose" } {
  if (daemon.allowUsers.length > 0 && !daemon.allowUsers.includes(user)) {
    return { allowed: false, label: "不在白名单", tone: "rose" };
  }
  if (user === "root" && daemon.permitRootLogin === "no") {
    return { allowed: false, label: "Root 已禁登", tone: "rose" };
  }
  if (!daemon.pubkeyAuthentication) {
    return { allowed: false, label: "公钥认证已关闭", tone: "amber" };
  }
  if (user === "root" && daemon.permitRootLogin === "forced-commands-only") {
    return { allowed: true, label: "仅强制命令", tone: "amber" };
  }
  return { allowed: true, label: "支持密钥登录", tone: "emerald" };
}

function triggerTextDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function SshKeysManager({
  host,
  snapshot,
  effectiveDaemon,
  selectedUser,
  onSelectUser,
  onSnapshotUpdated,
  onError,
  onSuccess,
}: SshKeysManagerProps) {
  const [keyBusy, setKeyBusy] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newPubKey, setNewPubKey] = useState("");
  const [expandedKeyId, setExpandedKeyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // 生成密钥对弹窗状态
  const [genOpen, setGenOpen] = useState(false);
  const [genUser, setGenUser] = useState(selectedUser);
  const [genAlgo, setGenAlgo] = useState<SshKeyAlgorithm>("ed25519");
  const [genComment, setGenComment] = useState("");
  const [genPassphrase, setGenPassphrase] = useState("");
  const [genAutoAuthorize, setGenAutoAuthorize] = useState(true);
  const [genSyncCredential, setGenSyncCredential] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<GeneratedSshKeyPairResult | null>(null);
  const [showPrivateKey, setShowPrivateKey] = useState(false);

  const availableUsers = snapshot?.daemon.availableUsers ?? [host.username];
  const currentUserKeys: SshAuthorizedKeyEntry[] = snapshot?.keysByUser[selectedUser] ?? [];
  const selectedUserStatus = getUserKeyLoginStatus(selectedUser, effectiveDaemon);

  const userOptions = availableUsers.map((u) => ({
    value: u,
    label: u === "root" ? "root（超级管理员）" : u === host.username ? `${u}（当前连接用户）` : u,
  }));

  function handleCopy(id: string, text: string) {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    });
  }

  function openGenerateDialog() {
    setGenUser(selectedUser);
    setGenAlgo("ed25519");
    setGenComment("");
    setGenPassphrase("");
    setGenAutoAuthorize(true);
    setGenSyncCredential(false);
    setGenError(null);
    setGenerated(null);
    setShowPrivateKey(false);
    setGenOpen(true);
  }

  async function handleGenerateKeyPair() {
    if (generating || !genUser) return;
    setGenerating(true);
    setGenError(null);
    onError(null);
    onSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate-keypair",
          user: genUser,
          algorithm: genAlgo,
          comment: genComment.trim() || undefined,
          passphrase: genPassphrase.trim() ? genPassphrase : undefined,
          autoAuthorize: genAutoAuthorize,
          syncToHostCredential: genUser === host.username && genAutoAuthorize && genSyncCredential,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: SshConfigSnapshot;
        generated?: GeneratedSshKeyPairResult;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot || !data.generated) {
        setGenError(data?.error ?? "生成密钥对失败。");
        return;
      }
      onSnapshotUpdated(data.snapshot);
      onSelectUser(genUser);
      setGenerated(data.generated);
      onSuccess(
        data.generated.authorized
          ? `已为用户「${genUser}」生成 ${data.generated.algorithm.toUpperCase()} 密钥对并写入 authorized_keys${data.generated.syncedCredential ? "，同时已同步至本控制台连接凭证" : ""}。`
          : `已为用户「${genUser}」生成 ${data.generated.algorithm.toUpperCase()} 密钥对（未写入 authorized_keys）。`,
      );
    } catch {
      setGenError("网络请求失败，无法生成 SSH 密钥对。");
    } finally {
      setGenerating(false);
    }
  }

  async function handleAddKey() {
    if (keyBusy || !newPubKey.trim() || !selectedUser) return;
    setKeyBusy(true);
    onError(null);
    onSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add-key",
          user: selectedUser,
          publicKey: newPubKey.trim(),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: SshConfigSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        onError(data?.error ?? "添加公钥失败。");
        return;
      }
      onSnapshotUpdated(data.snapshot);
      setNewPubKey("");
      setShowAddForm(false);
      onSuccess(`已为用户「${selectedUser}」添加 SSH 授权公钥。`);
    } catch {
      onError("请求失败，无法添加 SSH 公钥。");
    } finally {
      setKeyBusy(false);
    }
  }

  async function handleRemoveKey(entry: SshAuthorizedKeyEntry) {
    if (keyBusy) return;
    const isLastKeyForCurrentUser =
      entry.user === host.username &&
      currentUserKeys.length <= 1 &&
      !effectiveDaemon.passwordAuthentication;

    const message = isLastKeyForCurrentUser
      ? `警告：这是当前连接用户「${entry.user}」的最后一把授权公钥，且密码登录已关闭！移除后可能导致无法再次通过 SSH 登录该主机。确定要继续移除吗？`
      : `确定要移除用户「${entry.user}」的公钥「${entry.comment || entry.fingerprint}」吗？`;

    if (
      !(await confirmAction(message, {
        title: isLastKeyForCurrentUser ? "高风险操作：移除最后一把公钥" : "移除 SSH 公钥",
        confirmLabel: "确认移除",
      }))
    ) {
      return;
    }

    setKeyBusy(true);
    onError(null);
    onSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user: entry.user, keyBody: entry.keyBody }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: SshConfigSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        onError(data?.error ?? "移除公钥失败。");
        return;
      }
      onSnapshotUpdated(data.snapshot);
      onSuccess(`已移除用户「${entry.user}」的指定 SSH 公钥。`);
    } catch {
      onError("请求失败，无法移除 SSH 公钥。");
    } finally {
      setKeyBusy(false);
    }
  }

  const totalKeysCount = availableUsers.reduce(
    (sum, u) => sum + (snapshot?.keysByUser[u]?.length ?? 0),
    0,
  );

  return (
    <>
      <GlassCard className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-xs font-semibold">用户密钥对与有效公钥管理</h4>
              <GlassBadge className="bg-black/6 text-[10px] text-neutral-700 dark:bg-white/10 dark:text-neutral-200">
                {`共 ${availableUsers.length} 个用户 · ${totalKeysCount} 把有效公钥`}
              </GlassBadge>
            </div>
            <p className="mt-0.5 text-[11px] opacity-65">
              可视化查看各系统用户的有效授权公钥（<code className="font-mono">authorized_keys</code>
              ），支持一键生成新密钥对或手动导入，自动维护 700 / 600 权限与属主。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <GlassButton size="sm" onClick={() => setShowAddForm((v) => !v)} disabled={keyBusy}>
              {showAddForm ? "收起手动导入" : "导入已有公钥"}
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              onClick={openGenerateDialog}
              disabled={keyBusy}
            >
              生成密钥对
            </GlassButton>
          </div>
        </div>

        {/* 用户可视化卡片选择栏 */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {availableUsers.map((u) => {
            const keys = snapshot?.keysByUser[u] ?? [];
            const status = getUserKeyLoginStatus(u, effectiveDaemon);
            const active = u === selectedUser;
            return (
              <button
                key={u}
                type="button"
                onClick={() => onSelectUser(u)}
                className={`flex flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                  active
                    ? "border-sky-500/60 bg-sky-500/12 ring-1 ring-sky-500/30"
                    : "border-black/8 bg-white/50 hover:bg-white/80 dark:border-white/10 dark:bg-white/[0.025] dark:hover:bg-white/[0.05]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-mono text-xs font-semibold">{u}</span>
                    {u === "root" ? (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        管理员
                      </span>
                    ) : null}
                    {u === host.username ? (
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                        当前连接
                      </span>
                    ) : null}
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
                      keys.length > 0
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : "bg-black/6 text-neutral-500 dark:bg-white/10 dark:text-neutral-400"
                    }`}
                  >
                    {keys.length} 把公钥
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[10px]">
                  <span className="truncate font-mono opacity-55">
                    {u === "root"
                      ? "/root/.ssh/authorized_keys"
                      : `/home/${u}/.ssh/authorized_keys`}
                  </span>
                  <span
                    className={`shrink-0 font-medium ${
                      status.tone === "emerald"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : status.tone === "amber"
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {status.label}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {/* 若当前选中用户无法通过公钥登录，给出联动提醒 */}
        {!selectedUserStatus.allowed ? (
          <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
            <span>⚠</span>
            <span>
              注意：根据上方 SSHD 策略，用户{" "}
              <code className="font-mono font-semibold">{selectedUser}</code> 当前状态为「
              {selectedUserStatus.label}」，即使存在有效公钥也无法免密登录。
            </span>
          </div>
        ) : null}

        {/* 手动导入已有公钥面板 */}
        {showAddForm ? (
          <div className="flex flex-col gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/[0.04] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold">
                为「<span className="font-mono">{selectedUser}</span>」导入已有 OpenSSH 公钥
              </span>
              <span className="text-[10px] opacity-60">
                支持 ssh-ed25519 / ssh-rsa / ecdsa-sha2-*
              </span>
            </div>
            <textarea
              rows={2}
              value={newPubKey}
              onChange={(e) => setNewPubKey(e.target.value)}
              placeholder="粘贴 OpenSSH 公钥，例如：ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI... user@laptop"
              className="w-full rounded-xl border border-black/12 bg-white/75 px-3 py-2 font-mono text-xs outline-none focus:border-sky-500 dark:border-white/12 dark:bg-black/30"
            />
            <div className="flex justify-end gap-2">
              <GlassButton size="sm" onClick={() => setShowAddForm(false)}>
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-sky-600 text-white"
                disabled={keyBusy || !newPubKey.trim()}
                onClick={() => void handleAddKey()}
              >
                {keyBusy ? "写入中…" : "写入 authorized_keys"}
              </GlassButton>
            </div>
          </div>
        ) : null}

        {/* 选中用户的有效公钥列表 */}
        {currentUserKeys.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-black/12 px-4 py-6 text-center dark:border-white/15">
            <p className="text-xs opacity-65">
              用户 <span className="font-mono font-semibold">{selectedUser}</span> 尚未配置任何有效
              SSH 授权公钥。
            </p>
            <div className="flex items-center gap-2">
              <GlassButton size="sm" onClick={openGenerateDialog}>
                立即生成密钥对
              </GlassButton>
              <GlassButton size="sm" onClick={() => setShowAddForm(true)}>
                粘贴已有公钥
              </GlassButton>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {currentUserKeys.map((entry) => {
              const isExpanded = expandedKeyId === entry.id;
              const isCopied = copiedId === entry.id;
              const keyPreview =
                entry.keyBody.length > 28
                  ? `${entry.keyBody.slice(0, 14)}…${entry.keyBody.slice(-10)}`
                  : entry.keyBody;
              return (
                <div
                  key={entry.id}
                  className="flex flex-col gap-2 rounded-xl border border-black/8 bg-white/50 px-3.5 py-2.5 text-xs dark:border-white/10 dark:bg-white/[0.025]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <GlassBadge className="bg-sky-500/15 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                          {formatKeyTypeBadge(entry.keyType)}
                        </GlassBadge>
                        <span className="truncate font-medium">{entry.comment || "(无备注)"}</span>
                        {entry.options ? (
                          <GlassBadge className="bg-amber-500/15 font-mono text-[10px] text-amber-700 dark:text-amber-300">
                            限制选项
                          </GlassBadge>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] opacity-65">
                        <span className="truncate">{entry.fingerprint}</span>
                        <span className="hidden opacity-60 sm:inline">{keyPreview}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <GlassButton
                        size="sm"
                        title="复制公钥"
                        onClick={() => handleCopy(entry.id, entry.rawLine)}
                      >
                        {isCopied ? "已复制" : "复制"}
                      </GlassButton>
                      <GlassButton
                        size="sm"
                        onClick={() => setExpandedKeyId(isExpanded ? null : entry.id)}
                      >
                        {isExpanded ? "收起" : "详情"}
                      </GlassButton>
                      <GlassButton
                        size="sm"
                        disabled={keyBusy}
                        className="text-rose-600 dark:text-rose-400"
                        onClick={() => void handleRemoveKey(entry)}
                      >
                        移除
                      </GlassButton>
                    </div>
                  </div>
                  {isExpanded ? (
                    <div className="flex flex-col gap-1 border-t border-black/8 pt-2 dark:border-white/10">
                      {entry.options ? (
                        <div className="text-[11px] opacity-75">
                          <span className="font-medium">OpenSSH 限制选项：</span>
                          <code className="font-mono">{entry.options}</code>
                        </div>
                      ) : null}
                      <pre className="max-h-28 overflow-auto rounded-lg bg-black/5 p-2 font-mono text-[11px] break-all whitespace-pre-wrap dark:bg-white/5">
                        {entry.rawLine}
                      </pre>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </GlassCard>

      {/* 生成密钥对弹窗 */}
      <GlassDialog
        open={genOpen}
        onOpenChange={(open) => {
          if (!generating) setGenOpen(open);
        }}
      >
        <GlassDialogContent className="w-[min(560px,calc(100vw-2rem))]">
          <GlassDialogTitle>
            {generated ? "密钥对已生成 — 请妥善保存私钥" : "生成用户 SSH 密钥对"}
          </GlassDialogTitle>
          <GlassDialogDescription>
            {generated
              ? `已为用户「${generated.user}」生成 ${generated.algorithm.toUpperCase()} 密钥对，私钥仅在此页面展示一次，不会在服务端留存。`
              : "在服务端内存实时生成标准 OpenSSH 密钥对，支持一键写入目标用户的 authorized_keys。"}
          </GlassDialogDescription>

          {generated ? (
            <div className="mt-3 flex flex-col gap-3">
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/12 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                <span>⚠</span>
                <span>关闭弹窗后将无法再次查看此私钥，请立即下载或复制到你的 SSH 客户端保存。</span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <GlassBadge className="bg-sky-500/15 text-sky-700 dark:text-sky-300">
                  {formatKeyTypeBadge(generated.keyType)}
                </GlassBadge>
                <GlassBadge className="bg-black/6 font-mono text-neutral-700 dark:bg-white/10 dark:text-neutral-200">
                  {generated.fingerprint}
                </GlassBadge>
                {generated.authorized ? (
                  <GlassBadge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                    已写入 authorized_keys
                  </GlassBadge>
                ) : null}
                {generated.syncedCredential ? (
                  <GlassBadge className="bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                    已同步至主机凭证
                  </GlassBadge>
                ) : null}
              </div>

              {/* 公钥 */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold opacity-75">公钥（Public Key）</span>
                  <GlassButton size="sm" onClick={() => handleCopy("gen-pub", generated.publicKey)}>
                    {copiedId === "gen-pub" ? "已复制公钥" : "复制公钥"}
                  </GlassButton>
                </div>
                <pre className="max-h-20 overflow-auto rounded-xl border border-black/10 bg-black/[0.03] p-2.5 font-mono text-[11px] break-all whitespace-pre-wrap dark:border-white/10 dark:bg-white/[0.04]">
                  {generated.publicKey}
                </pre>
              </div>

              {/* 私钥 */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold opacity-75">
                    私钥（OpenSSH Private Key）
                  </span>
                  <div className="flex items-center gap-1.5">
                    <GlassButton size="sm" onClick={() => setShowPrivateKey((v) => !v)}>
                      {showPrivateKey ? "隐藏私钥" : "明文查看"}
                    </GlassButton>
                    <GlassButton
                      size="sm"
                      onClick={() => handleCopy("gen-priv", generated.privateKey)}
                    >
                      {copiedId === "gen-priv" ? "已复制私钥" : "复制私钥"}
                    </GlassButton>
                  </div>
                </div>
                {showPrivateKey ? (
                  <pre className="max-h-40 overflow-auto rounded-xl border border-black/10 bg-black/[0.04] p-2.5 font-mono text-[11px] whitespace-pre dark:border-white/10 dark:bg-white/[0.05]">
                    {generated.privateKey}
                  </pre>
                ) : (
                  <div className="rounded-xl border border-dashed border-black/15 bg-black/[0.02] px-3 py-3 text-[11px] opacity-75 dark:border-white/15 dark:bg-white/[0.03]">
                    私钥内容已隐藏，可直接点击「复制私钥」或「下载私钥 (.pem)」。
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-col gap-3">
              {genError ? (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/12 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
                  {genError}
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <GlassSelect
                  label="目标系统用户"
                  className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-75! [&>button]:h-9! [&>button]:text-xs!"
                  value={genUser}
                  options={userOptions}
                  onValueChange={(v) => {
                    if (v) {
                      setGenUser(v);
                      if (v !== host.username) setGenSyncCredential(false);
                    }
                  }}
                />

                <GlassSelect
                  label="密钥算法"
                  className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-75! [&>button]:h-9! [&>button]:text-xs!"
                  value={genAlgo}
                  options={ALGORITHM_OPTIONS}
                  onValueChange={(v) => {
                    if (v) setGenAlgo(v as SshKeyAlgorithm);
                  }}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium opacity-75">公钥备注（可选）</span>
                  <GlassInput
                    size="sm"
                    clearable={false}
                    className="w-full"
                    value={genComment}
                    onValueChange={setGenComment}
                    placeholder={`默认：${genUser}@${host.name || host.host}`}
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium opacity-75">私钥保护密码（可选）</span>
                  <GlassInput
                    size="sm"
                    type="password"
                    clearable={false}
                    className="w-full"
                    value={genPassphrase}
                    onValueChange={setGenPassphrase}
                    placeholder="留空则生成免密私钥"
                  />
                </label>
              </div>

              <div className="flex flex-col gap-2.5 rounded-xl border border-black/8 bg-white/50 p-3 dark:border-white/10 dark:bg-white/[0.025]">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium">
                      自动写入「{genUser}」的 authorized_keys
                    </div>
                    <div className="text-[11px] opacity-60">
                      生成后立即生效，该用户可直接用新私钥免密登录本主机。
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    label=""
                    checked={genAutoAuthorize}
                    onChange={(checked) => {
                      setGenAutoAuthorize(checked);
                      if (!checked) setGenSyncCredential(false);
                    }}
                  />
                </div>

                {genUser === host.username && genAutoAuthorize ? (
                  <div className="flex items-center justify-between gap-3 border-t border-black/8 pt-2.5 dark:border-white/10">
                    <div>
                      <div className="text-xs font-medium">同步更新本控制台主机连接凭证</div>
                      <div className="text-[11px] opacity-60">
                        将新私钥保存为本控制台连接「{host.name}」的认证密钥，无需手动再粘贴。
                      </div>
                    </div>
                    <Switch
                      size="sm"
                      label=""
                      checked={genSyncCredential}
                      onChange={setGenSyncCredential}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          )}

          <GlassDialogFooter className="mt-4">
            {generated ? (
              <>
                <GlassButton
                  size="sm"
                  onClick={() => {
                    const ext = generated.algorithm === "ed25519" ? "ed25519" : "rsa";
                    triggerTextDownload(
                      `id_${ext}_${generated.user}_${host.name || host.host}.pem`,
                      generated.privateKey,
                    );
                  }}
                >
                  下载私钥 (.pem)
                </GlassButton>
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-sky-600 text-white"
                  onClick={() => setGenOpen(false)}
                >
                  完成并关闭
                </GlassButton>
              </>
            ) : (
              <>
                <GlassButton size="sm" disabled={generating} onClick={() => setGenOpen(false)}>
                  取消
                </GlassButton>
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-sky-600 text-white"
                  disabled={generating || !genUser}
                  onClick={() => void handleGenerateKeyPair()}
                >
                  {generating ? "生成中…" : "立即生成密钥对"}
                </GlassButton>
              </>
            )}
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
