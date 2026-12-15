import { stringify as stringifyYaml } from "yaml";

import type { ProxySubscriptionProvider, TransparentProxyWorkspaceState } from "./types";

export const MIHOMO_BIN_PATH = "/usr/local/bin/mihomo";
export const MIHOMO_WORK_DIR = "/etc/mihomo";
export const MIHOMO_CONFIG_PATH = "/etc/mihomo/config.yaml";
export const MIHOMO_UI_DIR = "/etc/mihomo/ui";
export const MIHOMO_SERVICE_NAME = "mihomo.service";

function sanitizeProviderKey(provider: ProxySubscriptionProvider, index: number): string {
  const cleaned = provider.name
    .trim()
    .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_")
    .slice(0, 32);
  return cleaned || `sub_${index + 1}`;
}

/**
 * 生成完整可用的 Mihomo (Clash Meta) 透明代理配置文件（`/etc/mihomo/config.yaml`）。
 * - 启用 TUN 透明接管 + 域名嗅探（Sniffer）+ 内置 DNS（Fake-IP / Redir-Host）
 * - 自动挂载所有已启用的订阅源（proxy-providers）与常用分流策略组
 * - 开启 External Controller 与本地可视化面板目录 `/etc/mihomo/ui`，供控制台同域弹窗打开
 */
export function buildMihomoConfigYaml(state: TransparentProxyWorkspaceState): string {
  const { config, subscriptions } = state;

  if (config.rawYamlOverrideEnabled && config.rawYamlOverride.trim()) {
    return `${config.rawYamlOverride.trim()}\n`;
  }

  const enabledSubs = subscriptions.filter((s) => s.enabled && s.url.trim().length > 0);
  const providerKeys: string[] = [];
  const proxyProviders: Record<string, Record<string, unknown>> = {};

  enabledSubs.forEach((sub, idx) => {
    let key = sanitizeProviderKey(sub, idx);
    while (providerKeys.includes(key)) {
      key = `${key}_${idx + 1}`;
    }
    providerKeys.push(key);
    proxyProviders[key] = {
      type: "http",
      url: sub.url.trim(),
      path: `./providers/${key}.yaml`,
      interval: Math.max(300, Math.trunc(sub.intervalSeconds || 3600)),
      "health-check": {
        enable: true,
        url: sub.healthCheckUrl.trim() || "https://www.gstatic.com/generate_204",
        interval: 300,
      },
    };
  });

  const controllerBind = config.externalControllerBind.trim() || "127.0.0.1";
  const controllerPort = Math.trunc(config.externalControllerPort || 9090);

  const customRules = config.customRulesText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  const baseSelectProxies = providerKeys.length > 0 ? ["♻️ 自动选择", "DIRECT"] : ["DIRECT"];

  const proxyGroups: Array<Record<string, unknown>> = [
    {
      name: "🚀 节点选择",
      type: "select",
      proxies: baseSelectProxies,
      ...(providerKeys.length > 0 ? { use: providerKeys } : {}),
    },
    ...(providerKeys.length > 0
      ? [
          {
            name: "♻️ 自动选择",
            type: "url-test",
            use: providerKeys,
            url: "https://www.gstatic.com/generate_204",
            interval: 300,
            tolerance: 50,
          },
        ]
      : []),
    {
      name: "🎯 全球直连",
      type: "select",
      proxies: ["DIRECT", "🚀 节点选择"],
    },
    {
      name: "🐟 漏网之鱼",
      type: "select",
      proxies: ["🚀 节点选择", "🎯 全球直连", "DIRECT"],
    },
  ];

  const rules: string[] = [
    ...customRules,
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
    "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
    "GEOIP,PRIVATE,DIRECT,no-resolve",
    "GEOSITE,private,DIRECT",
    "GEOSITE,cn,🎯 全球直连",
    "GEOIP,CN,🎯 全球直连,no-resolve",
    "MATCH,🐟 漏网之鱼",
  ];

  const doc: Record<string, unknown> = {
    "mixed-port": Math.trunc(config.mixedPort || 7890),
    "allow-lan": config.allowLan,
    "bind-address": "*",
    mode: config.mode,
    "log-level": config.logLevel,
    ipv6: config.ipv6,
    "unified-delay": true,
    "tcp-concurrent": true,
    "find-process-mode": "strict",
    "global-client-fingerprint": "chrome",
    "external-controller": `${controllerBind}:${controllerPort}`,
    "external-ui": MIHOMO_UI_DIR,
    ...(config.secret.trim() ? { secret: config.secret.trim() } : {}),
    profile: {
      "store-selected": true,
      "store-fake-ip": true,
    },
    sniffer: {
      enable: true,
      "parse-pure-ip": true,
      sniff: {
        HTTP: { ports: [80, "8080-8880"], "override-destination": true },
        TLS: { ports: [443, 8443] },
        QUIC: { ports: [443, 8443] },
      },
    },
    tun: {
      enable: config.tunEnabled,
      device: config.tunDevice.trim() || "Mihomo",
      stack: config.tunStack,
      "auto-route": config.autoRoute,
      "auto-detect-interface": config.autoDetectInterface,
      "strict-route": config.strictRoute,
      "dns-hijack": ["any:53", "tcp://any:53"],
    },
    dns: {
      enable: config.dnsEnabled,
      listen: `0.0.0.0:${Math.trunc(config.dnsListenPort || 53)}`,
      ipv6: config.ipv6,
      "enhanced-mode": config.dnsEnhancedMode,
      "fake-ip-range": config.fakeIpRange.trim() || "198.18.0.1/16",
      "fake-ip-filter": [
        "*.lan",
        "*.local",
        "*.home.arpa",
        "localhost.ptlogin2.qq.com",
        "+.msftconnecttest.com",
        "+.msftncsi.com",
        "time.*.com",
        "ntp.*.com",
        "+.pool.ntp.org",
      ],
      "default-nameserver":
        config.defaultNameservers.length > 0
          ? config.defaultNameservers
          : ["223.5.5.5", "119.29.29.29"],
      nameserver:
        config.proxyNameservers.length > 0
          ? config.proxyNameservers
          : ["https://dns.cloudflare.com/dns-query", "https://dns.google/dns-query"],
      "proxy-server-nameserver":
        config.directNameservers.length > 0
          ? config.directNameservers
          : ["223.5.5.5", "119.29.29.29"],
      "nameserver-policy": {
        "geosite:cn,private":
          config.directNameservers.length > 0
            ? config.directNameservers
            : ["223.5.5.5", "119.29.29.29"],
      },
    },
    ...(providerKeys.length > 0 ? { "proxy-providers": proxyProviders } : {}),
    "proxy-groups": proxyGroups,
    rules,
  };

  return `# Managed by Home Network Console — Mihomo Transparent Proxy\n${stringifyYaml(doc, {
    lineWidth: 0,
  })}`;
}
