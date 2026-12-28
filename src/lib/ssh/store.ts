import { randomUUID } from "node:crypto";

import { createJsonStore, type JsonStore } from "../storage/json-store";
import {
  fArray,
  fEnum,
  fNumber,
  fOptional,
  fString,
  looseObject,
  withFallback,
  type Field,
} from "../storage/schema";
import type {
  SshHostCreateInput,
  SshHostPublic,
  SshHostRecord,
  SshHostTelemetry,
  SshHostUpdateInput,
} from "./types";
import {
  dropHostTelemetry,
  getHostTelemetry,
  getHostTelemetrySnapshot,
  sshTelemetryStore,
} from "./telemetry-store";

const hostRecordField: Field<SshHostRecord> = looseObject({
  id: fString({ nonEmpty: true }),
  name: fString({ trim: true }),
  host: fString({ trim: true }),
  port: fNumber({ int: true, min: 1, max: 65535 }),
  username: fString({ trim: true }),
  authType: fEnum(["password", "privateKey"] as const),
  password: fOptional(fString()),
  privateKey: fOptional(fString()),
  passphrase: fOptional(fString()),
  trustedFingerprint: fOptional(fString({ nonEmpty: true })),
  fingerprintPolicy: withFallback(
    fOptional(fEnum(["strict", "tofu"] as const)),
    () => "strict" as const,
  ),
  tags: withFallback(fOptional(fArray(fString())), () => []),
  description: fOptional(fString()),
  createdAt: fString(),
  updatedAt: fString(),
  lastConnectedAt: fOptional(fString()),
});

const hostsStore: JsonStore<SshHostRecord[]> = createJsonStore(
  "ssh-hosts.json",
  fArray(hostRecordField),
);

export function toPublicHost(record: SshHostRecord, telemetry?: SshHostTelemetry): SshHostPublic {
  const { password, passphrase, ...rest } = record;
  return {
    ...rest,
    lastTelemetry: telemetry ?? getHostTelemetry(record.id),
    hasPassword: Boolean(password && password.length > 0),
    hasPrivateKey: Boolean(record.privateKey && record.privateKey.length > 0),
    hasPassphrase: Boolean(passphrase && passphrase.length > 0),
  };
}

export function listSshHostRecords(): SshHostRecord[] {
  return hostsStore.read() ?? [];
}

export function listSshHosts(): SshHostPublic[] {
  const telemetrySnapshot = getHostTelemetrySnapshot();
  return listSshHostRecords().map((record) => toPublicHost(record, telemetrySnapshot[record.id]));
}

export function getSshHostRecord(id: string): SshHostRecord | null {
  return listSshHostRecords().find((item) => item.id === id) ?? null;
}

export function getSshHostPublic(id: string): SshHostPublic | null {
  const record = getSshHostRecord(id);
  return record ? toPublicHost(record) : null;
}

function normalizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) {
    return [];
  }
  return Array.from(
    new Set(
      tags
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 12),
    ),
  );
}

export function normalizeFingerprint(fp: string | undefined): string | undefined {
  const trimmed = fp?.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed;
}

export async function createSshHost(input: SshHostCreateInput): Promise<SshHostPublic> {
  const now = new Date().toISOString();
  const port =
    Number.isInteger(input.port) && (input.port ?? 22) > 0 && (input.port ?? 22) <= 65535
      ? (input.port ?? 22)
      : 22;

  return hostsStore
    .mutate((records) => {
      const record: SshHostRecord = {
        id: randomUUID(),
        name: input.name.trim(),
        host: input.host.trim(),
        port,
        username: input.username.trim(),
        authType: input.authType,
        password: input.authType === "password" ? input.password : undefined,
        privateKey: input.authType === "privateKey" ? input.privateKey : undefined,
        passphrase: input.authType === "privateKey" ? input.passphrase : undefined,
        trustedFingerprint: normalizeFingerprint(input.trustedFingerprint),
        fingerprintPolicy: input.fingerprintPolicy ?? "strict",
        tags: normalizeTags(input.tags),
        description: input.description?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      };
      return [record, ...(records ?? [])];
    })
    .then((records) => toPublicHost(records[0]));
}

export async function updateSshHost(
  id: string,
  patch: SshHostUpdateInput,
): Promise<SshHostPublic | null> {
  let foundIndex = -1;
  let updatedRecord: SshHostRecord | undefined;
  await hostsStore.mutate((records) => {
    const list = records ?? [];
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) {
      return list;
    }
    foundIndex = index;

    const current = list[index];
    const nextAuthType = patch.authType ?? current.authType;
    const nextPort =
      patch.port !== undefined &&
      Number.isInteger(patch.port) &&
      patch.port > 0 &&
      patch.port <= 65535
        ? patch.port
        : current.port;

    updatedRecord = {
      ...current,
      name: patch.name !== undefined ? patch.name.trim() : current.name,
      host: patch.host !== undefined ? patch.host.trim() : current.host,
      port: nextPort,
      username: patch.username !== undefined ? patch.username.trim() : current.username,
      authType: nextAuthType,
      password:
        nextAuthType === "password"
          ? patch.password && patch.password.length > 0
            ? patch.password
            : current.password
          : undefined,
      privateKey:
        nextAuthType === "privateKey"
          ? patch.privateKey && patch.privateKey.length > 0
            ? patch.privateKey
            : current.privateKey
          : undefined,
      passphrase:
        nextAuthType === "privateKey"
          ? patch.passphrase !== undefined
            ? patch.passphrase.length > 0
              ? patch.passphrase
              : current.passphrase
            : current.passphrase
          : undefined,
      trustedFingerprint:
        patch.trustedFingerprint !== undefined
          ? normalizeFingerprint(patch.trustedFingerprint)
          : current.trustedFingerprint,
      fingerprintPolicy: patch.fingerprintPolicy ?? current.fingerprintPolicy,
      tags: patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags,
      description:
        patch.description !== undefined
          ? patch.description.trim() || undefined
          : current.description,
      updatedAt: new Date().toISOString(),
    };

    const next = [...list];
    next[foundIndex] = updatedRecord;
    return next;
  });
  return updatedRecord ? toPublicHost(updatedRecord) : null;
}

export async function setSshHostTrustedFingerprint(
  id: string,
  fingerprint: string | undefined,
): Promise<SshHostPublic | null> {
  return updateSshHost(id, {
    trustedFingerprint: fingerprint ?? "",
  });
}

export async function touchSshHostConnectedAt(id: string): Promise<void> {
  await hostsStore.mutate((records) => {
    const list = records ?? [];
    const index = list.findIndex((item) => item.id === id);
    if (index === -1) {
      return list;
    }
    const next = [...list];
    next[index] = {
      ...list[index],
      lastConnectedAt: new Date().toISOString(),
    };
    return next;
  });
}

export async function deleteSshHost(id: string): Promise<boolean> {
  let removed = false;
  await hostsStore.mutate((records) => {
    const list = records ?? [];
    const next = list.filter((item) => item.id !== id);
    removed = next.length !== list.length;
    return next;
  });
  if (removed) {
    await dropHostTelemetry(id);
  }
  return removed;
}

type LegacyHostRecordWithTelemetry = SshHostRecord & { lastTelemetry?: SshHostTelemetry };

/**
 * 一次性迁移：旧版本把遥测快照写在 ssh-hosts.json 的主机记录里。
 * 启动时把残留快照搬到 ssh-telemetry.json，并从主机表剥离，之后轮询不再重写凭据文件。
 */
export async function migrateLegacySshTelemetry(): Promise<void> {
  const records = (hostsStore.read() ?? []) as LegacyHostRecordWithTelemetry[];
  const withLegacy = records.filter((record) => record.lastTelemetry);
  if (withLegacy.length === 0) {
    return;
  }

  await sshTelemetryStore.mutate((current) => {
    const next = current ?? {};
    for (const record of withLegacy) {
      if (!(record.id in next)) {
        next[record.id] = record.lastTelemetry!;
      }
    }
    return next;
  });

  await hostsStore.mutate((list) =>
    (list ?? []).map((item) => {
      const { lastTelemetry: _legacy, ...rest } = item as LegacyHostRecordWithTelemetry;
      return rest;
    }),
  );
}
