"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useEffect, useState, type FormEvent } from "react";

import type { RouterConnectionTestResult, RouterPublic } from "@/lib/router/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

type RouterFormModalProps = {
  open: boolean;
  initialRouter: RouterPublic | null;
  onClose: () => void;
  onSaved: (router: RouterPublic) => void;
};

export function RouterFormModal({ open, initialRouter, onClose, onSaved }: RouterFormModalProps) {
  const isEdit = initialRouter !== null;

  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [description, setDescription] = useState("");

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<RouterConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每次打开弹窗时同步表单初始值（保持组件挂载，确保关闭退场动画完整播放）
  useEffect(() => {
    if (!open) return;
    setName(initialRouter?.name ?? "");
    setBaseUrl(initialRouter?.baseUrl ?? "");
    setUsername(initialRouter?.username ?? "");
    setPassword(initialRouter?.password ?? "");
    setTagsText(initialRouter?.tags.join(", ") ?? "");
    setDescription(initialRouter?.description ?? "");
    setTestResult(null);
    setError(null);
  }, [open, initialRouter]);

  function parseTags(): string[] {
    return tagsText
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  /** 连接测试接口失败时也返回 HTTP 200 + ok:false，必须用原生 fetch 读取结果 */
  async function handleInlineTest() {
    if (testing) return;
    const url = baseUrl.trim().replace(/\/+$/, "");
    if (!url) {
      setError("请先填写管理地址后再执行连接测试。");
      return;
    }
    if (!username.trim() || !password) {
      setError("请先填写登录用户名与密码后再执行连接测试。");
      return;
    }

    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      // 始终以当前表单值测试，编辑场景下也能验证新填入的地址与凭据
      const response = await fetch("/api/routers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: url,
          username: username.trim(),
          password,
        }),
      });
      const data = (await response.json().catch(() => null)) as RouterConnectionTestResult | null;
      if (!data) {
        setError("连接测试请求失败，请检查网络连接。");
        return;
      }
      setTestResult(data);
    } catch {
      setError("连接测试请求失败，请检查网络连接。");
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const url = baseUrl.trim().replace(/\/+$/, "");
    if (!name.trim()) {
      setError("请填写路由器名称。");
      return;
    }
    if (!url) {
      setError("请填写管理地址，例如 http://192.168.9.1。");
      return;
    }
    if (!username.trim()) {
      setError("请填写登录用户名。");
      return;
    }
    if (!isEdit && !password) {
      setError("请填写登录密码。");
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      setError("管理地址必须以 http:// 或 https:// 开头。");
      return;
    }

    setSaving(true);
    setError(null);

    const payload: Record<string, unknown> = {
      name: name.trim(),
      baseUrl: url,
      username: username.trim(),
      tags: parseTags(),
      description: description.trim(),
    };
    // 编辑时留空表示保持原密码不变
    if (password || !isEdit) payload.password = password;

    try {
      const endpoint = isEdit ? `/api/routers/${initialRouter.id}` : "/api/routers";
      const response = await fetch(endpoint, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        router?: RouterPublic;
        error?: string;
      } | null;
      if (!response.ok || !data?.ok || !data.router) {
        setError(data?.error ?? "保存路由器配置失败。");
        return;
      }
      onSaved(data.router);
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
        if (!nextOpen) onClose();
      }}
      title={isEdit ? `编辑路由器 · ${initialRouter.name}` : "添加路由器"}
      subtitle={isEdit ? initialRouter.baseUrl : "使用 iKuai 路由器 Web 后台的登录账号纳管"}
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
            form="router-form"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={saving}
          >
            {saving ? "保存中…" : isEdit ? "保存修改" : "创建路由器"}
          </GlassButton>
        </div>
      }
    >
      <form
        id="router-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-w-0 flex-col gap-3.5"
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">路由器名称 *</span>
            <GlassInput
              className="w-full min-w-0"
              placeholder="例如：客厅主路由 iKuai"
              value={name}
              onValueChange={setName}
              required
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">标签（逗号分隔）</span>
            <GlassInput
              className="w-full min-w-0"
              placeholder="例如：main, ikuai, lan"
              value={tagsText}
              onValueChange={setTagsText}
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
            <span className="text-xs font-medium opacity-75">管理地址 *</span>
            <GlassInput
              className="w-full min-w-0 font-mono"
              placeholder="https://192.168.9.1"
              value={baseUrl}
              onValueChange={(value) => {
                setBaseUrl(value);
                setTestResult(null);
              }}
              required
            />
          </label>
        </div>

        <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-slate-900/10 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="text-xs font-medium opacity-80">后台登录凭据</span>
              <p className="text-[11px] opacity-60">
                填写你登录 iKuai Web 管理后台所用的用户名与密码；控制台将通过 /Action/login
                自动登录并调用后台接口，自托管面板将明文保存便于编辑。
              </p>
            </div>
            <GlassButton
              type="button"
              size="sm"
              disabled={testing}
              onClick={() => void handleInlineTest()}
            >
              {testing ? "测试中…" : "测试连接"}
            </GlassButton>
          </div>

          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">登录用户名 *</span>
            <GlassInput
              className="w-full min-w-0 font-mono"
              placeholder="例如：admin"
              value={username}
              onValueChange={(value) => {
                setUsername(value);
                setTestResult(null);
              }}
              required
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">
              {isEdit ? "登录密码（留空则保持不变）*" : "登录密码 *"}
            </span>
            <GlassInput
              type="password"
              className="w-full min-w-0 font-mono"
              placeholder={isEdit ? "留空则保持不变" : "输入 iKuai 后台登录密码"}
              value={password}
              onValueChange={(value) => {
                setPassword(value);
                setTestResult(null);
              }}
              required={!isEdit}
            />
          </label>

          {testResult ? (
            <div
              className={`flex min-w-0 flex-col gap-1 rounded-2xl border px-3.5 py-3 text-xs ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  {testResult.ok ? "连接测试通过" : "连接测试未通过"} · 耗时 {testResult.latencyMs}{" "}
                  ms
                </span>
                {(testResult.version ?? testResult.system?.version) ? (
                  <span className="font-mono text-[11px] opacity-80">
                    {testResult.version ?? testResult.system?.version}
                    {testResult.system?.model ? ` · ${testResult.system.model}` : ""}
                  </span>
                ) : null}
              </div>
              {testResult.error ? (
                <p className="leading-relaxed opacity-90">{testResult.error}</p>
              ) : null}
            </div>
          ) : null}
        </div>

        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">备注说明（可选）</span>
          <GlassInput
            className="w-full min-w-0"
            placeholder="例如：主路由，负责拨号与 DHCP"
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
