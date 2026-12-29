// 注意：vp test 不解析 tsconfig 路径别名，测试文件必须使用相对导入。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { saveGitHubAccessSettings } from "../github/access";
import { AD_BLOCK_PRESETS, buildMihomoConfigYaml } from "./config-builder";
import { createDefaultProxyConfig, normalizeProxyWorkspace } from "./store";
import type { ProxyGlobalConfig, TransparentProxyWorkspaceState } from "./types";

type MihomoDoc = {
  mode?: string;
  hosts?: Record<string, string | string[]>;
  rules?: string[];
  "rule-providers"?: Record<string, { url: string; behavior: string; path: string }>;
  dns?: {
    "fake-ip-filter"?: string[];
    "nameserver-policy"?: Record<string, string[]>;
  };
};

function makeState(patch: Partial<ProxyGlobalConfig> = {}): TransparentProxyWorkspaceState {
  return {
    version: 1,
    targetHostIds: [],
    capabilities: {},
    config: { ...createDefaultProxyConfig(), ...patch },
    subscriptions: [],
    updatedAt: "2026-12-29T00:00:00.000Z",
  };
}

function buildDoc(state: TransparentProxyWorkspaceState): MihomoDoc {
  return parseYaml(buildMihomoConfigYaml(state)) as MihomoDoc;
}

describe("createDefaultProxyConfig 去广告与内网解析默认值", () => {
  it("默认关闭去广告且解析条目为空", () => {
    const config = createDefaultProxyConfig();
    expect(config.adblockEnabled).toBe(false);
    expect(config.adblockPreset).toBe("antiad");
    expect(config.adblockAction).toBe("REJECT");
    expect(config.customAdblockProviders).toEqual([]);
    expect(config.dnsHostEntries).toEqual([]);
    expect(config.nameserverPolicyEntries).toEqual([]);
  });
});

describe("normalizeProxyWorkspace 历史数据兼容", () => {
  it("缺失新增字段时回落到空数组与默认开关", () => {
    const normalized = normalizeProxyWorkspace({
      version: 1,
      targetHostIds: ["host-1"],
      capabilities: {},
      config: { mode: "rule", customRulesText: "DOMAIN,a.com,DIRECT" },
      subscriptions: [],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(normalized.config.adblockEnabled).toBe(false);
    expect(normalized.config.customAdblockProviders).toEqual([]);
    expect(normalized.config.dnsHostEntries).toEqual([]);
    expect(normalized.config.nameserverPolicyEntries).toEqual([]);
  });

  it("非数组的脏字段被丢弃而不是写入配置", () => {
    const normalized = normalizeProxyWorkspace({
      config: { dnsHostEntries: { bad: "shape" } },
    });
    expect(normalized.config.dnsHostEntries).toEqual([]);
  });
});

describe("buildMihomoConfigYaml 去广告", () => {
  it("未开启时不生成 rule-providers 与 RULE-SET", () => {
    const doc = buildDoc(makeState());
    expect(doc["rule-providers"]).toBeUndefined();
    expect((doc.rules ?? []).some((rule) => rule.startsWith("RULE-SET,"))).toBe(false);
  });

  it("开启内置 Anti-AD 后生成 domain 行为规则集与 REJECT 规则", () => {
    const doc = buildDoc(makeState({ adblockEnabled: true }));
    const providers = doc["rule-providers"] ?? {};
    expect(providers.anti_ad).toBeDefined();
    expect(providers.anti_ad.behavior).toBe("domain");
    expect(providers.anti_ad.url).toBe("https://anti-ad.net/clash.yaml");
    expect(providers.anti_ad.path).toBe("./ruleset/anti_ad.yaml");
    expect(doc.rules).toContain("RULE-SET,anti_ad,REJECT");
  });

  it("blackmatrix7 预置使用 classical 行为", () => {
    const doc = buildDoc(makeState({ adblockEnabled: true, adblockPreset: "blackmatrix7" }));
    const providers = doc["rule-providers"] ?? {};
    expect(providers.bm7_advertising_lite?.behavior).toBe("classical");
    expect(doc.rules).toContain("RULE-SET,bm7_advertising_lite,REJECT");
  });

  it("命中动作可切换为 REJECT-DROP", () => {
    const doc = buildDoc(makeState({ adblockEnabled: true, adblockAction: "REJECT-DROP" }));
    expect(doc.rules).toContain("RULE-SET,anti_ad,REJECT-DROP");
  });

  it("自定义规则排在去广告规则之前，可用于放行白名单", () => {
    const doc = buildDoc(
      makeState({
        adblockEnabled: true,
        customRulesText: "DOMAIN-SUFFIX,ads.my-white.com,🎯 全球直连",
      }),
    );
    const rules = doc.rules ?? [];
    const customIdx = rules.indexOf("DOMAIN-SUFFIX,ads.my-white.com,🎯 全球直连");
    const adblockIdx = rules.indexOf("RULE-SET,anti_ad,REJECT");
    expect(customIdx).toBeGreaterThanOrEqual(0);
    expect(adblockIdx).toBeGreaterThan(customIdx);
  });

  it("自定义规则集跳过停用与非 http(s) 链接，并与订阅 provider 键去重", () => {
    const state = makeState({
      customAdblockProviders: [
        {
          id: "p1",
          name: "my-ads",
          url: "https://example.com/rules.yaml",
          enabled: true,
          behavior: "domain",
          intervalSeconds: 3600,
        },
        {
          id: "p2",
          name: "off-list",
          url: "https://example.com/off.yaml",
          enabled: false,
          behavior: "domain",
          intervalSeconds: 3600,
        },
        {
          id: "p3",
          name: "bad-url",
          url: "ftp://example.com/x.yaml",
          enabled: true,
          behavior: "domain",
          intervalSeconds: 3600,
        },
      ],
    });
    state.subscriptions = [
      {
        id: "s1",
        name: "my-ads",
        url: "https://sub.example.com/yaml",
        enabled: true,
        intervalSeconds: 3600,
        healthCheckUrl: "https://www.gstatic.com/generate_204",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const doc = buildDoc(state);
    const providers = doc["rule-providers"] ?? {};
    // 与 proxy-providers 同名时追加序号后缀，避免 Mihomo 加载冲突
    expect(providers["my-ads"]).toBeUndefined();
    expect(providers["my-ads_2"]).toBeDefined();
    expect(providers["my-ads_2"]?.url).toBe("https://example.com/rules.yaml");
    expect(providers["my-ads_2"]?.path).toBe("./ruleset/my-ads_2.yaml");
    expect(Object.keys(providers)).toEqual(["my-ads_2"]);
    expect(doc.rules).toContain("RULE-SET,my-ads_2,REJECT");
    expect((doc.rules ?? []).some((rule) => rule.includes("off-list"))).toBe(false);
    expect((doc.rules ?? []).some((rule) => rule.includes("bad-url"))).toBe(false);
  });

  it("完整 YAML 覆写模式仍跳过生成逻辑", () => {
    const doc = parseYaml(
      buildMihomoConfigYaml(
        makeState({
          rawYamlOverrideEnabled: true,
          rawYamlOverride: "mode: global\nmixed-port: 7890",
          adblockEnabled: true,
        }),
      ),
    ) as MihomoDoc;
    expect(doc.mode).toBe("global");
    expect(doc["rule-providers"]).toBeUndefined();
  });
});

describe("buildMihomoConfigYaml 自定义内网域名解析", () => {
  it("静态 hosts 条目生成 hosts 段并并入 fake-ip-filter", () => {
    const doc = buildDoc(
      makeState({
        dnsHostEntries: [
          { id: "h1", domain: "nas.home.lan", ips: ["192.168.1.10"], enabled: true },
          { id: "h2", domain: "db.home.lan", ips: ["10.0.0.5", "fe80::1"], enabled: true },
          { id: "h3", domain: "broken.home.lan", ips: ["999.1.1.1"], enabled: true },
          { id: "h4", domain: "off.home.lan", ips: ["10.0.0.9"], enabled: false },
        ],
      }),
    );
    expect(doc.hosts).toEqual({
      "nas.home.lan": "192.168.1.10",
      "db.home.lan": ["10.0.0.5", "fe80::1"],
    });
    const filter = doc.dns?.["fake-ip-filter"] ?? [];
    expect(filter).toContain("nas.home.lan");
    expect(filter).toContain("+.nas.home.lan");
    expect(filter).toContain("+.db.home.lan");
    expect(filter.some((item) => item.includes("broken.home.lan"))).toBe(false);
    expect(filter.some((item) => item.includes("off.home.lan"))).toBe(false);
  });

  it("nameserver-policy 条目合并进 dns.nameserver-policy", () => {
    const doc = buildDoc(
      makeState({
        nameserverPolicyEntries: [
          { id: "n1", matcher: "+.corp.internal", servers: ["192.168.1.53"], enabled: true },
          {
            id: "n2",
            matcher: "geosite:category-scholar",
            servers: ["192.168.1.53"],
            enabled: true,
          },
          { id: "n3", matcher: "+.empty.internal", servers: [], enabled: true },
        ],
      }),
    );
    const policy = doc.dns?.["nameserver-policy"] ?? {};
    expect(policy["+.corp.internal"]).toEqual(["192.168.1.53"]);
    expect(policy["geosite:category-scholar"]).toEqual(["192.168.1.53"]);
    expect(policy["+.empty.internal"]).toBeUndefined();
    // 内置 geosite 策略仍保留
    expect(policy["geosite:cn,private"]).toBeDefined();

    const filter = doc.dns?.["fake-ip-filter"] ?? [];
    expect(filter).toContain("+.corp.internal");
    // 带冒号前缀的匹配符不作为域名通配项写入 fake-ip-filter
    expect(filter.some((item) => item.includes("category-scholar"))).toBe(false);
  });

  it("fake-ip-filter 不含重复条目", () => {
    const doc = buildDoc(
      makeState({
        dnsHostEntries: [
          { id: "h1", domain: "nas.home.lan", ips: ["192.168.1.10"], enabled: true },
          { id: "h2", domain: "nas.home.lan", ips: ["192.168.1.11"], enabled: true },
        ],
      }),
    );
    const filter = doc.dns?.["fake-ip-filter"] ?? [];
    expect(filter.filter((item) => item === "nas.home.lan")).toHaveLength(1);
  });

  it("历史配置（无新增字段）仍可正常生成", () => {
    const legacy = normalizeProxyWorkspace({ config: { mode: "rule" } });
    const doc = buildDoc(legacy);
    expect(doc["rule-providers"]).toBeUndefined();
    expect(doc.hosts).toBeUndefined();
    expect(doc.rules).toContain("MATCH,🐟 漏网之鱼");
  });
});

describe("buildMihomoConfigYaml 去广告规则集走 GitHub 镜像", () => {
  const originalDataDir = process.env.DATA_DIR;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-proxy-adblock-"));
    process.env.DATA_DIR = tempDir;
  });

  afterEach(() => {
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("blackmatrix7 预设（raw.githubusercontent.com）按前缀镜像改写 URL", () => {
    saveGitHubAccessSettings({ mode: "mirror", mirrorPreset: "gh-proxy" });
    const doc = buildDoc(makeState({ adblockEnabled: true, adblockPreset: "blackmatrix7" }));
    const provider = doc["rule-providers"]?.bm7_advertising_lite;
    expect(provider?.url).toBe(`https://gh-proxy.com/${AD_BLOCK_PRESETS.blackmatrix7.url}`);
  });

  it("非 GitHub 主机的 Anti-AD 预设 URL 不受镜像影响", () => {
    saveGitHubAccessSettings({ mode: "mirror", mirrorPreset: "gh-proxy" });
    const doc = buildDoc(makeState({ adblockEnabled: true, adblockPreset: "antiad" }));
    expect(doc["rule-providers"]?.anti_ad?.url).toBe("https://anti-ad.net/clash.yaml");
  });
});
