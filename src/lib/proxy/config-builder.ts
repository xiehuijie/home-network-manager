import { stringify as stringifyYaml } from "yaml";

import { getGitHubAccessSettings, resolveGitHubUrl } from "../github/access";
import { isValidHostsIp } from "../net/ip";

import type {
  ProxyAdblockPreset,
  ProxyRuleProviderBehavior,
  ProxySubscriptionProvider,
  TransparentProxyWorkspaceState,
} from "./types";

export const MIHOMO_BIN_PATH = "/usr/local/bin/mihomo";
export const MIHOMO_WORK_DIR = "/etc/mihomo";
export const MIHOMO_CONFIG_PATH = "/etc/mihomo/config.yaml";
export const MIHOMO_UI_DIR = "/etc/mihomo/ui";
export const MIHOMO_SERVICE_NAME = "mihomo.service";
export const MIHOMO_RULESET_DIR = "./ruleset";

type AdBlockPresetDefinition = {
  key: string;
  label: string;
  url: string;
  behavior: ProxyRuleProviderBehavior;
};

/**
 * 内置去广告规则集，均已核实文件实际格式：
 * - Anti-AD `clash.yaml` 为 `+.` 前缀域名 payload → `behavior: domain`
 * - blackmatrix7 `AdvertisingLite` 为完整规则 payload（取 Lite 版，约 3.8 万条，远小于全量 29 万条）
 */
export const AD_BLOCK_PRESETS: Record<ProxyAdblockPreset, AdBlockPresetDefinition> = {
  antiad: {
    key: "anti_ad",
    label: "Anti-AD",
    url: "https://anti-ad.net/clash.yaml",
    behavior: "domain",
  },
  blackmatrix7: {
    key: "bm7_advertising_lite",
    label: "blackmatrix7 AdvertisingLite",
    url: "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/AdvertisingLite/AdvertisingLite.yaml",
    behavior: "classical",
  },
};

function sanitizeRuleProviderKey(raw: string, index: number): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 32);
  return cleaned || `adblock_${index + 1}`;
}

/** 域名转 fake-ip-filter 条目：同时保留精确匹配与子域通配，避免内网域名被分配 fake-ip */
function toFakeIpFilterEntries(domain: string): string[] {
  const trimmed = domain.trim();
  const bare = trimmed.replace(/^(\*\+?|\+\.|\.|\*)+/, "");
  if (!bare) return [];
  return [bare, `+.${bare}`];
}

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
  const subscriptionHosts: string[] = [];

  enabledSubs.forEach((sub, idx) => {
    let key = sanitizeProviderKey(sub, idx);
    while (providerKeys.includes(key)) {
      key = `${key}_${idx + 1}`;
    }
    providerKeys.push(key);
    try {
      const parsedSubUrl = new URL(sub.url.trim());
      if (parsedSubUrl.hostname && !subscriptionHosts.includes(parsedSubUrl.hostname)) {
        subscriptionHosts.push(parsedSubUrl.hostname);
      }
    } catch {
      // ignore invalid URL hostname extraction
    }
    proxyProviders[key] = {
      type: "http",
      url: sub.url.trim(),
      path: `./providers/${key}.yaml`,
      interval: Math.max(300, Math.trunc(sub.intervalSeconds || 3600)),
      proxy: "DIRECT",
      header: {
        "User-Agent": ["clash.meta"],
      },
      // 自动过滤机场订阅中的流量/到期/官网等非代理信息占位节点，避免 url-test 误选导致无法访问外网
      "exclude-filter":
        "(?i)剩余|到期|套餐|官网|网址|流量|过期|重置|更新|订阅|客服|群组|频道|通知|教程|失联|维护|expire|traffic|reset",
      "health-check": {
        enable: true,
        url: sub.healthCheckUrl.trim() || "https://www.gstatic.com/generate_204",
        interval: 300,
      },
    };
  });

  const controllerBind = config.externalControllerBind.trim() || "0.0.0.0";
  const controllerPort = Math.trunc(config.externalControllerPort || 9090);

  const customRules = config.customRulesText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  const ruleProviders: Record<string, Record<string, unknown>> = {};
  const usedRuleKeys = new Set<string>(providerKeys);
  const adblockRuleKeys: string[] = [];

  const registerRuleProvider = (key: string, entry: Record<string, unknown>) => {
    let uniqueKey = key;
    let suffix = 2;
    while (usedRuleKeys.has(uniqueKey)) {
      uniqueKey = `${key}_${suffix}`;
      suffix += 1;
    }
    usedRuleKeys.add(uniqueKey);
    ruleProviders[uniqueKey] = { ...entry, path: `${MIHOMO_RULESET_DIR}/${uniqueKey}.yaml` };
    adblockRuleKeys.push(uniqueKey);
  };

  if (config.adblockEnabled) {
    const preset = AD_BLOCK_PRESETS[config.adblockPreset] ?? AD_BLOCK_PRESETS.antiad;
    const ghSettings = getGitHubAccessSettings();
    registerRuleProvider(preset.key, {
      type: "http",
      format: "yaml",
      behavior: preset.behavior,
      // resolveGitHubUrl 对非 GitHub 主机原样返回，可无条件调用；
      // blackmatrix7 预设托管在 raw.githubusercontent.com，同样需走镜像改写
      url: resolveGitHubUrl(preset.url, ghSettings),
      interval: 86400,
      proxy: "DIRECT",
    });
  }

  (config.customAdblockProviders ?? []).forEach((provider, idx) => {
    if (!provider.enabled) return;
    const url = provider.url.trim();
    if (!/^https?:\/\//i.test(url)) return;
    registerRuleProvider(sanitizeRuleProviderKey(provider.name, idx), {
      type: "http",
      format: "yaml",
      behavior: provider.behavior || "domain",
      url,
      interval: Math.max(3600, Math.trunc(provider.intervalSeconds || 86400)),
      proxy: "DIRECT",
    });
  });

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

  const subscriptionDirectRules = subscriptionHosts.map((host) => `DOMAIN,${host},DIRECT`);

  // 去广告规则排在自定义规则之后：用户可用自定义规则放行（白名单）特定广告域名
  const adblockAction = config.adblockAction || "REJECT";
  const rules: string[] = [
    ...subscriptionDirectRules,
    ...customRules,
    ...adblockRuleKeys.map((key) => `RULE-SET,${key},${adblockAction}`),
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

  const directDns =
    config.directNameservers.length > 0 ? config.directNameservers : ["223.5.5.5", "119.29.29.29"];
  const defaultDns =
    config.defaultNameservers.length > 0
      ? config.defaultNameservers
      : ["223.5.5.5", "119.29.29.29"];
  const proxyDns =
    config.proxyNameservers.length > 0
      ? config.proxyNameservers
      : ["https://dns.cloudflare.com/dns-query", "https://dns.google/dns-query"];

  const nameserverPolicy: Record<string, string[]> = {
    "geosite:cn,private": directDns,
  };
  for (const subHost of subscriptionHosts) {
    nameserverPolicy[subHost] = directDns;
  }

  const fakeIpFilterExtra: string[] = [];

  const hosts: Record<string, string | string[]> = {};
  for (const entry of config.dnsHostEntries ?? []) {
    if (!entry.enabled) continue;
    const domain = entry.domain.trim();
    if (!domain) continue;
    const ips = (entry.ips ?? []).map((ip) => ip.trim()).filter(isValidHostsIp);
    if (ips.length === 0) continue;
    hosts[domain] = ips.length === 1 ? ips[0] : ips;
    fakeIpFilterExtra.push(...toFakeIpFilterEntries(domain));
  }

  for (const entry of config.nameserverPolicyEntries ?? []) {
    if (!entry.enabled) continue;
    const matcher = entry.matcher.trim();
    const servers = (entry.servers ?? []).map((server) => server.trim()).filter(Boolean);
    if (!matcher || servers.length === 0) continue;
    nameserverPolicy[matcher] = servers;
    // geosite: / rule-set: 等前缀形式无法直接作为 fake-ip-filter 域名通配项
    if (!matcher.includes(":")) {
      fakeIpFilterExtra.push(...toFakeIpFilterEntries(matcher));
    }
  }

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
    "geodata-mode": true,
    "geodata-loader": "memconservative",
    "geox-url": (() => {
      const ghSettings = getGitHubAccessSettings();
      if (ghSettings.mode === "mirror") {
        return {
          geoip: resolveGitHubUrl(
            "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.dat",
            ghSettings,
          ),
          geosite: resolveGitHubUrl(
            "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat",
            ghSettings,
          ),
          mmdb: resolveGitHubUrl(
            "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.metadb",
            ghSettings,
          ),
        };
      }
      return {
        geoip: "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat",
        geosite: "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
        mmdb: "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
      };
    })(),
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
      // 当 ipv6=false 时禁止开启 strict-route，否则 Mihomo 会注入 `ip -6 rule 9000: from all unreachable` 导致宿主机 IPv6 SSH/入站全部失联
      "strict-route": config.ipv6 ? config.strictRoute : false,
      "dns-hijack": ["any:53", "tcp://any:53"],
    },
    dns: {
      enable: config.dnsEnabled,
      listen: `0.0.0.0:${Math.trunc(config.dnsListenPort || 53)}`,
      ipv6: config.ipv6,
      "enhanced-mode": config.dnsEnhancedMode,
      "fake-ip-range": config.fakeIpRange.trim() || "198.18.0.1/16",
      "fake-ip-filter": Array.from(
        new Set([
          "*.lan",
          "*.local",
          "*.home.arpa",
          "localhost.ptlogin2.qq.com",
          "+.msftconnecttest.com",
          "+.msftncsi.com",
          "time.*.com",
          "ntp.*.com",
          "+.pool.ntp.org",
          ...subscriptionHosts,
          ...fakeIpFilterExtra,
        ]),
      ),
      "default-nameserver": defaultDns,
      // 主解析使用国内可直连 DNS（fake-ip 模式下海外域名由代理节点远端解析），避免无代理启动时裸连海外 DoH 死锁
      nameserver: directDns,
      "direct-nameserver": directDns,
      "proxy-server-nameserver": directDns,
      fallback: proxyDns.map((u) => (u.includes("#") ? u : `${u}#🚀 节点选择`)),
      "fallback-filter": {
        geoip: true,
        "geoip-code": "CN",
      },
      "nameserver-policy": nameserverPolicy,
    },
    ...(Object.keys(ruleProviders).length > 0 ? { "rule-providers": ruleProviders } : {}),
    ...(providerKeys.length > 0 ? { "proxy-providers": proxyProviders } : {}),
    ...(Object.keys(hosts).length > 0 ? { hosts } : {}),
    "proxy-groups": proxyGroups,
    rules,
  };

  return `# Managed by Home Network Console — Mihomo Transparent Proxy\n${stringifyYaml(doc, {
    lineWidth: 0,
  })}`;
}
