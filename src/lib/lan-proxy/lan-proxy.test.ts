import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createSshHost } from "../ssh/store";
import type { SoftwareStatusSnapshot } from "../software/types";
import {
  buildLanDirectUrl,
  buildLanEntryPath,
  resolveLanServiceUpstream,
  upstreamPolicyFromBindHost,
} from "./resolve";
import {
  findLanServiceByOriginKey,
  listLanServices,
  pruneAutoLanServicesForHost,
  pruneLanServicesForHost,
  upsertAutoLanService,
  upsertManualLanService,
} from "./registry";
import { normalizeLanServiceQuery, normalizeLanServiceRecord, readLanProxyState } from "./store";
import { syncLanServicesFromSoftwareSnapshots } from "./auto-register";
import type { LanServiceCategory, LanServiceRecord } from "./types";

let prevDataDir: string | undefined;
let tempDir = "";

beforeEach(() => {
  prevDataDir = process.env.DATA_DIR;
  tempDir = mkdtempSync(join(tmpdir(), "hnc-lan-proxy-"));
  process.env.DATA_DIR = tempDir;
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  if (prevDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prevDataDir;
});

function makeHost(endpoints: Array<{ host: string; scope: "lan" | "public"; enabled?: boolean }>) {
  return createSshHost({
    name: `测试主机-${endpoints.length}`,
    username: "root",
    authType: "password",
    password: "p",
    endpoints: endpoints.map((item, index) => ({
      host: item.host,
      port: 22,
      scope: item.scope,
      enabled: item.enabled !== false,
      label: `入口-${index}`,
    })),
  });
}

describe("上游策略由真实绑定地址推导", () => {
  it("全网卡与空值归为首个有效连接端点", () => {
    expect(upstreamPolicyFromBindHost(undefined)).toBe("endpoint");
    expect(upstreamPolicyFromBindHost("")).toBe("endpoint");
    expect(upstreamPolicyFromBindHost("0.0.0.0")).toBe("endpoint");
    expect(upstreamPolicyFromBindHost("*")).toBe("endpoint");
    expect(upstreamPolicyFromBindHost("::")).toBe("endpoint");
  });

  it("回环写法归为 loopback，具体地址归为 custom", () => {
    expect(upstreamPolicyFromBindHost("127.0.0.1")).toBe("loopback");
    expect(upstreamPolicyFromBindHost("localhost")).toBe("loopback");
    expect(upstreamPolicyFromBindHost("::1")).toBe("loopback");
    expect(upstreamPolicyFromBindHost("192.168.10.20")).toBe("custom");
  });
});

describe("入口路径与查询参数", () => {
  it("无参数、有参数与路径自带参数三种组合", () => {
    expect(buildLanEntryPath({ initialPath: "/", query: undefined })).toBe("/");
    expect(buildLanEntryPath({ initialPath: "/ui", query: "pwd=a12" })).toBe("/ui?pwd=a12");
    expect(buildLanEntryPath({ initialPath: "/?tab=1", query: "pwd=a12" })).toBe("/?tab=1&pwd=a12");
  });

  it("拒绝 # 、空格与控制字符，避免污染 Location 响应头", () => {
    expect(normalizeLanServiceQuery("?pwd=a&lang=zh")).toBe("pwd=a&lang=zh");
    expect(normalizeLanServiceQuery("pwd=a#frag")).toBeUndefined();
    expect(normalizeLanServiceQuery("pwd= a")).toBeUndefined();
    expect(normalizeLanServiceQuery("pwd=a\r\nSet-Cookie: x=1")).toBeUndefined();
  });

  it("已编码参数原样保留，不做二次编码", () => {
    expect(normalizeLanServiceQuery("pwd=a%20b")).toBe("pwd=a%20b");
  });

  it("初始路径含 # 或控制字符时抛错，与查询参数同一套防护", () => {
    expect(() => buildLanEntryPath({ initialPath: "/ui#frag", query: undefined })).toThrow();
    expect(() =>
      buildLanEntryPath({ initialPath: "/\r\nSet-Cookie: x=1", query: undefined }),
    ).toThrow();
    expect(buildLanEntryPath({ initialPath: "/ui?tab=1", query: undefined })).toBe("/ui?tab=1");
  });
});

describe("normalize 字段白名单", () => {
  it("丢弃未声明字段并保留声明字段", () => {
    const record = normalizeLanServiceRecord({
      id: "s1",
      name: "路由器后台",
      accessMode: "direct",
      upstreamHostPolicy: "custom",
      customHost: "192.168.1.1",
      port: 80,
      initialPath: "cgi-bin/status",
      query: "pwd=abc",
      isAdmin: true,
      arbitraryPayload: { nested: 1 },
    });
    expect(record).not.toBeNull();
    expect(Object.keys(record ?? {})).not.toContain("isAdmin");
    expect(Object.keys(record ?? {})).not.toContain("arbitraryPayload");
    expect(record?.initialPath).toBe("/cgi-bin/status");
    expect(record?.query).toBe("pwd=abc");
  });

  it("端口越界、SSH 模式缺主机、custom 缺地址都整条丢弃", () => {
    expect(
      normalizeLanServiceRecord({
        id: "a",
        name: "x",
        accessMode: "direct",
        upstreamHostPolicy: "custom",
        customHost: "10.0.0.1",
        port: 70000,
      }),
    ).toBeNull();
    expect(
      normalizeLanServiceRecord({
        id: "b",
        name: "x",
        accessMode: "ssh",
        upstreamHostPolicy: "loopback",
        port: 80,
      }),
    ).toBeNull();
    expect(
      normalizeLanServiceRecord({
        id: "c",
        name: "x",
        accessMode: "direct",
        upstreamHostPolicy: "custom",
        customHost: "http://evil/p",
        port: 80,
      }),
    ).toBeNull();
  });

  it("初始路径含 # 或控制字符时整条丢弃，读取归一化不抛异常", () => {
    expect(
      normalizeLanServiceRecord({
        id: "d",
        name: "x",
        accessMode: "direct",
        upstreamHostPolicy: "custom",
        customHost: "10.0.0.1",
        port: 80,
        initialPath: "/\r\nSet-Cookie: x=1",
      }),
    ).toBeNull();
    expect(
      normalizeLanServiceRecord({
        id: "e",
        name: "x",
        accessMode: "direct",
        upstreamHostPolicy: "custom",
        customHost: "10.0.0.1",
        port: 80,
        initialPath: "/ui#frag",
      }),
    ).toBeNull();
  });
});

describe("上游解析", () => {
  it("loopback 与 custom 策略不查询端点表", () => {
    const base = {
      id: "s",
      name: "svc",
      source: "manual" as const,
      scheme: "http" as const,
      initialPath: "/",
      proxyEnabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(
      resolveLanServiceUpstream({
        ...base,
        accessMode: "ssh",
        upstreamHostPolicy: "loopback",
        port: 9090,
      }).targetHost,
    ).toBe("127.0.0.1");
    expect(
      resolveLanServiceUpstream({
        ...base,
        accessMode: "direct",
        upstreamHostPolicy: "custom",
        customHost: "192.168.1.1",
        port: 80,
      }).targetHost,
    ).toBe("192.168.1.1");
  });

  it("endpoint 策略优先局域网入口，即使公网入口排在前面", () => {
    const host = makeHost([
      { host: "203.0.113.9", scope: "public" },
      { host: "192.168.10.20", scope: "lan" },
    ]);
    expect(
      resolveLanServiceUpstream({
        id: "s",
        name: "DDNS",
        source: "auto",
        accessMode: "ssh",
        hostId: host.id,
        upstreamHostPolicy: "endpoint",
        port: 9876,
        scheme: "http",
        initialPath: "/",
        proxyEnabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }).targetHost,
    ).toBe("192.168.10.20");
  });

  it("隧道模式没有局域网入口时退回回环而不是公网域名", () => {
    const host = makeHost([{ host: "home.example.net", scope: "public" }]);
    const resolved = resolveLanServiceUpstream({
      id: "s",
      name: "svc",
      source: "auto",
      accessMode: "ssh",
      hostId: host.id,
      upstreamHostPolicy: "endpoint",
      port: 80,
      scheme: "http",
      initialPath: "/",
      proxyEnabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(resolved.targetHost).toBe("127.0.0.1");
  });

  it("直连模式没有局域网入口时使用可用端点地址", () => {
    const host = makeHost([{ host: "home.example.net", scope: "public" }]);
    expect(
      resolveLanServiceUpstream({
        id: "s2",
        name: "svc",
        source: "auto",
        accessMode: "direct",
        hostId: host.id,
        upstreamHostPolicy: "endpoint",
        port: 80,
        scheme: "http",
        initialPath: "/",
        proxyEnabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }).targetHost,
    ).toBe("home.example.net");
  });

  it("关联主机不存在时抛出中文错误", () => {
    expect(() =>
      resolveLanServiceUpstream({
        id: "s3",
        name: "孤儿服务",
        source: "auto",
        accessMode: "ssh",
        hostId: "missing-host",
        upstreamHostPolicy: "endpoint",
        port: 80,
        scheme: "http",
        initialPath: "/",
        proxyEnabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toThrow(/SSH 主机已不存在/);
  });
});

describe("内网直连地址拼接", () => {
  const base = {
    accessMode: "direct" as const,
    scheme: "http" as const,
    entryPath: "/",
  };

  it("默认端口省略", () => {
    expect(buildLanDirectUrl({ ...base, targetHost: "192.168.1.1", port: 80 })).toBe(
      "http://192.168.1.1/",
    );
    expect(buildLanDirectUrl({ ...base, targetHost: "192.168.1.1", port: 8080 })).toBe(
      "http://192.168.1.1:8080/",
    );
  });

  it("裸 IPv6 加方括号", () => {
    expect(buildLanDirectUrl({ ...base, targetHost: "fe80::1", port: 9090 })).toBe(
      "http://[fe80::1]:9090/",
    );
  });
});

describe("注册表写入与自动注册", () => {
  const manualInput = {
    name: "路由器管理后台",
    accessMode: "direct" as const,
    upstreamHostPolicy: "custom" as const,
    customHost: "192.168.1.1",
    port: 80,
    query: "pwd=secret",
  };

  it("手动新增后按 id 可查回，并合成入口路径", () => {
    const created = upsertManualLanService(manualInput);
    expect(created.id).toBeTruthy();
    expect(listLanServices()).toHaveLength(1);
    expect(resolveLanServiceUpstream(created).entryPath).toBe("/?pwd=secret");
  });

  it("查询参数含非法字符时拒绝保存", () => {
    expect(() => upsertManualLanService({ ...manualInput, query: "pwd=a b" })).toThrow(/查询参数/);
  });

  it("初始路径含 # 或控制字符时拒绝保存", () => {
    expect(() => upsertManualLanService({ ...manualInput, initialPath: "/ui#frag" })).toThrow(
      /初始路径/,
    );
    expect(() =>
      upsertManualLanService({ ...manualInput, initialPath: "/\r\nX-Injected: 1" }),
    ).toThrow(/初始路径/);
  });

  it("未声明的服务类别被丢弃而不是写盘后静默消失", () => {
    const created = upsertManualLanService({
      ...manualInput,
      category: "not-a-category" as LanServiceCategory,
    });
    expect(created.category).toBeUndefined();
    expect(listLanServices()[0]?.category).toBeUndefined();
    expect(upsertManualLanService({ ...manualInput, category: "router" }).category).toBe("router");
  });

  it("直连模式拒绝回环策略，避免解析到控制台本机", () => {
    expect(() =>
      upsertManualLanService({ ...manualInput, upstreamHostPolicy: "loopback" as const }),
    ).toThrow(/直连内网地址/);
  });

  it("自动注册按 originKey 幂等，且不会覆盖用户的停用选择", () => {
    const host = makeHost([{ host: "192.168.10.20", scope: "lan" }]);
    const auto = {
      originKey: `software:${host.id}:ddns-go`,
      name: "DDNS-Go · Web 面板",
      accessMode: "ssh" as const,
      hostId: host.id,
      upstreamHostPolicy: "endpoint" as const,
      port: 9876,
      initialPath: "/",
    };
    const first = upsertAutoLanService(auto);
    const originalEnabled = first.proxyEnabled;
    upsertAutoLanService({ ...auto, port: 9999 });

    expect(listLanServices()).toHaveLength(1);
    const stored = findLanServiceByOriginKey(auto.originKey);
    expect(stored?.id).toBe(first.id);
    expect(stored?.port).toBe(9999);
    expect(stored?.proxyEnabled).toBe(originalEnabled);
  });

  it("用户编辑过的自动注册记录不再被扫描覆盖", () => {
    const host = makeHost([{ host: "192.168.10.21", scope: "lan" }]);
    const originKey = `software:${host.id}:mihomo`;
    const auto = upsertAutoLanService({
      originKey,
      name: "Mihomo · Web 面板",
      accessMode: "ssh",
      hostId: host.id,
      upstreamHostPolicy: "loopback",
      port: 9090,
      initialPath: "/ui/",
    });
    upsertManualLanService({
      id: auto.id,
      name: "我的代理面板",
      accessMode: "ssh",
      hostId: host.id,
      upstreamHostPolicy: "loopback",
      port: 19090,
      initialPath: "/ui/",
    });
    upsertAutoLanService({
      originKey,
      name: "Mihomo · Web 面板",
      accessMode: "ssh",
      hostId: host.id,
      upstreamHostPolicy: "loopback",
      port: 29090,
      initialPath: "/ui/",
    });

    const stored = findLanServiceByOriginKey(originKey);
    expect(stored?.customized).toBe(true);
    expect(stored?.port).toBe(19090);
    expect(stored?.name).toBe("我的代理面板");
  });

  it("主机删除会清掉该主机的全部记录，其他主机不受影响", () => {
    const hostA = makeHost([{ host: "192.168.10.30", scope: "lan" }]);
    const hostB = makeHost([{ host: "192.168.10.31", scope: "lan" }]);
    upsertAutoLanService({
      originKey: `software:${hostA.id}:docker`,
      name: "Docker 面板",
      accessMode: "ssh",
      hostId: hostA.id,
      upstreamHostPolicy: "endpoint",
      port: 8807,
    });
    upsertAutoLanService({
      originKey: `software:${hostB.id}:docker`,
      name: "Docker 面板",
      accessMode: "ssh",
      hostId: hostB.id,
      upstreamHostPolicy: "endpoint",
      port: 8807,
    });

    expect(pruneLanServicesForHost(hostA.id)).toBe(1);
    expect(listLanServices()).toHaveLength(1);
    expect(listLanServices()[0]?.hostId).toBe(hostB.id);
  });

  it("扫描清理只删本机未定制的自动记录", () => {
    const host = makeHost([{ host: "192.168.10.32", scope: "lan" }]);
    upsertAutoLanService({
      originKey: `software:${host.id}:ddns-go`,
      name: "DDNS-Go",
      accessMode: "ssh",
      hostId: host.id,
      upstreamHostPolicy: "endpoint",
      port: 9876,
    });
    expect(pruneAutoLanServicesForHost(host.id, [])).toBe(1);
    expect(listLanServices()).toHaveLength(0);
  });
});

describe("软件探测自动注册", () => {
  function snapshot(overrides: Record<string, unknown>): SoftwareStatusSnapshot {
    return {
      id: "ddns-go",
      name: "DDNS-Go",
      installed: true,
      extraActions: [
        {
          id: "web-panel",
          label: "Web 面板",
          kind: "web-preview",
          preview: { port: 9876, scheme: "http", path: "/" },
        },
      ],
      ...overrides,
    } as unknown as SoftwareStatusSnapshot;
  }

  it("扫描结果生成注册记录，绑定地址决定上游策略", () => {
    const host = makeHost([{ host: "192.168.10.40", scope: "lan" }]);
    const result = syncLanServicesFromSoftwareSnapshots(host.id, [
      snapshot({}),
      snapshot({
        id: "mihomo",
        name: "Mihomo",
        extraActions: [
          {
            id: "web-panel",
            label: "Web 面板",
            kind: "web-preview",
            preview: { port: 9090, scheme: "http", path: "/ui/", bindHost: "127.0.0.1" },
          },
        ],
      }),
    ]);

    expect(result.registered).toBe(2);
    const ddns = findLanServiceByOriginKey(`software:${host.id}:ddns-go`);
    const mihomo = findLanServiceByOriginKey(`software:${host.id}:mihomo`);
    expect(ddns?.upstreamHostPolicy).toBe("endpoint");
    expect(resolveLanServiceUpstream(ddns as LanServiceRecord).targetHost).toBe("192.168.10.40");
    expect(mihomo?.upstreamHostPolicy).toBe("loopback");
    expect(mihomo?.initialPath).toBe("/ui/");
  });

  it("软件卸载后再次扫描会清理记录，未卸载的重试不产生新记录", () => {
    const host = makeHost([{ host: "192.168.10.41", scope: "lan" }]);
    syncLanServicesFromSoftwareSnapshots(host.id, [snapshot({})]);
    syncLanServicesFromSoftwareSnapshots(host.id, [snapshot({})]);
    expect(listLanServices()).toHaveLength(1);

    const removed = syncLanServicesFromSoftwareSnapshots(host.id, [
      snapshot({ installed: false, extraActions: [] }),
    ]);
    expect(removed.removed).toBe(1);
    expect(readLanProxyState().services).toHaveLength(0);
  });
});
