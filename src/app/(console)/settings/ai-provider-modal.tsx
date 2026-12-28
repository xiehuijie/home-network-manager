"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { Checkbox } from "@home-network/liquid-glass/controls/Checkbox";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import {
  AI_PROVIDER_PRESETS,
  type AiAssistantProfile,
  type AiProviderKind,
  type AiSettingsConfig,
} from "@/lib/ai/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

interface AiProviderModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingProfile: AiAssistantProfile | null;
  defaultProfileId: string | null;
  existingCount: number;
  onSaved: (settings: AiSettingsConfig) => void;
}

export function AiProviderModal({
  open,
  onOpenChange,
  editingProfile,
  defaultProfileId,
  existingCount,
  onSaved,
}: AiProviderModalProps) {
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<AiProviderKind>("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [temperature, setTemperature] = useState("0.3");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [setAsDefault, setSetAsDefault] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    reply?: string;
    error?: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const providerOptions = useMemo(
    () => AI_PROVIDER_PRESETS.map((p) => ({ value: p.kind, label: p.label })),
    [],
  );

  const currentPreset = useMemo(
    () => AI_PROVIDER_PRESETS.find((p) => p.kind === provider) ?? AI_PROVIDER_PRESETS[0],
    [provider],
  );

  useEffect(() => {
    if (!open) return;
    if (editingProfile) {
      const preset = AI_PROVIDER_PRESETS.find((p) => p.kind === editingProfile.provider);
      setName(editingProfile.name);
      setProvider(editingProfile.provider);
      setBaseUrl(editingProfile.baseUrl ?? preset?.defaultBaseUrl ?? "");
      setApiKey(editingProfile.apiKey ?? "");
      setModel(editingProfile.model);
      setTemperature(String(editingProfile.temperature ?? 0.3));
      setSystemPrompt(editingProfile.systemPrompt ?? "");
      setSetAsDefault(defaultProfileId === editingProfile.id);
    } else {
      const first = AI_PROVIDER_PRESETS[0];
      setName("");
      setProvider(first.kind);
      setBaseUrl(first.defaultBaseUrl ?? "");
      setApiKey("");
      setModel(first.suggestedModels[0] ?? "");
      setTemperature("0.3");
      setSystemPrompt("");
      setSetAsDefault(existingCount === 0);
    }
    setTestResult(null);
    setFormError(null);
  }, [open, editingProfile, defaultProfileId, existingCount]);

  function handleProviderChange(nextKind: AiProviderKind) {
    setProvider(nextKind);
    const preset = AI_PROVIDER_PRESETS.find((p) => p.kind === nextKind);
    if (preset) {
      setBaseUrl(preset.defaultBaseUrl ?? "");
      if (preset.suggestedModels.length > 0) {
        setModel(preset.suggestedModels[0]);
      }
    }
    setTestResult(null);
  }

  async function handleInlineTest() {
    if (testing) return;
    if (!model.trim()) {
      setFormError("请先填写或选择模型名称。");
      return;
    }
    setTesting(true);
    setFormError(null);
    setTestResult(null);
    try {
      const res = await fetch("/api/settings/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          provider,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          temperature: Number(temperature) || 0,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: { ok: boolean; latencyMs: number; reply?: string; error?: string };
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.result) {
        setFormError(data?.error ?? "测试请求失败。");
        return;
      }
      setTestResult(data.result);
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const res = await fetch("/api/settings/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingProfile?.id,
          name: name.trim(),
          provider,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          temperature: Number(temperature) || 0.3,
          systemPrompt: systemPrompt.trim(),
          enabled: editingProfile?.enabled ?? true,
          setAsDefault,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        settings?: AiSettingsConfig;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.settings) {
        setFormError(data?.error ?? "保存失败。");
        return;
      }
      onSaved(data.settings);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onOpenChange(false);
      }}
      title={editingProfile ? `编辑 AI 助手 · ${editingProfile.name}` : "添加 AI 助手服务"}
      widthClassName="w-[min(38rem,calc(100vw-2rem))]"
      maxHeightClassName="max-h-[88dvh]"
      bodyClassName="px-5 py-3.5 overflow-x-hidden"
      footer={
        <div className="flex items-center justify-end gap-2.5">
          <GlassButton type="button" onClick={() => onOpenChange(false)}>
            取消
          </GlassButton>
          <GlassButton
            type="submit"
            form="ai-profile-form"
            material="tinted"
            className="bg-sky-600 text-white"
            disabled={saving}
          >
            {saving ? "保存中…" : "保存配置"}
          </GlassButton>
        </div>
      }
    >
      <form
        id="ai-profile-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-w-0 flex-col gap-3.5"
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium opacity-75">配置名称 *</span>
            <GlassInput
              className="w-full! min-w-0"
              placeholder="例如：主力 DeepSeek / 本地 Ollama"
              value={name}
              onValueChange={setName}
              clearable={false}
              required
            />
          </label>

          <GlassSelect
            label="服务运营商 *"
            placeholder="选择服务商"
            className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-medium! [&>*:first-child]:opacity-75! [&_[data-glass-host]]:h-10! [&_[data-glass-host]]:text-sm!"
            value={provider}
            options={providerOptions}
            onValueChange={(val) => {
              if (val) handleProviderChange(val as AiProviderKind);
            }}
          />
        </div>

        <p className="-mt-1 text-[11px] opacity-60">{currentPreset.description}</p>

        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-12">
          <label className="flex min-w-0 flex-col gap-1.5 sm:col-span-8">
            <span className="text-xs font-medium opacity-75">
              API Base URL {currentPreset.requiresBaseUrl ? "*" : "（可自定义反代网关）"}
            </span>
            <GlassInput
              className="w-full! min-w-0 font-mono"
              placeholder={currentPreset.defaultBaseUrl || "https://your-gateway.example.com/v1"}
              value={baseUrl}
              onValueChange={setBaseUrl}
              clearable={false}
              required={currentPreset.requiresBaseUrl}
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1.5 sm:col-span-4">
            <span className="text-xs font-medium opacity-75">采样温度 (0~2)</span>
            <GlassInput
              type="number"
              step="0.1"
              min={0}
              max={2}
              className="w-full! min-w-0"
              value={temperature}
              onValueChange={setTemperature}
              clearable={false}
            />
          </label>
        </div>

        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">
            API Key {currentPreset.requiresApiKey ? "*" : "（本地免鉴权可留空）"}
          </span>
          <GlassInput
            className="w-full! min-w-0 font-mono"
            placeholder="sk-..."
            value={apiKey}
            onValueChange={setApiKey}
            clearable={false}
            required={currentPreset.requiresApiKey}
          />
        </label>

        <div className="flex min-w-0 flex-col gap-2 rounded-2xl border border-slate-900/10 bg-white/55 p-3 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
            <label className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="text-xs font-medium opacity-75">模型 ID (Model) *</span>
              <GlassInput
                className="w-full! min-w-0 font-mono"
                placeholder="输入或点击下方常用模型名称"
                value={model}
                onValueChange={setModel}
                clearable={false}
                required
              />
            </label>
            <GlassButton
              type="button"
              size="sm"
              className="h-10! shrink-0 px-4!"
              disabled={testing}
              onClick={() => void handleInlineTest()}
            >
              {testing ? "调用测试中…" : "测试模型响应"}
            </GlassButton>
          </div>

          {currentPreset.suggestedModels.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[11px] opacity-55">常用推荐：</span>
              {currentPreset.suggestedModels.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setModel(m)}
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] transition ${
                    model === m
                      ? "bg-sky-500/20 font-medium text-sky-700 dark:text-sky-300"
                      : "bg-black/[0.05] opacity-75 hover:opacity-100 dark:bg-white/[0.08]"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          ) : null}

          {testResult ? (
            <div
              className={`mt-1 rounded-xl border px-3 py-2 text-xs ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100"
                  : "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200"
              }`}
            >
              {testResult.ok
                ? `测试通过 (${testResult.latencyMs}ms) · 模型回复：${testResult.reply}`
                : `调用失败 (${testResult.latencyMs}ms)：${testResult.error}`}
            </div>
          ) : null}
        </div>

        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-medium opacity-75">附加角色提示词（可选）</span>
          <GlassInput
            className="w-full! min-w-0"
            placeholder="仅对该模型生效的额外指令补充"
            value={systemPrompt}
            onValueChange={setSystemPrompt}
            clearable={false}
          />
        </label>

        <Checkbox
          checked={setAsDefault}
          onChange={(checked) => setSetAsDefault(checked === true)}
          label="设为全站默认 AI 助手"
        />

        {formError ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
          >
            {formError}
          </div>
        ) : null}
      </form>
    </DraggableGlassDialog>
  );
}
