import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createSshHost } from "../ssh/store";
import type { SoftwareStatusSnapshot } from "../software/types";
import {
  buildLanDirectUrl,
  buildLanEntryPath,
  resolveAutoServiceHost,
  resolveLanServiceUpstream,
} from "./resolve";
import {
  deleteLanService,
  findLanServiceByOriginKey,
  listLanServices,
  pruneLanServicesForHost,
  upsertAutoLanService,
  upsertManualLanService,
} from "./registry";
import { normalizeLanServiceQuery, normalizeLanServiceRecord, readLanProxyState } from "./store";
import { syncLanServicesFromSoftwareSnapshots } from "./auto-register";
import type { LanServiceRecord, LanServiceUpsertInput } from "./types";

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
    name: `测试主机-${endpoints[0]?.host ?? ""}`,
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

function record(overrides: Partial<LanServiceRecord>): LanServiceRecord {
  return {
    id: "s1",
    name: "svc",
    source: "manual",
    port: 80,
    scheme: "http",
    initialPath: "/",
    proxyEnabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("自动注册的内网地址推导", () => {
  it("全网卡与回环写法留空，交给主机端点推导", () => {
    expect(resolveAutoServiceHost(undefined)).toBe("");
    expect(resolveAutoServiceHost("")).toBe("");
    expect(resolveAutoServiceHost("0.0.0.0")).toBe("");
    expect(resolveAutoServiceHost("*")).toBe("");
    expect(resolveAutoServiceHost("::")).toBe("");
    expect(resolveAutoServiceHost("127.0.0.1")).toBe("");
    expect(resolveAutoServiceHost("localhost")).toBe("");
    expect(resolveAutoServiceHost("::1")).toBe("");
  });

  it("具体绑定地址直接采用", () => {
    expect(resolveAutoServiceHost("192.168.10.20")).toBe("192.168.10.20");
    expect(resolveAutoServiceHost("10.0.0.5")).toBe("10.0.0.5");
  });

  it("非法绑定地址留空而不是写入脏数据", () => {
    expect(resolveAutoServiceHost("http://192.168.1.1/path")).toBe("");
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
});

describe("normalize 白名单与旧记录迁移", () => {
  it("丢弃已删除概念的字段并保留声明字段", () => {
    const parsed = normalizeLanServiceRecord({
      id: "s1",
      name: "路由器后台",
      host: "192.168.1.1",
      port: 80,
      initialPath: "cgi-bin/status",
      isAdmin: true,
      upstreamHostPolicy: "custom",
      accessMode: "ssh",
      category: "router",
    });
    expect(parsed).not.toBeNull();
    const keys = Object.keys(parsed ?? {});
    expect(keys).not.toContain("isAdmin");
    expect(keys).not.toContain("upstreamHostPolicy");
    expect(keys).not.toContain("accessMode");
    expect(keys).not.toContain("category");
    expect(parsed?.host).toBe("192.168.1.1");
    expect(parsed?.initialPath).toBe("/cgi-bin/status");
  });

  it("旧记录的 customHost 迁移成 host", () => {
    const parsed = normalizeLanServiceRecord({
      id: "old1",
      name: "旧记录",
      source: "manual",
      accessMode: "direct",
      upstreamHostPolicy: "custom",
      customHost: "192.168.5.5",
      port: 8080,
    });
    expect(parsed?.host).toBe("192.168.5.5");
  });

  it("旧的 loopback / endpoint 策略变成「跟随主机端点」", () => {
    const loopback = normalizeLanServiceRecord({
      id: "old2",
      name: "旧回环记录",
      source: "auto",
      accessMode: "ssh",
      hostId: "h1",
      upstreamHostPolicy: "loopback",
      port: 9090,
    });
    expect(loopback?.host).toBeUndefined();
    expect(loopback?.hostId).toBe("h1");
  });

  it("地址与主机都没有、端口越界、地址格式非法都整条丢弃", () => {
    expect(
      normalizeLanServiceRecord({ id: "a", name: "x", port: 80, source: "manual" }),
    ).toBeNull();
    expect(
      normalizeLanServiceRecord({ id: "b", name: "x", host: "10.0.0.1", port: 70000 }),
    ).toBeNull();
    expect(
      normalizeLanServiceRecord({ id: "c", name: "x", host: "http://evil/p", port: 80 }),
    ).toBeNull();
  });
});

describe("内网地址解析", () => {
  it("显式填写的地址优先，不查询端点表", () => {
    expect(resolveLanServiceUpstream(record({ host: "192.168.9.9" })).targetHost).toBe(
      "192.168.9.9",
    );
  });

  it("地址留空时优先取局域网端点，即使公网端点排在前面", () => {
    const host = makeHost([
      { host: "203.0.113.9", scope: "public" },
      { host: "192.168.10.20", scope: "lan" },
    ]);
    const resolved = resolveLanServiceUpstream(record({ hostId: host.id }));
    expect(resolved.targetHost).toBe("192.168.10.20");
    expect(resolved.endpointLabel).toBe("入口-1");
  });

  it("局域网端点被禁用时退回其它可用端点", () => {
    const host = makeHost([
      { host: "192.168.10.44", scope: "lan", enabled: false },
      { host: "home.example.net", scope: "public" },
    ]);
    expect(resolveLanServiceUpstream(record({ hostId: host.id })).targetHost).toBe(
      "home.example.net",
    );
  });

  it("关联主机不存在时抛中文错误", () => {
    expect(() => resolveLanServiceUpstream(record({ hostId: "missing-host" }))).toThrow(
      /SSH 主机已不存在/,
    );
  });

  it("地址与主机都缺失时抛错", () => {
    expect(() => resolveLanServiceUpstream(record({}))).toThrow(/未填写内网地址/);
  });
});

describe("内网直连地址拼接", () => {
  it("默认端口省略", () => {
    expect(buildLanDirectUrl(resolveLanServiceUpstream(record({ host: "192.168.1.1" })))).toBe(
      "http://192.168.1.1/",
    );
    expect(
      buildLanDirectUrl(resolveLanServiceUpstream(record({ host: "192.168.1.1", port: 8080 }))),
    ).toBe("http://192.168.1.1:8080/");
  });

  it("裸 IPv6 加方括号", () => {
    expect(
      buildLanDirectUrl(resolveLanServiceUpstream(record({ host: "fe80::1", port: 9090 }))),
    ).toBe("http://[fe80::1]:9090/");
  });
});

describe("注册表写入", () => {
  it("手动新增只需名称 + 地址 + 端口，可完全不关联主机", () => {
    const created = upsertManualLanService({
      name: "路由器管理后台",
      host: "192.168.1.1",
      port: 80,
      initialPath: "/?pwd=secret",
    });
    expect(created.hostId).toBeUndefined();
    expect(listLanServices()).toHaveLength(1);
    expect(resolveLanServiceUpstream(created).entryPath).toBe("/?pwd=secret");
  });

  it("地址与主机都缺失时拒绝保存", () => {
    expect(() => upsertManualLanService({ name: "x", port: 80 })).toThrow(/请填写内网地址/);
  });

  it("界面传入的 query 被忽略，只接受自动注册写入", () => {
    const leaked = {
      name: "x",
      host: "10.0.0.9",
      port: 80,
      query: "pwd=leak",
    } as unknown as LanServiceUpsertInput;
    expect(upsertManualLanService(leaked).query).toBeUndefined();
  });

  it("初始路径含 # 或空格时拒绝保存", () => {
    expect(() =>
      upsertManualLanService({ name: "x", host: "10.0.0.9", port: 80, initialPath: "/a b" }),
    ).toThrow(/初始路径/);
  });

  it("自动注册按 originKey 幂等，且不覆盖用户的停用选择", () => {
    const host = makeHost([{ host: "192.168.10.50", scope: "lan" }]);
    const auto = {
      originKey: `software:${host.id}:ddns-go`,
      name: "DDNS-Go · Web 面板",
      hostId: host.id,
      port: 9876,
      initialPath: "/",
    };
    const first = upsertAutoLanService(auto);
    upsertAutoLanService({ ...auto, port: 9999 });

    expect(listLanServices()).toHaveLength(1);
    const stored = findLanServiceByOriginKey(auto.originKey);
    expect(stored?.id).toBe(first.id);
    expect(stored?.port).toBe(9999);
    expect(stored?.proxyEnabled).toBe(true);
  });

  it("用户编辑过的自动注册记录不再被扫描覆盖", () => {
    const host = makeHost([{ host: "192.168.10.51", scope: "lan" }]);
    const originKey = `software:${host.id}:mihomo`;
    const auto = upsertAutoLanService({
      originKey,
      name: "Mihomo · Web 面板",
      hostId: host.id,
      port: 9090,
      initialPath: "/ui/",
    });
    upsertManualLanService({ id: auto.id, name: "我的代理面板", hostId: host.id, port: 19090 });
    upsertAutoLanService({ originKey, name: "Mihomo · Web 面板", hostId: host.id, port: 29090 });

    const stored = findLanServiceByOriginKey(originKey);
    expect(stored?.customized).toBe(true);
    expect(stored?.port).toBe(19090);
    expect(stored?.name).toBe("我的代理面板");
  });

  it("主机删除时只清掉靠它推导地址的记录，自带地址的记录解除关联后保留", () => {
    const hostA = makeHost([{ host: "192.168.10.60", scope: "lan" }]);
    const hostB = makeHost([{ host: "192.168.10.61", scope: "lan" }]);
    upsertAutoLanService({
      originKey: `software:${hostA.id}:ddns-go`,
      name: "DDNS-Go",
      hostId: hostA.id,
      port: 9876,
    });
    upsertManualLanService({
      name: "NAS 面板",
      host: "192.168.10.60",
      hostId: hostA.id,
      port: 5000,
    });
    upsertAutoLanService({
      originKey: `software:${hostB.id}:docker`,
      name: "Docker 面板",
      hostId: hostB.id,
      port: 8807,
    });

    expect(pruneLanServicesForHost(hostA.id)).toBe(1);
    const kept = listLanServices();
    expect(kept).toHaveLength(2);
    const nas = kept.find((item) => item.name === "NAS 面板");
    expect(nas?.hostId).toBeUndefined();
    expect(nas?.host).toBe("192.168.10.60");
  });

  it("删除接口按 id 生效", () => {
    const created = upsertManualLanService({ name: "临时", host: "10.0.0.1", port: 80 });
    expect(deleteLanService(created.id)).toBe(true);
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

  it("全网卡面板留空跟随主机端点，具体绑定地址直接采用", () => {
    const host = makeHost([{ host: "192.168.10.40", scope: "lan" }]);
    const result = syncLanServicesFromSoftwareSnapshots(host.id, [
      snapshot({}),
      snapshot({
        id: "openwrt",
        name: "OpenWrt",
        extraActions: [
          {
            id: "web-panel",
            label: "Web 面板",
            kind: "web-preview",
            preview: { port: 80, scheme: "http", path: "/", bindHost: "192.168.10.99" },
          },
        ],
      }),
    ]);

    expect(result.registered).toBe(2);
    const ddns = findLanServiceByOriginKey(`software:${host.id}:ddns-go`);
    const openwrt = findLanServiceByOriginKey(`software:${host.id}:openwrt`);
    expect(ddns?.host).toBeUndefined();
    expect(resolveLanServiceUpstream(ddns as LanServiceRecord).targetHost).toBe("192.168.10.40");
    expect(openwrt?.host).toBe("192.168.10.99");
    expect(openwrt?.initialPath).toBe("/");
  });

  it("软件卸载后再次扫描会清理记录，重复扫描不产生新记录", () => {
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
