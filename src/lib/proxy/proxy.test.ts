import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { parse as parseYaml } from "yaml";

import { MIHOMO_UI_DIR, buildMihomoConfigYaml } from "./config-builder";
import { parseProxyCapabilityProbeOutput } from "./proxy-service";
import {
  createDefaultProxyConfig,
  deleteProxySubscription,
  readTransparentProxyWorkspace,
  setProxyTargetHosts,
  updateProxyGlobalConfig,
  upsertProxySubscription,
} from "./store";
import type { TransparentProxyWorkspaceState } from "./types";

describe("proxy / config-builder", () => {
  it("generates complete Mihomo transparent proxy YAML with TUN, DNS, UI, providers and custom rules", () => {
    const state: TransparentProxyWorkspaceState = {
      version: 2,
      targetHostIds: ["host-1"],
      capabilities: {},
      config: {
        ...createDefaultProxyConfig(),
        mode: "rule",
        secret: "my-secret-123",
        externalControllerPort: 9090,
        customRulesText: "DOMAIN-SUFFIX,openai.com,🚀 节点选择\n# comment line",
      },
      subscriptions: [
        {
          id: "sub-1",
          name: "主力订阅",
          url: "https://sub.example.com/clash.yaml",
          enabled: true,
          intervalSeconds: 3600,
          healthCheckUrl: "https://www.gstatic.com/generate_204",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "sub-2",
          name: "已停用订阅",
          url: "https://disabled.example.com/clash.yaml",
          enabled: false,
          intervalSeconds: 3600,
          healthCheckUrl: "https://www.gstatic.com/generate_204",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const yamlText = buildMihomoConfigYaml(state);
    const parsed = parseYaml(yamlText) as Record<string, unknown>;

    expect(parsed.mode).toBe("rule");
    expect(parsed["external-controller"]).toBe("0.0.0.0:9090");
    expect(parsed["external-ui"]).toBe(MIHOMO_UI_DIR);
    expect(parsed.secret).toBe("my-secret-123");

    const tun = parsed.tun as Record<string, unknown>;
    expect(tun.enable).toBe(true);
    expect(tun["auto-route"]).toBe(true);

    const dns = parsed.dns as Record<string, unknown>;
    expect(dns.enable).toBe(true);
    expect(dns.listen).toBe("0.0.0.0:53");
    expect(dns["enhanced-mode"]).toBe("fake-ip");

    const providers = parsed["proxy-providers"] as Record<string, Record<string, unknown>>;
    expect(Object.keys(providers)).toEqual(["主力订阅"]);
    expect(providers["主力订阅"].url).toBe("https://sub.example.com/clash.yaml");
    expect(providers["主力订阅"].proxy).toBe("DIRECT");
    expect(typeof providers["主力订阅"]["exclude-filter"]).toBe("string");

    const rules = parsed.rules as string[];
    expect(rules[0]).toBe("DOMAIN,sub.example.com,DIRECT");
    expect(rules[1]).toBe("DOMAIN-SUFFIX,openai.com,🚀 节点选择");
    expect(rules).toContain("MATCH,🐟 漏网之鱼");
  });

  it("supports raw YAML override mode", () => {
    const state: TransparentProxyWorkspaceState = {
      version: 1,
      targetHostIds: [],
      capabilities: {},
      config: {
        ...createDefaultProxyConfig(),
        rawYamlOverrideEnabled: true,
        rawYamlOverride: "mixed-port: 7891\nmode: global",
      },
      subscriptions: [],
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(buildMihomoConfigYaml(state)).toBe("mixed-port: 7891\nmode: global\n");
  });
});

describe("proxy / capability probe parser", () => {
  it("marks ready Mihomo + TUN + UI host as ok", () => {
    const stdout = [
      "__MIHOMO_INSTALLED__=1",
      "__MIHOMO_VERSION__=Mihomo Meta v1.19.2 linux amd64",
      "__TUN_AVAILABLE__=1",
      "__IP_FORWARD__=1",
      "__MIHOMO_ACTIVE__=active",
      "__UI_INSTALLED__=1",
      "__CTRL_OK__=1",
      "__PORT53_HOLDER__=mihomo",
    ].join("\n");

    const cap = parseProxyCapabilityProbeOutput(stdout, "host-1", "杭州网关");
    expect(cap.ok).toBe(true);
    expect(cap.mihomoInstalled).toBe(true);
    expect(cap.mihomoVersion).toBe("v1.19.2");
    expect(cap.tunAvailable).toBe(true);
    expect(cap.uiInstalled).toBe(true);
    expect(cap.controllerReachable).toBe(true);
    expect(cap.warnings).toHaveLength(0);
  });

  it("reports missing Mihomo and port 53 conflict clearly", () => {
    const stdout = [
      "__MIHOMO_INSTALLED__=0",
      "__TUN_AVAILABLE__=1",
      "__IP_FORWARD__=0",
      "__MIHOMO_ACTIVE__=inactive",
      "__UI_INSTALLED__=0",
      "__CTRL_OK__=0",
      "__PORT53_HOLDER__=systemd-resolve",
    ].join("\n");

    const cap = parseProxyCapabilityProbeOutput(stdout, "host-2", "长兴节点");
    expect(cap.ok).toBe(false);
    expect(cap.mihomoInstalled).toBe(false);
    expect(cap.message).toContain("未安装 Mihomo");
    expect(cap.warnings.some((w) => w.includes("systemd-resolve"))).toBe(true);
  });
});

describe("proxy / store persistence", () => {
  let tempDir = "";
  let prevDataDir: string | undefined;

  beforeEach(() => {
    prevDataDir = process.env.DATA_DIR;
    tempDir = mkdtempSync(join(tmpdir(), "hnc-proxy-test-"));
    process.env.DATA_DIR = tempDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = prevDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("persists target hosts, config updates, and subscriptions", () => {
    setProxyTargetHosts(["host-a", "host-b"]);
    updateProxyGlobalConfig({ mode: "global", logLevel: "warning" });
    const afterSub = upsertProxySubscription({
      name: "节点一",
      url: "https://example.com/sub",
    });

    expect(afterSub.targetHostIds).toEqual(["host-a", "host-b"]);
    expect(afterSub.config.mode).toBe("global");
    expect(afterSub.config.logLevel).toBe("warning");
    expect(afterSub.config.uiChoice).toBe("zashboard");
    expect(afterSub.subscriptions).toHaveLength(1);

    const subId = afterSub.subscriptions[0].id;
    const afterDel = deleteProxySubscription(subId);
    expect(afterDel.subscriptions).toHaveLength(0);
    expect(readTransparentProxyWorkspace().subscriptions).toHaveLength(0);
  });
});
