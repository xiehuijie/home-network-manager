import type { PreviewAccessContext } from "../preview/proxy-session";
import { getSshHostRecord } from "../ssh/store";
import { buildLanDirectUrl, buildLanEntryPath, resolveLanServiceUpstream } from "./resolve";
import { listLanServices } from "./registry";
import type { LanServiceRecord, LanServiceView } from "./types";

export type { LanServiceView };

export function buildLanServiceView(record: LanServiceRecord): LanServiceView {
  const hostName = record.hostId ? getSshHostRecord(record.hostId)?.name : undefined;
  const base: LanServiceView = {
    ...record,
    entryPath: buildLanEntryPath(record),
    resolvedHost: null,
    hostDisplay: record.host || "跟随主机端点",
    directUrl: null,
    hostName,
  };

  try {
    const upstream = resolveLanServiceUpstream(record);
    return {
      ...base,
      entryPath: upstream.entryPath,
      resolvedHost: upstream.targetHost,
      hostDisplay: upstream.targetHost,
      directUrl: buildLanDirectUrl(upstream),
      endpointLabel: upstream.endpointLabel,
    };
  } catch (err) {
    return {
      ...base,
      resolveError: err instanceof Error ? err.message : "内网地址解析失败。",
    };
  }
}

export function buildLanProxyApiPayload(access: PreviewAccessContext): {
  ok: true;
  services: LanServiceView[];
  access: PreviewAccessContext;
} {
  return {
    ok: true,
    services: listLanServices().map(buildLanServiceView),
    access,
  };
}
