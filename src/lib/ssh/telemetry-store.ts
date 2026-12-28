import { createJsonStore } from "../storage/json-store";
import {
  fArray,
  fNumber,
  fOptional,
  fSane,
  fString,
  looseObject,
  withFallback,
  type Field,
} from "../storage/schema";
import type { SshHostTelemetry } from "./types";

const telemetryField: Field<SshHostTelemetry> = looseObject({
  osVersion: fSane(fString({ maxLength: 200 })),
  kernel: fSane(fString({ maxLength: 200 })),
  uptimeSeconds: fSane(fNumber({ min: 0 })),
  ipAddresses: withFallback(fOptional(fArray(fString())), () => []),
  nicCount: fSane(fNumber({ int: true, min: 0 })),
  memoryTotalMb: fSane(fNumber({ min: 0 })),
  memoryUsedMb: fSane(fNumber({ min: 0 })),
  diskTotalGb: fSane(fNumber({ min: 0 })),
  diskUsedGb: fSane(fNumber({ min: 0 })),
  loadAvg1m: fSane(fString({ maxLength: 32 })),
  collectedAt: fString(),
});

/** 顶层为 hostId -> 最近一次成功采集的遥测快照 */
const telemetryDocField: Field<Record<string, SshHostTelemetry>> = {
  parse: (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("schema: expected record object");
    }
    const out: Record<string, SshHostTelemetry> = {};
    for (const [hostId, entry] of Object.entries(raw as Record<string, unknown>)) {
      try {
        out[hostId] = telemetryField.parse(entry);
      } catch {
        /* 跳过非法条目 */
      }
    }
    return out;
  },
};

/**
 * 主机遥测快照独立存储（ssh-telemetry.json），与主机凭据分文件：
 * monitor 每 60s 轮询只重写这份轻量文件，不再触发含凭据的整表重写（写放大），
 * 也避免遥测写与主机编辑交错导致丢更新（同文件写走互斥锁串行）。
 */
export const sshTelemetryStore = createJsonStore("ssh-telemetry.json", telemetryDocField);

export function getHostTelemetry(hostId: string): SshHostTelemetry | undefined {
  return sshTelemetryStore.read()?.[hostId];
}

export function getHostTelemetrySnapshot(): Record<string, SshHostTelemetry> {
  return sshTelemetryStore.read() ?? {};
}

/** 异步落盘一次遥测快照（锁内读改写，仅触碰遥测文件） */
export async function saveSshHostTelemetry(
  hostId: string,
  telemetry: SshHostTelemetry,
): Promise<void> {
  await sshTelemetryStore.mutate((current) => {
    const next = current ?? {};
    return { ...next, [hostId]: telemetry };
  });
}

/** 主机删除时清理其遥测快照 */
export async function dropHostTelemetry(hostId: string): Promise<void> {
  await sshTelemetryStore.mutate((current) => {
    const next = current ?? {};
    if (!(hostId in next)) {
      return next;
    }
    const withoutHost = { ...next };
    delete withoutHost[hostId];
    return withoutHost;
  });
}
