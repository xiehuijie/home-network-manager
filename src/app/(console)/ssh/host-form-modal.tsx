"use client";

import { GlassButton, GlassTabs } from "@home-network/liquid-glass";
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogTitle,
} from "@home-network/liquid-glass/glass-dialog";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import type {
  SshAuthType,
  SshConnectionTestResult,
  SshFingerprintPolicy,
  SshHostPublic,
} from "@/lib/ssh/types";

type HostFormModalProps = {
  open: boolean;
  initialHost: SshHostPublic | null;
  onClose: () => void;
  onSaved: (host: SshHostPublic) => void;
};

export function HostFormModal({ open, initialHost, onClose, onSaved }: HostFormModalProps) {
  const isEdit = initialHost !== null;

  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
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

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<SshConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 窗口拖动位移（使用独立 CSS translate，不与 GlassDialog 自身的 scale 开关动效冲突）
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const dialogContentRef = useRef<HTMLDivElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 每次打开弹窗时同步表单初始值并重置窗口位置（保持组件挂载，确保关闭退场动画完整播放）
  useEffect(() => {
    if (!open) return;
    setName(initialHost?.name ?? "");
    setHost(initialHost?.host ?? "");
    setPort(String(initialHost?.port ?? 22));
    setUsername(initialHost?.username ?? "root");
    setAuthType(initialHost?.authType ?? "password");
    setPassword("");
    setPrivateKey(initialHost?.privateKey ?? "");
    setKeyFileName(null);
    setPassphrase("");
    setFingerprintPolicy(initialHost?.fingerprintPolicy ?? "strict");
    setTrustedFingerprint(initialHost?.trustedFingerprint ?? "");
    setTagsText(initialHost?.tags.join(", ") ?? "");
    setDescription(initialHost?.description ?? "");
    setTestResult(null);
    setError(null);
    setOffset({ x: 0, y: 0 });
    setDragging(false);
    dragStateRef.current = null;
  }, [open, initialHost]);

  function handleHeaderPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    // 点击标题栏内的按钮时不触发拖动
    if ((event.target as HTMLElement).closest("button, a, input")) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    };
    setDragging(true);
  }

  function handleHeaderPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;

    const rawX = state.originX + (event.clientX - state.startX);
    const rawY = state.originY + (event.clientY - state.startY);

    // 限制窗口不完全拖出视口外
    const maxX = Math.max(120, Math.floor(window.innerWidth * 0.42));
    const maxY = Math.max(80, Math.floor(window.innerHeight * 0.36));
    const clampedX = Math.max(-maxX, Math.min(maxX, rawX));
    const clampedY = Math.max(-maxY, Math.min(maxY, rawY));

    setOffset({ x: clampedX, y: clampedY });

    // 通知 Liquid Glass 引擎在下一帧重采窗口后方折射位置
    dialogContentRef.current?.dispatchEvent(new Event("glass-measure"));
  }

  function handleHeaderPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragStateRef.current = null;
    setDragging(false);
    dialogContentRef.current?.dispatchEvent(new Event("glass-measure"));
  }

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

  function buildAuthPayload() {
    const parsedPort = Number(port);
    const payload: Record<string, unknown> = {
      name: name.trim(),
      host: host.trim(),
      port: parsedPort,
      username: username.trim(),
      authType,
      fingerprintPolicy,
      trustedFingerprint: trustedFingerprint.trim(),
      tags: tagsText
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean),
      description: description.trim(),
    };

    if (authType === "password") {
      if (password.length > 0) {
        payload.password = password;
      }
    } else {
      if (privateKey.length > 0) {
        payload.privateKey = privateKey;
      }
      if (passphrase.length > 0) {
        payload.passphrase = passphrase;
      }
    }

    return { parsedPort, payload };
  }

  async function handleInlineTest() {
    if (testing) return;
    const { parsedPort, payload } = buildAuthPayload();

    if (!host.trim() || !username.trim()) {
      setError("请先填写主机地址与用户名后再执行连接测试。");
      return;
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setError("SSH 端口必须是 1 ~ 65535 之间的整数。");
      return;
    }

    setTesting(true);
    setError(null);
    setTestResult(null);

    try {
      const response = await fetch("/api/ssh/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          hostId: initialHost?.id,
        }),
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
    } catch {
      setError("连接测试请求失败，请检查网络连接。");
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const { parsedPort, payload } = buildAuthPayload();
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setError("SSH 端口必须是 1 ~ 65535 之间的整数。");
      return;
    }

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
    <GlassDialog
      open={open}
      modal
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <GlassDialogContent
        ref={dialogContentRef}
        dim={0.45}
        style={{
          translate: `${offset.x}px ${offset.y}px`,
        }}
        className="w-[min(40rem,calc(100vw-2rem))] max-h-[88dvh] gap-0! rounded-[28px] px-0! pt-0! pb-0!"
      >
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex max-h-[88dvh] min-w-0 flex-col overflow-hidden rounded-[inherit]"
        >
          {/* 可拖动标题栏（双击归位） */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            onDoubleClick={() => setOffset({ x: 0, y: 0 })}
            title="按住拖动窗口，双击居中归位"
            className={`flex shrink-0 select-none items-center justify-between gap-3 border-b border-black/6 px-5 py-3 dark:border-white/10 ${
              dragging ? "cursor-grabbing" : "cursor-grab"
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true" className="flex shrink-0 flex-col gap-1 opacity-40">
                <span className="h-0.5 w-3 rounded-full bg-current" />
                <span className="h-0.5 w-3 rounded-full bg-current" />
              </span>
              <GlassDialogTitle className="truncate text-base font-semibold tracking-tight">
                {isEdit ? `编辑主机 · ${initialHost.name}` : "添加 SSH 主机"}
              </GlassDialogTitle>
            </div>
            <GlassButton type="button" size="sm" onClick={onClose}>
              关闭
            </GlassButton>
          </div>

          {/* 内部独立滚动区：滚动条紧贴弹窗最右侧边缘 */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3.5 overflow-x-hidden overflow-y-auto px-5 py-3.5">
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
                <span className="text-xs font-medium opacity-75">主机地址（IP 或域名）*</span>
                <GlassInput
                  className="w-full min-w-0"
                  placeholder="例如：192.168.1.1"
                  value={host}
                  onValueChange={setHost}
                  required
                />
              </label>

              <div className="grid min-w-0 grid-cols-12 gap-3">
                <label className="col-span-4 flex min-w-0 flex-col gap-1.5">
                  <span className="text-xs font-medium opacity-75">端口 *</span>
                  <GlassInput
                    className="w-full min-w-0"
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onValueChange={setPort}
                    clearable={false}
                    required
                  />
                </label>

                <label className="col-span-8 flex min-w-0 flex-col gap-1.5">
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
            </div>

            <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl bg-black/[0.03] p-3 dark:bg-white/[0.04]">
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
                  <span className="text-xs font-medium opacity-75">
                    SSH 登录密码{" "}
                    {isEdit && initialHost.hasPassword ? "（留空则保持原密码不变）" : "*"}
                  </span>
                  <GlassInput
                    type="password"
                    className="w-full min-w-0"
                    placeholder={
                      isEdit && initialHost.hasPassword ? "••••••••（已配置）" : "输入 SSH 密码"
                    }
                    value={password}
                    onValueChange={setPassword}
                    required={!isEdit || !initialHost.hasPassword}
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
                    <span className="text-xs font-medium opacity-75">
                      私钥口令 Passphrase（可选）
                    </span>
                    <GlassInput
                      type="password"
                      className="w-full min-w-0"
                      placeholder={
                        isEdit && initialHost.hasPassphrase
                          ? "••••••••（已配置）"
                          : "若私钥无口令可留空"
                      }
                      value={passphrase}
                      onValueChange={setPassphrase}
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl bg-black/[0.03] p-3 dark:bg-white/[0.04]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-medium opacity-80">连接测试与可信指纹</span>
                  <p className="text-[11px] opacity-60">
                    可直接测试连通性并获取远端 SHA256 指纹，一键填入后保存。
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

                <GlassButton
                  type="button"
                  size="md"
                  className="shrink-0"
                  disabled={testing}
                  onClick={() => void handleInlineTest()}
                >
                  {testing ? "测试中…" : "连接测试"}
                </GlassButton>
              </div>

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
                      {testResult.ok ? "连接测试通过" : "已收到远端响应"} · 耗时{" "}
                      {testResult.latencyMs}ms
                    </span>
                    {testResult.remoteInfo ? (
                      <span className="font-mono text-[11px] opacity-80">
                        {testResult.remoteInfo}
                      </span>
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
                      {trustedFingerprint.trim() !== testResult.fingerprint ? (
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
          </div>

          {/* 固定底部操作栏 */}
          <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-black/6 px-5 py-3 dark:border-white/10">
            <GlassButton type="button" onClick={onClose}>
              取消
            </GlassButton>
            <GlassButton
              type="submit"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={saving}
            >
              {saving ? "保存中…" : isEdit ? "保存修改" : "创建主机"}
            </GlassButton>
          </div>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  );
}
