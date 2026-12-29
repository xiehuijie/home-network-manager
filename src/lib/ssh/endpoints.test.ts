import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { Server, type Connection } from "ssh2";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { connectSshHost } from "./client";
import {
  formatEndpointHostPort,
  normalizeEndpointHost,
  normalizeSshEndpoints,
  orderSshEndpoints,
  selectServiceEndpoint,
} from "./endpoints";
import {
  createSshHost,
  getSshHostRecord,
  promoteSshHostTofuAfterConnect,
  updateSshHost,
} from "./store";
import type { SshHostEndpoint, SshHostRecord } from "./types";

describe("SSH endpoint model", () => {
  it("normalizes IPv6 brackets and keeps service ports independent from SSH ports", () => {
    expect(normalizeEndpointHost("[fd00::10]")).toBe("fd00::10");
    expect(formatEndpointHostPort("fd00::10", 2222)).toBe("[fd00::10]:2222");
    expect(() => normalizeEndpointHost("http://192.168.1.1")).toThrow();
    expect(() => normalizeEndpointHost("root@192.168.1.1")).toThrow();
  });

  it("validates duplicates, scope and disabled entries", () => {
    const endpoints = normalizeSshEndpoints([
      { host: "192.168.1.1", port: 22 },
      { host: "home.example.com", port: 22, scope: "public" },
    ]);
    expect(endpoints.map((endpoint) => endpoint.scope)).toEqual(["lan", "public"]);
    expect(() =>
      normalizeSshEndpoints([
        { host: "192.168.1.1", port: 22 },
        { host: "192.168.1.1", port: 22 },
      ]),
    ).toThrow(/重复/);
    expect(() => normalizeSshEndpoints([{ host: "192.168.1.1", enabled: false }])).toThrow(/启用/);
  });

  it("tries the most recent endpoint first, then preserves user order", () => {
    const endpoints: SshHostEndpoint[] = [
      { id: "lan", label: "LAN", host: "192.168.1.1", port: 22, scope: "lan", enabled: true },
      {
        id: "v6",
        label: "IPv6",
        host: "fd00::1",
        port: 22,
        scope: "lan",
        enabled: true,
        lastConnectedAt: "2026-12-29T01:00:00.000Z",
      },
      {
        id: "ddns",
        label: "DDNS",
        host: "home.example.com",
        port: 2222,
        scope: "public",
        enabled: true,
      },
    ];
    expect(orderSshEndpoints(endpoints).map((endpoint) => endpoint.id)).toEqual([
      "v6",
      "lan",
      "ddns",
    ]);
  });

  it("does not fall back from a LAN-only service to a public endpoint", () => {
    const endpoints: SshHostEndpoint[] = [
      {
        id: "ddns",
        label: "DDNS",
        host: "home.example.com",
        port: 22,
        scope: "public",
        enabled: true,
      },
      { id: "lan", label: "LAN", host: "192.168.1.10", port: 22, scope: "lan", enabled: true },
    ];
    expect(selectServiceEndpoint(endpoints)?.id).toBe("lan");
    expect(selectServiceEndpoint(endpoints, { scope: "public" })?.id).toBe("ddns");
    expect(selectServiceEndpoint(endpoints, { endpointId: "missing" })).toBeUndefined();
  });
});

describe("SSH host storage with endpoints", () => {
  let tempDir: string;
  const originalDataDir = process.env.DATA_DIR;
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-endpoint-store-"));
    process.env.DATA_DIR = tempDir;
  });
  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  it("migrates a legacy host on read and preserves stable endpoint ids", () => {
    writeFileSync(
      join(tempDir, "ssh-hosts.json"),
      JSON.stringify([
        {
          id: "old-host",
          name: "Router",
          host: "192.168.1.1",
          port: 2222,
          username: "root",
          authType: "password",
          password: "secret",
          fingerprintPolicy: "strict",
          tags: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ]),
    );
    const migrated = getSshHostRecord("old-host");
    expect(migrated?.endpoints).toEqual([
      expect.objectContaining({
        id: "legacy-old-host",
        host: "192.168.1.1",
        port: 2222,
        scope: "lan",
      }),
    ]);
    expect(migrated?.endpoints[0].id).toBe(getSshHostRecord("old-host")?.endpoints[0].id);
  });

  it("changes only one endpoint for legacy updates and preserves others with an endpoint update", () => {
    const created = createSshHost({
      name: "Host",
      endpoints: [
        { label: "LAN", host: "192.168.1.5", port: 22 },
        { label: "DDNS", host: "host.example.com", port: 2200, scope: "public" },
      ],
      username: "root",
      authType: "password",
      password: "secret",
    });
    const ddnsId = created.endpoints[1].id;
    updateSshHost(created.id, { host: "192.168.1.6" });
    let record = getSshHostRecord(created.id);
    expect(record?.endpoints.map((endpoint) => endpoint.host)).toEqual([
      "192.168.1.6",
      "host.example.com",
    ]);
    expect(record?.endpoints[1].id).toBe(ddnsId);

    updateSshHost(created.id, {
      endpoints: record!.endpoints.map((endpoint) =>
        endpoint.id === ddnsId ? { ...endpoint, port: 22 } : endpoint,
      ),
    });
    record = getSshHostRecord(created.id);
    expect(record?.endpoints.map((endpoint) => endpoint.port)).toEqual([22, 22]);
    expect(record?.endpoints[0].host).toBe("192.168.1.6");
  });

  it("promotes TOFU to strict after connect and never overwrites a different fingerprint", () => {
    const created = createSshHost({
      name: "Host",
      host: "192.168.1.5",
      username: "root",
      authType: "password",
      password: "secret",
      fingerprintPolicy: "tofu",
    });
    expect(created.trustedFingerprint).toBeUndefined();
    expect(promoteSshHostTofuAfterConnect(created.id, "SHA256:first")).toBe("SHA256:first");
    expect(getSshHostRecord(created.id)).toMatchObject({
      trustedFingerprint: "SHA256:first",
      fingerprintPolicy: "strict",
    });
    expect(promoteSshHostTofuAfterConnect(created.id, "SHA256:second")).toBe("SHA256:first");
    expect(getSshHostRecord(created.id)?.trustedFingerprint).toBe("SHA256:first");
  });
});

describe("SSH connection across endpoints", () => {
  const servers: Server[] = [];
  const clients: Connection[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) client.end();
    await Promise.all(
      servers
        .splice(0)
        .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  });

  function hostKey() {
    // ssh2 的 Server 直接支持 RSA PEM；OpenSSH 新格式的 ed25519 需要额外转换。
    return generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    }).privateKey;
  }

  async function startServer(key: string): Promise<{ port: number; fingerprint: string }> {
    let fingerprint = "";
    const server = new Server({ hostKeys: [key] }, (client) => {
      clients.push(client);
      // 指纹被拒绝时客户端会主动中断密钥交换，测试服务器不应因此抛未处理错误。
      client.on("error", () => {});
      client.on("authentication", (ctx) => {
        if (ctx.method === "password" && ctx.password === "secret") ctx.accept();
        else ctx.reject();
      });
      client.on("session", (accept) => accept());
    });
    server.on("error", () => {});
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    // 用只读探测获取该服务真实的主机密钥指纹，避免从 PEM 猜测 SSH wire 编码。
    const probe = await connectSshHost(
      {
        id: "probe",
        name: "probe",
        endpoints: [
          { id: "probe", label: "probe", host: "127.0.0.1", port, scope: "lan", enabled: true },
        ],
        username: "root",
        authType: "password",
        password: "secret",
        fingerprintPolicy: "strict",
        trustedFingerprint: `SHA256:${"A".repeat(43)}`,
        tags: [],
        createdAt: "",
        updatedAt: "",
      },
      { allowUntrustedForProbe: true },
    );
    fingerprint = probe.fingerprint;
    probe.client.end();
    return { port, fingerprint };
  }

  function record(endpoints: SshHostEndpoint[], fingerprint: string): SshHostRecord {
    return {
      id: "connection-test-host",
      name: "Test",
      endpoints,
      username: "root",
      authType: "password",
      password: "secret",
      fingerprintPolicy: "strict",
      trustedFingerprint: fingerprint,
      tags: [],
      createdAt: "",
      updatedAt: "",
    };
  }

  it("falls through an unreachable endpoint and verifies the working endpoint", async () => {
    const key = hostKey();
    const server = await startServer(key);
    const unreachable = await startServer(key);
    await new Promise<void>((resolve) => servers.at(-1)!.close(() => resolve()));
    servers.pop();
    const recordValue = record(
      [
        {
          id: "down",
          label: "Down",
          host: "127.0.0.1",
          port: unreachable.port,
          scope: "lan",
          enabled: true,
        },
        {
          id: "up",
          label: "Up",
          host: "127.0.0.1",
          port: server.port,
          scope: "lan",
          enabled: true,
        },
      ],
      server.fingerprint,
    );
    const established = await connectSshHost(recordValue);
    expect(established.endpoint.id).toBe("up");
    expect(established.attempts[0]).toMatchObject({ endpointId: "down", ok: false });
    established.client.end();
  });

  it("rejects a mismatching endpoint without replacing trust and still uses a matching one", async () => {
    const right = await startServer(hostKey());
    const wrong = await startServer(hostKey());
    const recordValue = record(
      [
        {
          id: "wrong",
          label: "Wrong device",
          host: "127.0.0.1",
          port: wrong.port,
          scope: "lan",
          enabled: true,
        },
        {
          id: "right",
          label: "Real host",
          host: "127.0.0.1",
          port: right.port,
          scope: "lan",
          enabled: true,
        },
      ],
      right.fingerprint,
    );
    const established = await connectSshHost(recordValue);
    expect(established.endpoint.id).toBe("right");
    expect(established.attempts[0]).toMatchObject({ endpointId: "wrong", kind: "fingerprint" });
    established.client.end();
  });

  it("reports a security failure, not just offline, when every reachable endpoint has the wrong key", async () => {
    const right = await startServer(hostKey());
    const wrong = await startServer(hostKey());
    const recordValue = record(
      [
        {
          id: "wrong",
          label: "Wrong",
          host: "127.0.0.1",
          port: wrong.port,
          scope: "lan",
          enabled: true,
        },
      ],
      right.fingerprint,
    );
    const error = await connectSshHost(recordValue).catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      code: "FINGERPRINT_MISMATCH",
      attempts: [expect.objectContaining({ kind: "fingerprint" })],
    });
  });
});
