"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useState } from "react";

import type { SshConfigSnapshot, SshRootLoginPolicy } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../../components/console-feedback";

import { HostSessionLogsModal } from "../host-session-logs-modal";
import { SshLogAuditPanel } from "../ssh-log-audit-panel";

type SshConfigPanelProps = {
  host: SshHostPublic;
  initialSubTab?: "config" | "audit" | "sessions";
};

const ROOT_POLICY_OPTIONS: Array<{ value: SshRootLoginPolicy; label: string }> = [
  { value: "prohibit-password", label: "仅允许密钥登录 (prohibit-password，推荐)" },
  { value: "no", label: "禁止 Root 登录 (no)" },
  { value: "yes", label: "允许密码与密钥登录 (yes)" },
  { value: "forced-commands-only", label: "仅允许强制命令 (forced-commands-only)" },
];

export function SshConfigPanel({ host, initialSubTab = "config" }: SshConfigPanelProps) {
  const [subTab, setSubTab] = useState<"config" | "audit" | "sessions">(initialSubTab);
  const [snapshot, setSnapshot] = useState<SshConfigSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // sshd_config 表单状态
  const [port, setPort] = useState("22");
  const [permitRootLogin, setPermitRootLogin] = useState<SshRootLoginPolicy>("prohibit-password");
  const [pubkeyAuth, setPubkeyAuth] = useState(true);
  const [passwordAuth, setPasswordAuth] = useState(true);
  const [permitEmptyPasswords, setPermitEmptyPasswords] = useState(false);
  const [maxAuthTries, setMaxAuthTries] = useState("6");
  const [clientAliveInterval, setClientAliveInterval] = useState("60");
  const [allowUsersText, setAllowUsersText] = useState("");

  // 密钥管理状态
  const [selectedUser, setSelectedUser] = useState<string>(host.username);
  const [newPubKey, setNewPubKey] = useState("");

  const applySnapshotToForm = useCallback((snap: SshConfigSnapshot) => {
    setSnapshot(snap);
    setPort(String(snap.daemon.port));
    setPermitRootLogin(snap.daemon.permitRootLogin);
    setPubkeyAuth(snap.daemon.pubkeyAuthentication);
    setPasswordAuth(snap.daemon.passwordAuthentication);
    setPermitEmptyPasswords(snap.daemon.permitEmptyPasswords);
    setMaxAuthTries(String(snap.daemon.maxAuthTries));
    setClientAliveInterval(String(snap.daemon.clientAliveInterval));
    setAllowUsersText(snap.daemon.allowUsers.join(" "));
    setSelectedUser((prev) =>
      snap.daemon.availableUsers.includes(prev)
        ? prev
        : (snap.daemon.availableUsers[0] ?? snap.currentUser),
    );
  }, []);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: SshConfigSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "读取 SSH 配置失败。");
        return;
      }
      applySnapshotToForm(data.snapshot);
    } catch {
      setError("网络请求失败，无法读取 SSH 配置。");
    } finally {
      setLoading(false);
    }
  }, [host.id, applySnapshotToForm]);

  useEffect(() => {
    if (subTab === "config") {
      void loadConfig();
    }
  }, [subTab, loadConfig]);

  async function handleSaveDaemonConfig() {
    if (savingConfig) return;
    if (!pubkeyAuth && !passwordAuth) {
      setError("不能同时关闭「公钥登录」与「密码登录」，否则会导致所有 SSH 无法登入。");
      return;
    }
    const parsedPort = Number.parseInt(port, 10);
    if (parsedPort !== host.port) {
      if (
        !(await confirmAction(
          `你即将修改 SSH 监听端口为 ${parsedPort}（当前连接端口为 ${host.port}）。应用后请确保防火墙已放行新端口，并在「编辑连接凭证」中同步修改端口。是否继续？`,
          { title: "修改 SSH 端口", confirmLabel: "继续应用" },
        ))
      ) {
        return;
      }
    }
    setSavingConfig(true);
    setError(null);
    setSuccess(null);
    try {
      const allowUsers = allowUsersText
        .split(/[\s,]+/)
        .map((u) => u.trim())
        .filter(Boolean);
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          port: parsedPort,
          permitRootLogin,
          pubkeyAuthentication: pubkeyAuth,
          passwordAuthentication: passwordAuth,
          permitEmptyPasswords,
          maxAuthTries: Number.parseInt(maxAuthTries, 10) || 6,
          clientAliveInterval: Number.parseInt(clientAliveInterval, 10) || 0,
          allowUsers,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: SshConfigSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "保存 SSH 服务配置失败。");
        return;
      }
      applySnapshotToForm(data.snapshot);
      setSuccess("SSH 服务配置已通过 sshd -t 校验并重新加载生效。");
    } catch {
      setError("请求失败，未能更新 SSH 服务配置。");
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleAddKey() {
    if (keyBusy || !newPubKey.trim() || !selectedUser) return;
    setKeyBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
        setError(data?.error ?? "添加公钥失败。");
        return;
      }
      applySnapshotToForm(data.snapshot);
      setNewPubKey("");
      setSuccess(`已为用户「${selectedUser}」添加 SSH 公钥。`);
    } catch {
      setError("请求失败，无法添加 SSH 公钥。");
    } finally {
      setKeyBusy(false);
    }
  }

  async function handleRemoveKey(user: string, keyBody: string, label: string) {
    if (keyBusy) return;
    if (
      !(await confirmAction(`确定要移除用户「${user}」的公钥「${label}」吗？`, {
        title: "移除 SSH 公钥",
        confirmLabel: "移除",
      }))
    )
      return;
    setKeyBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user, keyBody }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: SshConfigSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "移除公钥失败。");
        return;
      }
      applySnapshotToForm(data.snapshot);
      setSuccess(`已移除用户「${user}」的指定 SSH 公钥。`);
    } catch {
      setError("请求失败，无法移除 SSH 公钥。");
    } finally {
      setKeyBusy(false);
    }
  }

  const userOptions = (snapshot?.daemon.availableUsers ?? [host.username]).map((u) => ({
    value: u,
    label: u === "root" ? "root（超级管理员）" : u === host.username ? `${u}（当前连接用户）` : u,
  }));

  const currentUserKeys = snapshot?.keysByUser[selectedUser] ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <GlassTabs
          aria-label="SSH 模块子视图"
          size="sm"
          value={subTab}
          onValueChange={(v) => setSubTab(v as "config" | "audit" | "sessions")}
          options={[
            { value: "config", label: "认证策略与密钥管理" },
            { value: "audit", label: "SSH 登录审计" },
            { value: "sessions", label: "SSH 会话日志" },
          ]}
        />
        {subTab === "config" ? (
          <GlassButton size="sm" disabled={loading} onClick={() => void loadConfig()}>
            {loading ? "读取中…" : "刷新配置"}
          </GlassButton>
        ) : null}
      </div>

      {subTab === "audit" ? (
        <SshLogAuditPanel hosts={[host]} selectedHostId={host.id} hideHostSelector />
      ) : subTab === "sessions" ? (
        <HostSessionLogsModal host={host} embedded />
      ) : (
        <div className="flex flex-col gap-4">
          {error ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200"
            >
              {error}
            </div>
          ) : null}

          {success ? (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-200">
              {success}
            </div>
          ) : null}

          {/* 1. sshd 认证策略与连接方式 */}
          <GlassCard className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold">SSH 服务认证策略（sshd_config）</h4>
                <p className="mt-0.5 text-[11px] opacity-65">
                  通过独立片段 <code className="font-mono">/etc/ssh/sshd_config.d/99-hnc.conf</code>{" "}
                  安全管理，保存前自动执行 <code className="font-mono">sshd -t</code>{" "}
                  校验，失败自动回滚。
                </p>
              </div>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-sky-600 text-white"
                disabled={loading || savingConfig}
                onClick={() => void handleSaveDaemonConfig()}
              >
                {savingConfig ? "校验并重载中…" : "保存并重载 SSHD"}
              </GlassButton>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <GlassSelect
                label="Root 用户登录策略 (PermitRootLogin)"
                className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-10! [&>button]:text-sm!"
                value={permitRootLogin}
                options={ROOT_POLICY_OPTIONS}
                onValueChange={(v) => {
                  if (v) setPermitRootLogin(v as SshRootLoginPolicy);
                }}
              />

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium opacity-70">SSH 监听端口 (Port)</span>
                <GlassInput value={port} onValueChange={setPort} placeholder="22" />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium opacity-70">
                  最大重试次数 (MaxAuthTries)
                </span>
                <GlassInput value={maxAuthTries} onValueChange={setMaxAuthTries} placeholder="6" />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium opacity-70">
                  心跳保活间隔 秒 (ClientAliveInterval)
                </span>
                <GlassInput
                  value={clientAliveInterval}
                  onValueChange={setClientAliveInterval}
                  placeholder="60"
                />
              </label>

              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className="text-[11px] font-medium opacity-70">
                  仅允许登录的用户白名单 (AllowUsers，空格分隔，留空不限制)
                </span>
                <GlassInput
                  value={allowUsersText}
                  onValueChange={setAllowUsersText}
                  placeholder="留空表示不限制，例如：root xiehuijie"
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-5 border-t border-black/8 pt-3 text-xs dark:border-white/10">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={pubkeyAuth}
                  onChange={(e) => setPubkeyAuth(e.target.checked)}
                  className="size-3.5 rounded accent-sky-600"
                />
                <span>允许公钥登录 (PubkeyAuthentication)</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={passwordAuth}
                  onChange={(e) => setPasswordAuth(e.target.checked)}
                  className="size-3.5 rounded accent-sky-600"
                />
                <span>允许密码登录 (PasswordAuthentication)</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={permitEmptyPasswords}
                  onChange={(e) => setPermitEmptyPasswords(e.target.checked)}
                  className="size-3.5 rounded accent-rose-600"
                />
                <span className="opacity-80">允许空密码 (PermitEmptyPasswords)</span>
              </label>
            </div>
          </GlassCard>

          {/* 2. 普通用户 / Root 公钥管理 */}
          <GlassCard className="flex flex-col gap-3.5 p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h4 className="text-xs font-semibold">用户授权公钥管理（authorized_keys）</h4>
                <p className="mt-0.5 text-[11px] opacity-65">
                  分别查看与管理 root 及普通用户的免密登录公钥，自动维护 700 / 600 权限与属主。
                </p>
              </div>
              <GlassSelect
                label="目标系统用户"
                className="w-56 gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-70! [&>button]:h-8! [&>button]:pr-3! [&>button]:pl-3.5! [&>button]:text-xs!"
                value={selectedUser}
                options={userOptions}
                onValueChange={(v) => {
                  if (v) setSelectedUser(v);
                }}
              />
            </div>

            {currentUserKeys.length === 0 ? (
              <div className="rounded-xl border border-dashed border-black/12 p-4 text-center text-xs opacity-60 dark:border-white/15">
                用户 <span className="font-mono font-medium">{selectedUser}</span> 尚未配置任何 SSH
                授权公钥。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {currentUserKeys.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/8 bg-black/[0.025] px-3.5 py-2.5 text-xs dark:border-white/10 dark:bg-white/[0.03]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <GlassBadge className="bg-sky-500/15 text-sky-700 dark:text-sky-300">
                          {entry.keyType}
                        </GlassBadge>
                        <span className="truncate font-medium">{entry.comment || "(无备注)"}</span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] opacity-60">
                        {entry.fingerprint}
                      </div>
                    </div>
                    <GlassButton
                      size="sm"
                      disabled={keyBusy}
                      className="text-rose-600 dark:text-rose-400"
                      onClick={() =>
                        void handleRemoveKey(
                          entry.user,
                          entry.keyBody,
                          entry.comment || entry.fingerprint,
                        )
                      }
                    >
                      移除
                    </GlassButton>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-2 border-t border-black/8 pt-3 dark:border-white/10">
              <label className="text-[11px] font-medium opacity-75">
                为「{selectedUser}」新增授权公钥
              </label>
              <textarea
                rows={2}
                value={newPubKey}
                onChange={(e) => setNewPubKey(e.target.value)}
                placeholder="粘贴 OpenSSH 公钥，例如：ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI... user@laptop"
                className="w-full rounded-xl border border-black/12 bg-white/60 px-3 py-2 font-mono text-xs outline-none focus:border-sky-500 dark:border-white/12 dark:bg-black/25"
              />
              <div className="flex justify-end">
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-sky-600 text-white"
                  disabled={keyBusy || !newPubKey.trim()}
                  onClick={() => void handleAddKey()}
                >
                  {keyBusy ? "写入中…" : "添加公钥"}
                </GlassButton>
              </div>
            </div>
          </GlassCard>
        </div>
      )}
    </div>
  );
}
