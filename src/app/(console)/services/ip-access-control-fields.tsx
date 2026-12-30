"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useState } from "react";

import { isValidIpOrCidr } from "@/lib/net/ip";
import { LAN_ONLY_CIDRS } from "@/lib/services/access-control";
import type { IpAccessControl, IpAccessMode } from "@/lib/services/types";

const MODE_OPTIONS: Array<{ value: IpAccessMode; label: string }> = [
  { value: "off", label: "不限（任意来源）" },
  { value: "lan-only", label: "仅内网（私有网段）" },
  { value: "allowlist", label: "自定义白名单" },
  { value: "denylist", label: "黑名单（拒绝指定）" },
];

function RuleRow({
  rule,
  onChange,
  onRemove,
}: {
  rule: string;
  onChange: (value: string) => void;
  onRemove: () => void;
}) {
  const [touched, setTouched] = useState(false);
  const invalid = touched && rule.trim() !== "" && !isValidIpOrCidr(rule);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex items-center gap-2">
        <GlassInput
          size="sm"
          clearable={false}
          className="w-full!"
          value={rule}
          onValueChange={onChange}
          onBlur={() => setTouched(true)}
          placeholder="IP 或 CIDR，如 192.168.10.0/24"
        />
        <GlassButton
          size="sm"
          className="shrink-0 text-rose-600 dark:text-rose-400"
          onClick={onRemove}
        >
          删除
        </GlassButton>
      </div>
      {invalid ? (
        <span className="text-[11px] text-rose-600 dark:text-rose-400">IP/CIDR 格式无效</span>
      ) : null}
    </div>
  );
}

export function IpAccessControlFields({
  value,
  onChange,
  extraHint,
}: {
  value: IpAccessControl;
  onChange: (next: IpAccessControl) => void;
  extraHint?: string;
}) {
  const isListMode = value.mode === "allowlist" || value.mode === "denylist";

  const setMode = (mode: IpAccessMode) => {
    onChange({ mode, rules: mode === "allowlist" || mode === "denylist" ? value.rules : [] });
  };
  const setRule = (index: number, text: string) => {
    onChange({ ...value, rules: value.rules.map((r, i) => (i === index ? text : r)) });
  };
  const removeRule = (index: number) => {
    onChange({ ...value, rules: value.rules.filter((_, i) => i !== index) });
  };
  const addRule = () => {
    onChange({ ...value, rules: [...value.rules, ""] });
  };

  return (
    <div className="space-y-2.5 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 dark:border-white/10 dark:bg-white/[0.04]">
      <GlassSelect
        label="IP 访问控制"
        value={value.mode}
        onValueChange={(v) => setMode((v ?? "off") as IpAccessMode)}
        options={MODE_OPTIONS}
        className="w-full! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:text-xs!"
      />

      {value.mode === "lan-only" ? (
        <p className="text-[11px] leading-relaxed opacity-60">
          仅放行私有网段：{LAN_ONLY_CIDRS.join("、")}
        </p>
      ) : null}

      {isListMode ? (
        <div className="space-y-2">
          {value.rules.map((rule, index) => (
            <RuleRow
              key={index}
              rule={rule}
              onChange={(text) => setRule(index, text)}
              onRemove={() => removeRule(index)}
            />
          ))}
          <GlassButton size="sm" onClick={addRule}>
            添加条目
          </GlassButton>
          <p className="text-[11px] leading-relaxed opacity-60">
            {value.mode === "allowlist"
              ? "仅放行列表中的 IP/CIDR，其余来源返回 403 禁止访问。"
              : "拒绝列表中的 IP/CIDR，其余来源放行。"}
          </p>
        </div>
      ) : null}

      <p className="text-[11px] leading-relaxed opacity-60">
        判定基于直连客户端 IP；若网关前还有 CDN/负载均衡，可能按代理 IP 误判。
        {extraHint ? ` ${extraHint}` : ""}
      </p>
    </div>
  );
}
