import { randomUUID } from "node:crypto";

import { normalizeInitialPath } from "../preview/proxy-session";
import { getSshHostRecord } from "../ssh/store";
import {
  isLanServiceHost,
  normalizeLanServiceQuery,
  readLanProxyState,
  writeLanProxyState,
} from "./store";
import {
  MAX_LAN_SERVICES,
  type LanServiceAutoUpsertInput,
  type LanServiceRecord,
  type LanServiceUpsertInput,
} from "./types";

type ValidatedFields = {
  name: string;
  description?: string;
  hostId?: string;
  host?: string;
  port: number;
  scheme: "http" | "https";
  initialPath: string;
  query?: string;
};

/** 写入前的强校验：所有失败都以中文消息抛出，由 API 层转成 400。 */
function validateFields(input: LanServiceUpsertInput | LanServiceAutoUpsertInput): ValidatedFields {
  const name = (input.name ?? "").trim().slice(0, 80);
  if (!name) throw new Error("服务名称不能为空。");

  const port = Math.trunc(Number(input.port));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("服务端口必须在 1 ~ 65535 之间。");
  }

  const host = (input.host ?? "").replace(/^\[|\]$/g, "").trim();
  if (host && !isLanServiceHost(host)) {
    throw new Error("请填写有效的内网地址（IP 或域名），不要包含协议、端口、路径或用户名。");
  }

  const hostId = input.hostId?.trim() || "";
  if (hostId && !getSshHostRecord(hostId)) throw new Error("未找到对应的 SSH 主机记录。");
  if (!host && !hostId) {
    throw new Error("请填写内网地址，或关联一台主机以自动推导地址。");
  }

  const rawInitialPath = input.initialPath ?? "";
  if (/#|\s/.test(rawInitialPath.trim())) {
    throw new Error("初始路径不能包含 # 或空格。");
  }

  const fields: ValidatedFields = {
    name,
    description: input.description?.trim().slice(0, 200) || undefined,
    hostId: hostId || undefined,
    host: host || undefined,
    port,
    scheme: input.scheme === "https" ? "https" : "http",
    initialPath: normalizeInitialPath(rawInitialPath),
  };
  // 查询参数只由自动注册的代码写入，不接受界面输入；
  // 手动入参里干脆不带这个键，避免编辑时把自动注册写入的参数一并抹掉。
  if ("originKey" in input) {
    fields.query = normalizeLanServiceQuery((input as LanServiceAutoUpsertInput).query);
  }
  return fields;
}

export function listLanServices(): LanServiceRecord[] {
  return readLanProxyState().services;
}

export function getLanService(id: string): LanServiceRecord | null {
  const target = id.trim();
  return listLanServices().find((record) => record.id === target) ?? null;
}

export function findLanServiceByOriginKey(originKey: string): LanServiceRecord | null {
  const target = originKey.trim();
  if (!target) return null;
  return listLanServices().find((record) => record.originKey === target) ?? null;
}

/** 手动新增或编辑。编辑自动注册记录时标记为「已定制」，后续扫描不再覆盖。 */
export function upsertManualLanService(input: LanServiceUpsertInput): LanServiceRecord {
  const fields = validateFields(input);
  const state = readLanProxyState();
  const now = new Date().toISOString();
  const id = input.id?.trim();

  if (id) {
    const existing = state.services.find((record) => record.id === id);
    if (!existing) throw new Error("未找到要编辑的内网服务记录。");
    Object.assign(existing, fields, {
      updatedAt: now,
      customized: existing.source === "auto" ? true : existing.customized,
    });
    writeLanProxyState(state);
    return existing;
  }

  if (state.services.length >= MAX_LAN_SERVICES) {
    throw new Error(`内网服务数量已达上限（${MAX_LAN_SERVICES} 条）。`);
  }
  const created: LanServiceRecord = {
    id: randomUUID(),
    ...fields,
    source: "manual",
    proxyEnabled: input.proxyEnabled !== false,
    createdAt: now,
    updatedAt: now,
  };
  state.services.unshift(created);
  writeLanProxyState(state);
  return created;
}

/**
 * 模块自动注册（幂等）：按 `originKey` 命中已有记录时保留标识与用户的停用选择，
 * 未标记「已定制」的记录则同步最新的探测值。
 */
export function upsertAutoLanService(input: LanServiceAutoUpsertInput): LanServiceRecord {
  const originKey = input.originKey.trim();
  if (!originKey) throw new Error("自动注册必须提供来源标识。");

  const fields = validateFields(input);
  const state = readLanProxyState();
  const now = new Date().toISOString();
  const existing = state.services.find((record) => record.originKey === originKey);

  if (existing) {
    if (!existing.customized) {
      Object.assign(existing, fields);
    }
    existing.lastSeenAt = now;
    existing.updatedAt = now;
    writeLanProxyState(state);
    return existing;
  }

  if (state.services.length >= MAX_LAN_SERVICES) {
    throw new Error(`内网服务数量已达上限（${MAX_LAN_SERVICES} 条）。`);
  }
  const created: LanServiceRecord = {
    id: randomUUID(),
    ...fields,
    source: "auto",
    originKey,
    proxyEnabled: true,
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now,
  };
  state.services.unshift(created);
  writeLanProxyState(state);
  return created;
}

export function deleteLanService(id: string): boolean {
  const state = readLanProxyState();
  const next = state.services.filter((record) => record.id !== id.trim());
  if (next.length === state.services.length) return false;
  writeLanProxyState({ ...state, services: next });
  return true;
}

/** 仅切换代理开关：自动注册记录不会被后续扫描覆盖回启用状态。 */
export function setLanServiceProxyEnabled(id: string, enabled: boolean): LanServiceRecord | null {
  const state = readLanProxyState();
  const existing = state.services.find((record) => record.id === id.trim());
  if (!existing) return null;
  existing.proxyEnabled = enabled;
  existing.updatedAt = new Date().toISOString();
  writeLanProxyState(state);
  return existing;
}

/**
 * 软件扫描后清理：删除该主机上已不再被探测到、且用户未定制过的自动注册记录。
 */
export function pruneAutoLanServicesForHost(hostId: string, presentOriginKeys: string[]): number {
  const state = readLanProxyState();
  const present = new Set(presentOriginKeys);
  const next = state.services.filter(
    (record) =>
      !(
        record.source === "auto" &&
        record.hostId === hostId &&
        !record.customized &&
        (!record.originKey || !present.has(record.originKey))
      ),
  );
  const removed = state.services.length - next.length;
  if (removed > 0) writeLanProxyState({ ...state, services: next });
  return removed;
}

/**
 * SSH 主机被删除：只清掉那些「地址靠该主机推导」的记录。
 * 自带内网地址的记录与主机无关，保留但解除关联。
 */
export function pruneLanServicesForHost(hostId: string): number {
  const state = readLanProxyState();
  const services: LanServiceRecord[] = [];
  let touched = false;

  for (const record of state.services) {
    if (record.hostId !== hostId) {
      services.push(record);
      continue;
    }
    touched = true;
    // 自带内网地址的记录与主机无关，解除关联后保留；仅靠主机推导地址的记录删除
    if (record.host) {
      record.hostId = undefined;
      record.updatedAt = new Date().toISOString();
      services.push(record);
    }
  }

  const removed = state.services.length - services.length;
  if (touched) writeLanProxyState({ ...state, services });
  return removed;
}
