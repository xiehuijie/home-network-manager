"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

import type {
  SshAuthType,
  SshConnectionTestResult,
  SshFingerprintPolicy,
  SshHostEndpointScope,
  SshHostPublic,
} from "@/lib/ssh/types";

type EditableEndpoint = {
  key: string;
  id?: string;
  label: string;
  host: string;
  port: string;
  scope?: SshHostEndpointScope;
};

const EMPTY_ENDPOINT: Omit<EditableEndpoint, "key"> = {
  label: "局域网",
  host: "",
  port: "22",
};

type HostFormModalProps = {
  open: boolean;
  initialHost: SshHostPublic | null;
  onClose: () => void;
  onSaved: (host: SshHostPublic) => void;
};

export function HostFormModal({ open, initialHost, onClose, onSaved }: HostFormModalProps) {
  const isEdit = initialHost !== null;

  const [name, setName] = useState("");
  const [endpoints, setEndpoints] = useState<EditableEndpoint[]>([]);
  const [username, setUsername] = useState("root");
  const [authType, setAuthType] = useState<SshAuthType>("password");
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [keyFileName, setKeyFileName] = useState<string | null>(null);
  const [isDraggingKey, setIsDraggingKey] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [fingerprintPolicy, setFingerprintPolicy] = useState<SshFingerprintPolicy>("strict");
  const [trustedFingerprint, setTrustedFingerprint] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [description, setDescription] = useState("");

  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<SshConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const endpointKeySeqRef = useRef(0);

  // 每次打开弹窗时同步表单初始值（保持组件挂载，确保关闭退场动画完整播放）
  useEffect(() => {
    if (!open) return;
    setName(initialHost?.name ?? "");
    setEndpoints(
      initialHost?.endpoints.length
        ? initialHost.endpoints.map((endpoint) => ({
            key: endpoint.id,
            id: endpoint.id,
            label: endpoint.label,
            host: endpoint.host,
            port: String(endpoint.port),
            scope: endpoint.scope,
          }))
        : [{ ...EMPTY_ENDPOINT, label: "主连接", key: "new-primary" }],
    );
    setUsername(initialHost?.username ?? "root");
    setAuthType(initialHost?.authType ?? "password");
    setPassword(initialHost?.password ?? "");
    setPrivateKey(initialHost?.privateKey ?? "");
    setKeyFileName(null);
    setPassphrase(initialHost?.passphrase ?? "");
    setFingerprintPolicy(initialHost?.fingerprintPolicy ?? "strict");
    setTrustedFingerprint(initialHost?.trustedFingerprint ?? "");
    setTagsText(initialHost?.tags.join(", ") ?? "");
    setDescription(initialHost?.description ?? "");
    setTestResult(null);
    setError(null);
  }, [open, initialHost]);

  async function loadKeyFile(file: File) {
    if (file.size > 128 * 1024) {
      setError("密钥文件体积过大（超过 128KB），请确认选择了正确的私钥文件。");
      return;
    }
    const text = await file.text();
    setPrivateKey(text.trim());
    setKeyFileName(file.name);
    setError(null);
  }

  function handleKeyFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void loadKeyFile(file);
    }
    event.target.value = "";
  }

  function handleKeyDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDraggingKey(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void loadKeyFile(file);
    }
  }

  function updateEndpoint(key: string, patch: Partial<EditableEndpoint>) {
    setEndpoints((current) =>
      current.map((endpoint) => (endpoint.key === key ? { ...endpoint, ...patch } : endpoint)),
    );
    setTestResult(null);
  }

  function addEndpoint() {
    setEndpoints((current) => [
      ...current,
      {
        ...EMPTY_ENDPOINT,
        // 仅作为列表渲染键，不需要浏览器加密 API；局域网 HTTP 访问时 crypto.randomUUID 不可用。
        key: `new-${Date.now()}-${endpointKeySeqRef.current++}`,
        label: current.length === 1 ? "备用入口" : `入口 ${current.length + 1}`,
      },
    ]);
    setTestResult(null);
  }

  function removeEndpoint(key: string) {
    setEndpoints((current) => current.filter((endpoint) => endpoint.key !== key));
    setTestResult(null);
  }

  function moveEndpoint(key: string, direction: -1 | 1) {
    setEndpoints((current) => {
      const index = current.findIndex((endpoint) => endpoint.key === key);
      const targetIndex = index + direction;
      if (index < 0 || targetIndex < 0 || targetIndex >= current.length) return current;
      const next = [...current];
      [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
      return next;
    });
    setTestResult(null);
  }

  function validatedEndpoints() {
    if (endpoints.length === 0) return "至少需要配置一个 SSH 连接入口。";
    const seen = new Set<string>();
    const result = [];
    for (const [index, endpoint] of endpoints.entries()) {
      const host = endpoint.host.trim().replace(/^\[|\]$/g, "");
      const port = Number(endpoint.port);
      if (!host) return `第 ${index + 1} 个入口缺少地址。`;
      if (/[\s/\\@?#]/.test(host) || (host.includes(":") && host.split(":").length < 3)) {
        return `第 ${index + 1} 个入口地址格式无效，请填写 IP 或域名，不要附加协议、路径或端口。`;
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return `第 ${index + 1} 个入口的 SSH 端口必须是 1 ~ 65535 之间的整数。`;
      }
      const key = `${host.toLowerCase()}:${port}`;
      if (seen.has(key)) return `入口 ${host}:${port} 重复，请只保留一个。`;
      seen.add(key);
      result.push({
        ...(endpoint.id ? { id: endpoint.id } : {}),
        label: endpoint.label.trim() || host,
        host,
        port,
        ...(endpoint.id && endpoint.scope ? { scope: endpoint.scope } : {}),
        enabled: true,
      });
    }
    return result;
  }

  function buildAuthPayload(validEndpoints: NonNullable<ReturnType<typeof validatedEndpoints>>) {
    if (typeof validEndpoints === "string") return null;
    const payload: Record<string, unknown> = {
      name: name.trim(),
      endpoints: validEndpoints,
      username: username.trim(),
      authType,
      fingerprintPolicy,
      // TOFU 不沿用旧指纹；首次认证成功后才写入新指纹并切换为严格校验。
      trustedFingerprint: fingerprintPolicy === "tofu" ? "" : trustedFingerprint.trim(),
      tags: tagsText
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean),
      description: description.trim(),
    };

    if (authType === "password") {
      payload.password = password;
    } else {
      payload.privateKey = privateKey;
      payload.passphrase = passphrase;
    }
    return payload;
  }

  async function handleInlineTest(endpoint: EditableEndpoint) {
    if (testingKey) return;
    const validEndpoints = validatedEndpoints();
    if (typeof validEndpoints === "string") {
      setError(validEndpoints);
      return;
    }
    const payload = buildAuthPayload(validEndpoints);
    const tested = validEndpoints.find((item) => item.id === endpoint.id && endpoint.id) ?? {
      label: endpoint.label.trim() || endpoint.host.trim(),
      host: endpoint.host.trim().replace(/^\[|\]$/g, ""),
      port: Number(endpoint.port),
      scope: endpoint.scope,
      enabled: true,
    };
    if (!username.trim()) {
      setError("请先填写 SSH 用户名后再执行连接测试。");
      return;
    }

    setTestingKey(endpoint.key);
    setError(null);
    setTestResult(null);
    try {
      const response = await fetch("/api/ssh/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, endpoint: tested, hostId: initialHost?.id }),
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        result?: SshConnectionTestResult;
        error?: string;
      } | null;
      if (!response.ok || !data?.ok || !data.result) {
        setError(data?.error ?? "连接测试失败。");
        return;
      }
      setTestResult(data.result);
      if (fingerprintPolicy === "tofu" && data.result.ok && data.result.fingerprint) {
        setTrustedFingerprint(data.result.fingerprint);
        setFingerprintPolicy("strict");
      }
    } catch {
      setError("连接测试请求失败，请检查网络连接。");
    } finally {
      setTestingKey(null);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const validEndpoints = validatedEndpoints();
    if (typeof validEndpoints === "string") {
      setError(validEndpoints);
      return;
    }
    const payload = buildAuthPayload(validEndpoints);
    if (!payload) return;

    setSaving(true);
    setError(null);

    try {
      const endpoint = isEdit ? `/api/ssh/hosts/${initialHost.id}` : "/api/ssh/hosts";
      const response = await fetch(endpoint, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        host?: SshHostPublic;
        error?: string;
      } | null;

      if (!response.ok || !data?.ok || !data.host) {
        setError(data?.error ?? "保存主机配置失败。");
        return;
      }

      onSaved(data.host);
    } catch {
      setError("网络请求异常，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={isEdit ? `编辑主机 · ${initialHost.name}` : "添加 SSH 主机"}
      widthClassName="w-[min(44rem,calc(100vw-2rem))]"
      maxHeightClassName="max-h-[88dvh]"
      bodyClassName="px-5 py-3.5"
      footer={
        <div className="flex items-center justify-end gap-2.5">
          <GlassButton type="button" onClick={onClose}>
            取消
          </GlassButton>
          <GlassButton
            type="submit"
            form="ssh-host-form"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={saving}
          >
            {saving ? "保存中…" : isEdit ? "保存修改" : "创建主机"}
          </GlassButton>
        </div>
      }
    >
      <form
        id="ssh-host-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-w-0 flex-col gap-3.5"
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">主机名称 *</span>
            <GlassInput
              className="w-full min-w-0"
              placeholder="例如：主路由 OpenWrt / PVE 宿主机"
              value={name}
              onValueChange={setName}
              required
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">标签（逗号分隔）</span>
            <GlassInput
              className="w-full min-w-0"
              placeholder="例如：router, openwrt, core"
              value={tagsText}
              onValueChange={setTagsText}
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">SSH 用户名 *</span>
            <GlassInput
              className="w-full min-w-0"
              placeholder="root"
              value={username}
              onValueChange={setUsername}
              clearable={false}
              required
            />
          </label>
        </div>

        <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-slate-900/10 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="text-xs font-medium opacity-80">连接入口与 SSH 端口</span>
              <p className="text-[11px] opacity-60">
                可同时配置局域网 IP、IPv6 和 DDNS
                域名；任意入口连通即在线，最近成功的入口优先尝试。凭据与指纹由整台主机共享。
              </p>
            </div>
            <GlassButton type="button" size="sm" onClick={addEndpoint}>
              添加入口
            </GlassButton>
          </div>

          {endpoints.map((endpoint, index) => (
            <div
              key={endpoint.key}
              className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-900/10 bg-white/45 p-2.5 dark:border-white/10 dark:bg-black/20"
            >
              <div className="flex min-w-0 items-center gap-2">
                <div className="min-w-0 flex-1">
                  <GlassInput
                    size="sm"
                    aria-label={`入口 ${index + 1} 名称`}
                    className="w-full min-w-0"
                    placeholder="入口名称，如局域网"
                    value={endpoint.label}
                    onValueChange={(value) => updateEndpoint(endpoint.key, { label: value })}
                  />
                </div>
                {endpoints.length > 1 ? (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <GlassButton
                      type="button"
                      size="sm"
                      disabled={index === 0}
                      aria-label={`上移入口 ${endpoint.label || index + 1}`}
                      onClick={() => moveEndpoint(endpoint.key, -1)}
                    >
                      上移
                    </GlassButton>
                    <GlassButton
                      type="button"
                      size="sm"
                      disabled={index === endpoints.length - 1}
                      aria-label={`下移入口 ${endpoint.label || index + 1}`}
                      onClick={() => moveEndpoint(endpoint.key, 1)}
                    >
                      下移
                    </GlassButton>
                    <button
                      type="button"
                      className="px-1.5 text-xs opacity-60 transition hover:text-rose-600 hover:opacity-100"
                      onClick={() => removeEndpoint(endpoint.key)}
                    >
                      移除
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_5.5rem_auto] items-center gap-2">
                <GlassInput
                  size="sm"
                  aria-label={`入口 ${index + 1} 地址`}
                  className="w-full min-w-0 font-mono"
                  placeholder="入口端点（IP / DDNS 域名 / IPv6）"
                  value={endpoint.host}
                  onValueChange={(value) => updateEndpoint(endpoint.key, { host: value })}
                  required
                />
                <GlassInput
                  size="sm"
                  aria-label={`入口 ${index + 1} 端口号`}
                  className="w-full min-w-0"
                  type="number"
                  min={1}
                  max={65535}
                  placeholder="端口号"
                  value={endpoint.port}
                  onValueChange={(value) => updateEndpoint(endpoint.key, { port: value })}
                  clearable={false}
                  required
                />
                <GlassButton
                  type="button"
                  size="sm"
                  disabled={testingKey !== null}
                  onClick={() => void handleInlineTest(endpoint)}
                >
                  {testingKey === endpoint.key ? "测试中…" : "测试"}
                </GlassButton>
              </div>
            </div>
          ))}
          <p className="text-[11px] opacity-55">
            上移、下移会改变入口顺序，也决定连接时的尝试先后；最近成功连通的入口仍会优先复用。
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-slate-900/10 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium opacity-80">身份认证方式</span>
            <GlassTabs
              aria-label="身份认证方式"
              size="sm"
              value={authType}
              onValueChange={(value) => setAuthType(value as SshAuthType)}
              options={[
                { value: "password", label: "密码认证" },
                { value: "privateKey", label: "私钥认证" },
              ]}
            />
          </div>

          {authType === "password" ? (
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className="text-xs font-medium opacity-75">SSH 登录密码 *</span>
              <GlassInput
                className="w-full min-w-0 font-mono"
                placeholder="输入 SSH 密码"
                value={password}
                onValueChange={setPassword}
                required
              />
            </label>
          ) : (
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium opacity-75">PEM / OpenSSH 私钥 *</span>

                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pem,.key,.ppk,.txt,id_rsa,id_ed25519,id_ecdsa,*"
                    onChange={handleKeyFileChange}
                    className="hidden"
                  />
                  <GlassButton
                    type="button"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    选择密钥文件
                  </GlassButton>
                  {privateKey ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPrivateKey("");
                        setKeyFileName(null);
                      }}
                      className="text-xs opacity-65 transition hover:opacity-100"
                    >
                      清空
                    </button>
                  ) : null}
                </div>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingKey(true);
                }}
                onDragLeave={() => setIsDraggingKey(false)}
                onDrop={handleKeyDrop}
                className={`group relative overflow-hidden rounded-2xl border transition-colors ${
                  isDraggingKey
                    ? "border-sky-400/80 bg-sky-500/12"
                    : "border-black/12 bg-white/55 focus-within:border-sky-500/60 dark:border-white/14 dark:bg-black/40 dark:focus-within:border-sky-400/60"
                }`}
              >
                {keyFileName ? (
                  <div className="flex items-center justify-between border-b border-black/8 bg-black/[0.03] px-3.5 py-1.5 text-[11px] dark:border-white/10 dark:bg-white/[0.04]">
                    <span className="truncate font-mono text-sky-700 dark:text-sky-300">
                      已导入：{keyFileName}
                    </span>
                    <span className="shrink-0 opacity-60">{privateKey.length} 字符</span>
                  </div>
                ) : null}
                <textarea
                  rows={4}
                  value={privateKey}
                  onChange={(e) => {
                    setPrivateKey(e.target.value);
                    if (keyFileName) setKeyFileName(null);
                  }}
                  placeholder="粘贴私钥内容，或将本地密钥文件（如 id_ed25519 / .pem）拖拽至此…"
                  required={!isEdit || !initialHost.hasPrivateKey}
                  className="block w-full resize-none bg-transparent px-3.5 py-3 font-mono text-xs leading-relaxed text-neutral-900 placeholder:text-neutral-500 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-400"
                />
              </div>

              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="text-xs font-medium opacity-75">私钥口令 Passphrase（可选）</span>
                <GlassInput
                  className="w-full min-w-0 font-mono"
                  placeholder="若私钥无口令可留空"
                  value={passphrase}
                  onValueChange={setPassphrase}
                />
              </label>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-slate-900/10 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="text-xs font-medium opacity-80">连接测试与可信指纹</span>
              <p className="text-[11px] opacity-60">
                在上方入口行内测试连通性并获取远端 SHA256 指纹，一键填入后保存。
              </p>
            </div>
            <GlassTabs
              aria-label="主机公钥指纹策略"
              size="sm"
              value={fingerprintPolicy}
              onValueChange={(value) => setFingerprintPolicy(value as SshFingerprintPolicy)}
              options={[
                { value: "strict", label: "严格校验" },
                { value: "tofu", label: "首次信任 (TOFU)" },
              ]}
            />
          </div>

          {fingerprintPolicy === "tofu" ? (
            <p className="rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[11px] leading-relaxed opacity-80">
              TOFU 无需预填指纹。首次认证成功后会记录远端 SHA256
              指纹，并自动切换为严格校验；之后的连接必须匹配该指纹。
            </p>
          ) : (
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="text-xs font-medium opacity-75">可信 SHA256 指纹</span>
                <GlassInput
                  className="w-full min-w-0 font-mono"
                  placeholder="SHA256:xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  value={trustedFingerprint}
                  onValueChange={setTrustedFingerprint}
                  clearable={false}
                />
              </label>
            </div>
          )}

          {testResult ? (
            <div
              className={`flex min-w-0 flex-col gap-2 rounded-2xl border px-3.5 py-3 text-xs ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  {testResult.ok ? "连接测试通过" : "连接测试未通过"} ·{" "}
                  {testResult.endpointLabel ?? testResult.attempts?.at(-1)?.label} · 耗时{" "}
                  {testResult.latencyMs} ms
                </span>
                {testResult.remoteInfo ? (
                  <span className="font-mono text-[11px] opacity-80">{testResult.remoteInfo}</span>
                ) : null}
              </div>

              {testResult.error ? (
                <p className="leading-relaxed opacity-90">{testResult.error}</p>
              ) : null}

              {testResult.fingerprint ? (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="min-w-0 flex-1">
                    <span className="opacity-75">远端指纹：</span>
                    <code className="break-all font-mono text-[11px]">
                      {testResult.fingerprint}
                    </code>
                  </div>
                  {fingerprintPolicy === "tofu" ? (
                    <span className="shrink-0 text-[11px] opacity-70">认证成功后自动信任</span>
                  ) : trustedFingerprint.trim() !== testResult.fingerprint ? (
                    <GlassButton
                      type="button"
                      size="sm"
                      material="tinted"
                      className="shrink-0 bg-emerald-600 text-white"
                      onClick={() => {
                        const fp = testResult.fingerprint ?? "";
                        setTrustedFingerprint(fp);
                        setTestResult((prev) =>
                          prev
                            ? {
                                ...prev,
                                ok: true,
                                expectedFingerprint: fp,
                                fingerprintStatus: "matched",
                                error: undefined,
                              }
                            : null,
                        );
                      }}
                    >
                      填入可信指纹
                    </GlassButton>
                  ) : (
                    <span className="shrink-0 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      已匹配当前可信指纹
                    </span>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">备注说明（可选）</span>
          <GlassInput
            className="w-full min-w-0"
            placeholder="例如：客厅主路由，负责拨号与 DHCP"
            value={description}
            onValueChange={setDescription}
          />
        </label>

        {error ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200"
          >
            {error}
          </div>
        ) : null}
      </form>
    </DraggableGlassDialog>
  );
}
