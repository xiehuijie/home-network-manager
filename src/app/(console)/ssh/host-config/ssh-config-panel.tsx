"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { Checkbox as GlassCheckbox } from "@home-network/liquid-glass/controls/Checkbox";
import { Switch } from "@home-network/liquid-glass/controls/Switch";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { SshConfigSnapshot, SshRootLoginPolicy } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../../components/console-feedback";

import { HostSessionLogsModal } from "../host-session-logs-modal";
import { SshLogAuditPanel } from "../ssh-log-audit-panel";

import { SshKeysManager } from "./ssh-keys-manager";

type SshConfigPanelProps = {
  host: SshHostPublic;
  initialSubTab?: "config" | "audit" | "sessions";
};

const ROOT_POLICY_OPTIONS: Array<{ value: SshRootLoginPolicy; label: string }> = [
  { value: "prohibit-password", label: "仅密钥登录（推荐）" },
  { value: "no", label: "禁止 Root 登录" },
  { value: "yes", label: "允许密码与密钥" },
  { value: "forced-commands-only", label: "仅允许强制命令" },
];

function summarizeAuthMethods(pubkey: boolean, password: boolean): string {
  if (pubkey && password) return "密钥 + 密码";
  if (pubkey) return "仅密钥";
  if (password) return "仅密码";
  return "已全部禁用（无效）";
}

function summarizeRootEffective(
  policy: SshRootLoginPolicy,
  pubkey: boolean,
  password: boolean,
): string {
  if (policy === "no") return "禁止登录";
  if (policy === "forced-commands-only") return pubkey ? "仅强制命令" : "无法登录";
  if (policy === "prohibit-password") return pubkey ? "仅密钥" : "无法登录";
  return summarizeAuthMethods(pubkey, password);
}

export function SshConfigPanel({ host, initialSubTab = "config" }: SshConfigPanelProps) {
  const [subTab, setSubTab] = useState<"config" | "audit" | "sessions">(initialSubTab);
  const [snapshot, setSnapshot] = useState<SshConfigSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // sshd_config 表单状态
  const [port, setPort] = useState("22");
  const [permitRootLogin, setPermitRootLogin] = useState<SshRootLoginPolicy>("prohibit-password");
  const [pubkeyAuth, setPubkeyAuth] = useState(true);
  const [passwordAuth, setPasswordAuth] = useState(true);
  const [permitEmptyPasswords, setPermitEmptyPasswords] = useState(false);
  const [maxAuthTries, setMaxAuthTries] = useState("6");
  const [clientAliveInterval, setClientAliveInterval] = useState("0");
  const [restrictUsers, setRestrictUsers] = useState(false);
  const [allowUsers, setAllowUsers] = useState<string[]>([]);
  const [customUserInput, setCustomUserInput] = useState("");

  // 密钥管理当前选中用户
  const [selectedUser, setSelectedUser] = useState<string>(host.username);

  const applySnapshotToForm = useCallback((snap: SshConfigSnapshot) => {
    setSnapshot(snap);
    setPort(String(snap.daemon.port));
    setPermitRootLogin(snap.daemon.permitRootLogin);
    setPubkeyAuth(snap.daemon.pubkeyAuthentication);
    setPasswordAuth(snap.daemon.passwordAuthentication);
    setPermitEmptyPasswords(snap.daemon.permitEmptyPasswords);
    setMaxAuthTries(String(snap.daemon.maxAuthTries));
    setClientAliveInterval(String(snap.daemon.clientAliveInterval));
    setRestrictUsers(snap.daemon.allowUsers.length > 0);
    setAllowUsers(snap.daemon.allowUsers);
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

  const effectiveAllowUsers = useMemo(
    () => (restrictUsers ? allowUsers : []),
    [restrictUsers, allowUsers],
  );

  const isDirty = useMemo(() => {
    if (!snapshot) return false;
    const d = snapshot.daemon;
    const normAllow = [...effectiveAllowUsers].sort().join(" ");
    const origAllow = [...d.allowUsers].sort().join(" ");
    const effEmpty = passwordAuth ? permitEmptyPasswords : false;
    return (
      Number.parseInt(port, 10) !== d.port ||
      permitRootLogin !== d.permitRootLogin ||
      pubkeyAuth !== d.pubkeyAuthentication ||
      passwordAuth !== d.passwordAuthentication ||
      effEmpty !== d.permitEmptyPasswords ||
      (Number.parseInt(maxAuthTries, 10) || 6) !== d.maxAuthTries ||
      (Number.parseInt(clientAliveInterval, 10) || 0) !== d.clientAliveInterval ||
      normAllow !== origAllow
    );
  }, [
    snapshot,
    port,
    permitRootLogin,
    pubkeyAuth,
    passwordAuth,
    permitEmptyPasswords,
    maxAuthTries,
    clientAliveInterval,
    effectiveAllowUsers,
  ]);

  // 策略一致性检查提示
  const policyWarnings = useMemo(() => {
    const warnings: Array<{ tone: "rose" | "amber"; text: string }> = [];
    if (!pubkeyAuth && !passwordAuth) {
      warnings.push({
        tone: "rose",
        text: "不能同时关闭「公钥认证」与「密码认证」，否则所有用户都将无法登录 SSH。",
      });
    }
    if (
      !pubkeyAuth &&
      (permitRootLogin === "prohibit-password" || permitRootLogin === "forced-commands-only")
    ) {
      warnings.push({
        tone: "amber",
        text: "全局公钥认证已关闭，当前 Root 策略仅允许密钥登录，实际将导致 Root 无法登录。",
      });
    }
    if (!passwordAuth && permitRootLogin === "yes") {
      warnings.push({
        tone: "amber",
        text: "全局密码认证已关闭，即使 Root 策略为「允许密码与密钥」，Root 实际也仅能使用密钥登录。",
      });
    }
    if (restrictUsers && allowUsers.length === 0) {
      warnings.push({
        tone: "amber",
        text: "已开启用户白名单但尚未选择任何用户，保存时将按「不限制」处理。",
      });
    }
    if (restrictUsers && allowUsers.length > 0 && !allowUsers.includes(host.username)) {
      warnings.push({
        tone: "rose",
        text: `白名单未包含当前控制台连接用户「${host.username}」，保存后本控制台将无法继续连接该主机！`,
      });
    }
    return warnings;
  }, [pubkeyAuth, passwordAuth, permitRootLogin, restrictUsers, allowUsers, host.username]);

  function toggleWhitelistUser(u: string) {
    setAllowUsers((prev) => (prev.includes(u) ? prev.filter((item) => item !== u) : [...prev, u]));
  }

  function handleAddCustomWhitelistUser() {
    const trimmed = customUserInput.trim();
    if (!trimmed) return;
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(trimmed)) {
      setError(`用户名「${trimmed}」格式不合法（仅允许小写字母、数字、下划线和连字符）。`);
      return;
    }
    setError(null);
    setAllowUsers((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
    setCustomUserInput("");
  }

  async function handleSaveDaemonConfig() {
    if (savingConfig) return;
    if (!pubkeyAuth && !passwordAuth) {
      setError("不能同时关闭「公钥认证」与「密码认证」，否则会导致所有 SSH 无法登入。");
      return;
    }
    const parsedPort = Number.parseInt(port, 10);
    if (!Number.isFinite(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setError("SSH 监听端口必须为 1~65535 之间的整数。");
      return;
    }
    if (restrictUsers && allowUsers.length > 0 && !allowUsers.includes(host.username)) {
      if (
        !(await confirmAction(
          `登录用户白名单中未包含当前连接用户「${host.username}」。应用后本控制台将无法通过该账号继续连接，确定要继续吗？`,
          { title: "高风险：白名单未包含当前用户", confirmLabel: "仍然保存" },
        ))
      ) {
        return;
      }
    }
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
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/ssh`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          port: parsedPort,
          permitRootLogin,
          pubkeyAuthentication: pubkeyAuth,
          passwordAuthentication: passwordAuth,
          permitEmptyPasswords: passwordAuth ? permitEmptyPasswords : false,
          maxAuthTries: Number.parseInt(maxAuthTries, 10) || 6,
          clientAliveInterval: Number.parseInt(clientAliveInterval, 10) || 0,
          allowUsers: effectiveAllowUsers,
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
      setSuccess("SSH 服务配置已写入 00-hnc.conf，通过 sshd -t 校验并重新加载生效。");
    } catch {
      setError("请求失败，未能更新 SSH 服务配置。");
    } finally {
      setSavingConfig(false);
    }
  }

  const availableUsers = snapshot?.daemon.availableUsers ?? [host.username];
  const customOnlyUsers = allowUsers.filter((u) => !availableUsers.includes(u));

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

          {/* 1. sshd 认证策略与连接安全 */}
          <GlassCard className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-xs font-semibold">SSH 服务认证策略（sshd_config）</h4>
                  {isDirty ? (
                    <GlassBadge className="bg-amber-500/15 text-[10px] text-amber-700 dark:text-amber-300">
                      有未保存更改
                    </GlassBadge>
                  ) : null}
                </div>
                <p className="mt-0.5 text-[11px] opacity-65">
                  通过高优先级片段{" "}
                  <code className="font-mono">/etc/ssh/sshd_config.d/00-hnc.conf</code>{" "}
                  接管生效，保存前自动执行 <code className="font-mono">sshd -t</code>{" "}
                  校验，失败自动回滚。
                </p>
              </div>
              <div className="flex items-center gap-2">
                {isDirty && snapshot ? (
                  <GlassButton
                    size="sm"
                    disabled={savingConfig}
                    onClick={() => applySnapshotToForm(snapshot)}
                  >
                    重置
                  </GlassButton>
                ) : null}
                <GlassButton
                  size="sm"
                  material={isDirty ? "tinted" : "clear"}
                  className={isDirty ? "bg-sky-600 text-white" : "opacity-65"}
                  disabled={loading || savingConfig || !isDirty || (!pubkeyAuth && !passwordAuth)}
                  onClick={() => void handleSaveDaemonConfig()}
                >
                  {savingConfig ? "校验并重载中…" : isDirty ? "保存并重载 SSHD" : "已同步"}
                </GlassButton>
              </div>
            </div>

            {/* 身份认证与访问控制 */}
            <div className="flex flex-col gap-3 rounded-xl border border-black/8 bg-white/40 p-3.5 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-[11px] font-semibold tracking-wide opacity-70">
                身份认证与访问控制
              </div>

              {/* 全局认证方式开关 */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-black/8 bg-white/50 px-3 py-2.5 dark:border-white/10 dark:bg-black/20">
                  <div className="min-w-0">
                    <div className="text-xs font-medium">公钥认证（PubkeyAuthentication）</div>
                    <div className="mt-0.5 text-[11px] opacity-60">
                      允许使用 <code className="font-mono">authorized_keys</code> 免密登录
                    </div>
                  </div>
                  <Switch size="sm" label="" checked={pubkeyAuth} onChange={setPubkeyAuth} />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-black/8 bg-white/50 px-3 py-2.5 dark:border-white/10 dark:bg-black/20">
                  <div className="min-w-0">
                    <div className="text-xs font-medium">密码认证（PasswordAuthentication）</div>
                    <div className="mt-0.5 text-[11px] opacity-60">
                      允许通过系统账号密码登录，纯密钥环境建议关闭
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    label=""
                    checked={passwordAuth}
                    onChange={(checked) => {
                      setPasswordAuth(checked);
                      if (!checked) setPermitEmptyPasswords(false);
                    }}
                  />
                </div>
              </div>

              {/* 仅在开启密码认证时提供空密码选项 */}
              {passwordAuth ? (
                <div className="pl-0.5">
                  <GlassCheckbox
                    size="sm"
                    color="#e11d48"
                    checked={permitEmptyPasswords}
                    onChange={setPermitEmptyPasswords}
                    label="允许空密码账号登录（PermitEmptyPasswords，高风险，不推荐）"
                  />
                </div>
              ) : null}

              {/* Root 策略 + 用户白名单开关 */}
              <div className="grid grid-cols-1 gap-3 border-t border-black/8 pt-3 sm:grid-cols-2 dark:border-white/10">
                <GlassSelect
                  label="Root 用户登录策略（PermitRootLogin）"
                  className="w-full gap-1! [&>*:first-child]:text-[11px]! [&>*:first-child]:opacity-75! [&>button]:h-9! [&>button]:text-xs!"
                  value={permitRootLogin}
                  options={ROOT_POLICY_OPTIONS}
                  onValueChange={(v) => {
                    if (v) setPermitRootLogin(v as SshRootLoginPolicy);
                  }}
                />

                <div className="flex flex-col justify-between gap-1.5">
                  <span className="text-[11px] font-medium opacity-75">
                    登录用户白名单（AllowUsers）
                  </span>
                  <div className="flex h-9 items-center justify-between gap-3 rounded-xl border border-black/8 bg-white/50 px-3 dark:border-white/10 dark:bg-black/20">
                    <span className="text-xs">
                      {restrictUsers
                        ? `已限定 ${allowUsers.length} 个用户`
                        : "不限制（所有系统用户可尝试登录）"}
                    </span>
                    <Switch
                      size="sm"
                      label=""
                      checked={restrictUsers}
                      onChange={(checked) => {
                        setRestrictUsers(checked);
                        if (checked && allowUsers.length === 0) {
                          setAllowUsers([host.username]);
                        }
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* 白名单可视化用户选择器 */}
              {restrictUsers ? (
                <div className="flex flex-col gap-2 rounded-xl border border-black/8 bg-white/45 p-3 dark:border-white/10 dark:bg-black/20">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {availableUsers.map((u) => {
                      const selected = allowUsers.includes(u);
                      return (
                        <button
                          key={u}
                          type="button"
                          onClick={() => toggleWhitelistUser(u)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                            selected
                              ? "border-sky-500/60 bg-sky-500/15 font-semibold text-sky-700 dark:text-sky-300"
                              : "border-black/10 bg-black/[0.03] opacity-65 hover:opacity-100 dark:border-white/12 dark:bg-white/[0.04]"
                          }`}
                        >
                          <span>{u}</span>
                          {u === host.username ? (
                            <span className="text-[9px] opacity-75">(当前)</span>
                          ) : null}
                        </button>
                      );
                    })}
                    {customOnlyUsers.map((u) => (
                      <span
                        key={u}
                        className="inline-flex items-center gap-1 rounded-full border border-sky-500/60 bg-sky-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-sky-700 dark:text-sky-300"
                      >
                        {u}
                        <button
                          type="button"
                          title={`移除 ${u}`}
                          onClick={() => toggleWhitelistUser(u)}
                          className="ml-0.5 text-xs leading-none opacity-70 hover:opacity-100"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <GlassInput
                      size="sm"
                      clearable={false}
                      className="w-52"
                      value={customUserInput}
                      onValueChange={setCustomUserInput}
                      placeholder="补充其他用户名…"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddCustomWhitelistUser();
                        }
                      }}
                    />
                    <GlassButton size="sm" onClick={handleAddCustomWhitelistUser}>
                      添加用户
                    </GlassButton>
                  </div>
                </div>
              ) : null}

              {/* 联动一致性告警 */}
              {policyWarnings.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {policyWarnings.map((w, idx) => (
                    <div
                      key={idx}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-[11px] ${
                        w.tone === "rose"
                          ? "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-200"
                          : "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-200"
                      }`}
                    >
                      <span>{w.tone === "rose" ? "⚠" : "ℹ"}</span>
                      <span>{w.text}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            {/* 监听端口与连接安全 */}
            <div className="flex flex-col gap-3 rounded-xl border border-black/8 bg-white/40 p-3.5 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-[11px] font-semibold tracking-wide opacity-70">
                监听端口与连接安全
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-[11px] font-medium opacity-75">
                    <span>SSH 监听端口（Port）</span>
                    {Number.parseInt(port, 10) !== host.port ? (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                        当前连 {host.port}
                      </span>
                    ) : null}
                  </span>
                  <GlassInput
                    size="sm"
                    clearable={false}
                    className="w-full"
                    value={port}
                    onValueChange={setPort}
                    placeholder="22"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium opacity-75">
                    最大认证重试（MaxAuthTries）
                  </span>
                  <GlassInput
                    size="sm"
                    clearable={false}
                    className="w-full"
                    value={maxAuthTries}
                    onValueChange={setMaxAuthTries}
                    placeholder="6"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium opacity-75">
                    心跳保活间隔 秒（0 为关闭）
                  </span>
                  <GlassInput
                    size="sm"
                    clearable={false}
                    className="w-full"
                    value={clientAliveInterval}
                    onValueChange={setClientAliveInterval}
                    placeholder="0"
                  />
                </label>
              </div>
            </div>

            {/* 实时生效策略摘要条 */}
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-black/8 bg-white/45 px-3 py-2 text-[11px] dark:border-white/10 dark:bg-white/[0.03]">
              <span className="font-medium opacity-75">策略预览：</span>
              <span className="rounded-md bg-black/5 px-2 py-0.5 font-mono dark:bg-white/10">
                端口 {port || "22"}
              </span>
              <span className="rounded-md bg-black/5 px-2 py-0.5 dark:bg-white/10">
                普通用户：{summarizeAuthMethods(pubkeyAuth, passwordAuth)}
              </span>
              <span className="rounded-md bg-black/5 px-2 py-0.5 dark:bg-white/10">
                Root：{summarizeRootEffective(permitRootLogin, pubkeyAuth, passwordAuth)}
              </span>
              <span className="rounded-md bg-black/5 px-2 py-0.5 dark:bg-white/10">
                允许范围：
                {effectiveAllowUsers.length > 0
                  ? `仅 ${effectiveAllowUsers.join(", ")}`
                  : "不限制用户"}
              </span>
            </div>
          </GlassCard>

          {/* 2. 可视化用户公钥管理与密钥对生成 */}
          <SshKeysManager
            host={host}
            snapshot={snapshot}
            effectiveDaemon={{
              pubkeyAuthentication: pubkeyAuth,
              passwordAuthentication: passwordAuth,
              permitRootLogin,
              allowUsers: effectiveAllowUsers,
            }}
            selectedUser={selectedUser}
            onSelectUser={setSelectedUser}
            onSnapshotUpdated={applySnapshotToForm}
            onError={setError}
            onSuccess={setSuccess}
          />
        </div>
      )}
    </div>
  );
}
