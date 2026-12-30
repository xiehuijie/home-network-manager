import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  parseHttpJsonLogLine,
  parseNginxCapabilityProbeOutput,
  parseStreamJsonLogLine,
} from "./gateway-service";
import {
  NGINX_CERT_DIR,
  NGINX_HTTP_LOG_PATH,
  NGINX_STREAM_LOG_PATH,
  buildNginxHttpConfig,
  buildNginxStreamConfig,
} from "./nginx-builder";
import { buildDefaultPageHtml, buildForbiddenPageHtml } from "./nginx-pages";
import {
  DNS_PROVIDERS,
  signAliyunAcs3Headers,
  signBaiduBceHeaders,
  signHuaweiSdkHeaders,
  signTencentCloudTc3Headers,
  signVolcengineV4Headers,
  splitRootDomain,
} from "./dns-providers";
import { buildCertZipBuffer, parseDdnsGoYaml, shouldAutoRenewCertificate } from "./ssl-issuer";
import {
  deleteCertificateRecord,
  readServicesWorkspace,
  setCertificateAutoRenew,
  updateDefaultSiteSettings,
  upsertCertificateRecord,
  upsertProxyService,
  upsertStreamForward,
} from "./store";
import {
  closeTrafficDb,
  getLogOffset,
  insertHttpAccessLogs,
  insertStreamAccessLogs,
  queryTrafficStats,
  saveLogOffset,
} from "./traffic-db";
import type { DefaultSiteSettings, ProxyServiceConfig, StreamForwardConfig } from "./types";

describe("services / nginx-builder", () => {
  it("generates HTTP/HTTPS reverse proxy config with JSON logging, HSTS, Force HTTPS and WebSocket", () => {
    const proxies: ProxyServiceConfig[] = [
      {
        id: "svc-nas",
        name: "NAS 管理后台",
        enabled: true,
        domains: ["nas.home.example.com"],
        listenPort: 443,
        upstreamScheme: "http",
        upstreamHost: "192.168.10.20",
        upstreamPort: 5000,
        sslEnabled: true,
        sslCertId: "cert-1",
        forceHttps: true,
        http2: true,
        hsts: true,
        websocketSupport: true,
        customNginxConfig: "client_max_body_size 1024m;",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "svc-disabled",
        name: "已停用服务",
        enabled: false,
        domains: ["off.home.example.com"],
        listenPort: 80,
        upstreamScheme: "http",
        upstreamHost: "192.168.10.30",
        upstreamPort: 8080,
        sslEnabled: false,
        forceHttps: false,
        http2: false,
        hsts: false,
        websocketSupport: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const conf = buildNginxHttpConfig(proxies, new Set(["cert-1"]));
    expect(conf).toContain("log_format hnc_json escape=json");
    expect(conf).toContain("listen 80;");
    expect(conf).toContain("return 301 https://$host$request_uri;");
    expect(conf).toContain("listen 443 ssl;");
    expect(conf).toContain("http2 on;");
    expect(conf).toContain(`ssl_certificate ${NGINX_CERT_DIR}/cert-1/fullchain.pem;`);
    expect(conf).toContain(`ssl_certificate_key ${NGINX_CERT_DIR}/cert-1/privkey.pem;`);
    expect(conf).toContain("Strict-Transport-Security");
    expect(conf).toContain('set $hnc_service_id "svc-nas";');
    expect(conf).toContain(`access_log ${NGINX_HTTP_LOG_PATH} hnc_json;`);
    expect(conf).toContain("proxy_pass http://192.168.10.20:5000;");
    expect(conf).toContain("proxy_set_header Upgrade $http_upgrade;");
    expect(conf).toContain("client_max_body_size 1024m;");
    expect(conf).not.toContain("off.home.example.com");
  });

  it("generates TCP/UDP stream forwarding config with JSON logging", () => {
    const streams: StreamForwardConfig[] = [
      {
        id: "st-pg",
        name: "PostgreSQL 内网穿透",
        enabled: true,
        protocol: "tcp",
        listenPort: 15432,
        upstreamHost: "192.168.10.50",
        upstreamPort: 5432,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "st-dns",
        name: "DNS 转发",
        enabled: true,
        protocol: "both",
        listenPort: 5353,
        upstreamHost: "192.168.10.1",
        upstreamPort: 53,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const conf = buildNginxStreamConfig(streams);
    expect(conf).toContain("log_format hnc_stream_json escape=json");
    expect(conf).toContain("map $server_port $hnc_stream_id");
    expect(conf).toContain('15432 "st-pg";');
    expect(conf).toContain("listen 15432;");
    expect(conf).toContain("listen 5353;");
    expect(conf).toContain("listen 5353 udp;");
    expect(conf).toContain(`access_log ${NGINX_STREAM_LOG_PATH} hnc_stream_json;`);
    expect(conf).toContain("proxy_pass 192.168.10.50:5432;");
  });
});

describe("services / ssl-issuer ddns-go YAML parser", () => {
  it("extracts AliDNS, DNSPod and Cloudflare credentials and domains", () => {
    const sampleYaml = `
dnsconf:
  - name: "阿里云主配置"
    dns:
      name: alidns
      id: LTAI5tExampleKeyId
      secret: ExampleAliSecret
    ipv4:
      enable: true
      domains:
        - ddns-hz.example.com
    ipv6:
      enable: true
      domains:
        - nas.example.com
  - name: "Cloudflare 备用"
    dns:
      name: cloudflare
      secret: cf_api_token_123456
    ipv4:
      enable: true
      domains:
        - "*.home.example.org"
  - name: "腾讯云 DNSPod"
    dns:
      name: tencentcloud
      id: AKID_TENCENT
      secret: SECRET_TENCENT
    ipv4:
      enable: true
      domains:
        - vpn.example.net
`;
    const profiles = parseDdnsGoYaml(sampleYaml, "/root/.ddns_go_config.yaml");
    expect(profiles).toHaveLength(3);

    expect(profiles[0]).toMatchObject({
      provider: "alidns",
      sourcePath: "/root/.ddns_go_config.yaml",
      accessKeyId: "LTAI5tExampleKeyId",
      accessKeySecret: "ExampleAliSecret",
      domains: ["ddns-hz.example.com", "nas.example.com"],
    });

    expect(profiles[1]).toMatchObject({
      provider: "cloudflare",
      apiToken: "cf_api_token_123456",
      domains: ["*.home.example.org"],
    });

    expect(profiles[2]).toMatchObject({
      provider: "tencentcloud",
      accessKeyId: "AKID_TENCENT",
      accessKeySecret: "SECRET_TENCENT",
      domains: ["vpn.example.net"],
    });
  });

  it("recognizes all 9 supported DDNS-Go providers, strips custom params, and ignores unsupported providers", () => {
    expect(DNS_PROVIDERS.map((p) => p.id)).toEqual([
      "alidns",
      "aliesa",
      "tencentcloud",
      "dnspod",
      "cloudflare",
      "huaweicloud",
      "baiducloud",
      "volcengine",
      "godaddy",
    ]);

    const fullYaml = `
dnsconf:
  - dns: { name: aliesa, id: ak_esa, secret: sk_esa }
    ipv4: { domains: ["home.example.com?Line=default"] }
  - dns: { name: dnspod, id: "123456", secret: "dnspod_token" }
    ipv4: { domains: ["sub:example.cn", "@:root.example.cn", ":apex.example.cn"] }
  - dns: { name: huaweicloud, id: hw_ak, secret: hw_sk }
    ipv4: { domains: ["hw.example.com"] }
  - dns: { name: baiducloud, id: bd_ak, secret: bd_sk }
    ipv4: { domains: ["bd.example.com"] }
  - dns: { name: trafficroute, id: volc_ak, secret: volc_sk }
    ipv4: { domains: ["volc.example.com"] }
  - dns: { name: godaddy, id: gd_key, secret: gd_secret }
    ipv4: { domains: ["gd.example.com"] }
  - dns: { name: porkbun, id: pb_id, secret: pb_sk }
    ipv4: { domains: ["ignored.example.com"] }
  - dns: { name: callback, id: cb, secret: cb }
    ipv4: { domains: ["ignored2.example.com"] }
`;
    const profiles = parseDdnsGoYaml(fullYaml);
    expect(profiles.map((p) => p.provider)).toEqual([
      "aliesa",
      "dnspod",
      "huaweicloud",
      "baiducloud",
      "volcengine",
      "godaddy",
    ]);
    expect(profiles[0].domains).toEqual(["home.example.com"]);
    expect(profiles[1].domains).toEqual(["sub.example.cn", "root.example.cn", "apex.example.cn"]);
  });

  it("splits root domains and signs TC3, ACS3, Huawei, Baidu BCE, and Volcengine V4 requests", () => {
    expect(splitRootDomain("_acme-challenge.geek213.cn")).toEqual({
      rootDomain: "geek213.cn",
      rr: "_acme-challenge",
    });
    expect(splitRootDomain("_acme-challenge.a.example.com")).toEqual({
      rootDomain: "example.com",
      rr: "_acme-challenge.a",
    });
    expect(splitRootDomain("_acme-challenge.home.example.com.cn")).toEqual({
      rootDomain: "example.com.cn",
      rr: "_acme-challenge.home",
    });
    expect(splitRootDomain("_acme-challenge.home.demo.eu.org")).toEqual({
      rootDomain: "demo.eu.org",
      rr: "_acme-challenge.home",
    });

    const fixedDate = new Date("2026-12-18T00:00:00Z");

    const tc = signTencentCloudTc3Headers({
      secretId: "AKID_TEST",
      secretKey: "SK_TEST",
      action: "CreateRecord",
      payload: JSON.stringify({
        Domain: "geek213.cn",
        SubDomain: "_acme-challenge",
        RecordType: "TXT",
        RecordLine: "默认",
        Value: "token-val",
        TTL: 600,
      }),
      now: fixedDate,
    });
    expect(tc.url).toBe("https://dnspod.tencentcloudapi.com");
    expect(tc.headers["Content-Type"]).toBe("application/json");
    expect(tc.headers["X-TC-Action"]).toBe("CreateRecord");
    expect(tc.headers["X-TC-Version"]).toBe("2021-03-23");
    expect(tc.headers.Authorization).toMatch(
      /^TC3-HMAC-SHA256 Credential=AKID_TEST\/2026-12-18\/dnspod\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=[0-9a-f]{64}$/,
    );

    const esa = signAliyunAcs3Headers({
      accessKeyId: "ak",
      accessKeySecret: "sk",
      host: "esa.cn-hangzhou.aliyuncs.com",
      method: "GET",
      action: "ListSites",
      version: "2024-09-10",
      queryParams: { SiteName: "example.com" },
      now: fixedDate,
    });
    expect(esa.headers.Authorization).toMatch(/^ACS3-HMAC-SHA256 Credential=ak,/);

    const hw = signHuaweiSdkHeaders({
      accessKeyId: "hw_ak",
      accessKeySecret: "hw_sk",
      method: "GET",
      host: "dns.myhuaweicloud.com",
      path: "/v2/zones",
      queryParams: { name: "example.com" },
      now: fixedDate,
    });
    expect(hw.headers.Authorization).toMatch(/^SDK-HMAC-SHA256 Access=hw_ak,/);
    expect(hw.headers["X-Sdk-Date"]).toBe("20261218T000000Z");

    const bd = signBaiduBceHeaders({
      accessKeyId: "bd_ak",
      accessKeySecret: "bd_sk",
      method: "POST",
      host: "bcd.baidubce.com",
      path: "/v1/domain/resolve/add",
      now: fixedDate,
    });
    expect(bd.headers.Authorization).toMatch(
      /^bce-auth-v1\/bd_ak\/2026-12-18T00:00:00Z\/1800\/host\/[0-9a-f]{64}$/,
    );

    const volc = signVolcengineV4Headers({
      accessKeyId: "volc_ak",
      accessKeySecret: "volc_sk",
      method: "GET",
      action: "ListZones",
      queryParams: { Key: "example.com" },
      now: fixedDate,
    });
    expect(volc.headers.Authorization).toMatch(
      /^HMAC-SHA256 Credential=volc_ak\/20261218\/cn-north-1\/DNS\/request,/,
    );
  });

  it("evaluates 7-day auto-renewal eligibility and packages certificate ZIP archive", () => {
    const now = Date.parse("2026-12-18T00:00:00Z");
    const baseCert = {
      id: "cert-1",
      name: "demo",
      domains: ["*.example.com"],
      source: "acme" as const,
      dnsProvider: "tencentcloud" as const,
      dnsCredentials: {
        provider: "tencentcloud" as const,
        accessKeyId: "AKID",
        accessKeySecret: "SK",
      },
      autoRenew: true,
      status: "valid" as const,
      createdAt: "2026-10-01T00:00:00Z",
      updatedAt: "2026-10-01T00:00:00Z",
    };

    expect(shouldAutoRenewCertificate({ ...baseCert, notAfter: "2026-12-23T00:00:00Z" }, now)).toBe(
      true,
    );
    expect(shouldAutoRenewCertificate({ ...baseCert, notAfter: "2026-12-28T00:00:00Z" }, now)).toBe(
      false,
    );
    expect(
      shouldAutoRenewCertificate(
        { ...baseCert, autoRenew: false, notAfter: "2026-12-20T00:00:00Z" },
        now,
      ),
    ).toBe(false);
    expect(
      shouldAutoRenewCertificate(
        { ...baseCert, source: "manual", notAfter: "2026-12-20T00:00:00Z" },
        now,
      ),
    ).toBe(false);

    const zip = buildCertZipBuffer([
      { name: "fullchain.pem", content: "CERT-DATA" },
      { name: "privkey.pem", content: "KEY-DATA" },
    ]);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    expect(zip.toString("utf8")).toContain("fullchain.pem");
    expect(zip.toString("utf8")).toContain("privkey.pem");
    expect(zip.toString("utf8")).toContain("CERT-DATA");
    expect(zip.toString("utf8")).toContain("KEY-DATA");
  });
});

describe("services / log parsers & SQLite traffic-db", () => {
  let tempDir = "";
  let prevDataDir: string | undefined;

  beforeEach(() => {
    prevDataDir = process.env.DATA_DIR;
    tempDir = mkdtempSync(join(tmpdir(), "hnc-services-test-"));
    process.env.DATA_DIR = tempDir;
  });

  afterEach(() => {
    closeTrafficDb();
    if (prevDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = prevDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("parses HTTP and Stream JSON log lines accurately", () => {
    const httpLine = JSON.stringify({
      ts: "2026-12-15T10:00:00+08:00",
      service_id: "svc-nas",
      service_name: "NAS",
      domain: "nas.example.com",
      client_ip: "203.0.113.10",
      method: "GET",
      uri: "/api/files?page=1",
      status: 200,
      request_time: "0.042",
      upstream_time: "0.038",
      bytes_sent: 4096,
      request_length: 312,
      ua: "Mozilla/5.0",
      referer: "https://nas.example.com/",
    });

    const parsedHttp = parseHttpJsonLogLine(httpLine, "host-1", "杭州网关");
    expect(parsedHttp).not.toBeNull();
    expect(parsedHttp?.serviceId).toBe("svc-nas");
    expect(parsedHttp?.status).toBe(200);
    expect(parsedHttp?.requestTimeMs).toBe(42);
    expect(parsedHttp?.upstreamTimeMs).toBe(38);
    expect(parsedHttp?.bytesSent).toBe(4096);

    const streamLine = JSON.stringify({
      ts: "2026-12-15T10:01:00+08:00",
      service_id: "st-pg",
      service_name: "PostgreSQL",
      client_ip: "198.51.100.7",
      protocol: "TCP",
      status: "200",
      session_time: "1.250",
      bytes_sent: 8192,
      bytes_received: 1024,
      upstream_addr: "192.168.10.50:5432",
    });

    const parsedStream = parseStreamJsonLogLine(streamLine, "host-1", "杭州网关");
    expect(parsedStream).not.toBeNull();
    expect(parsedStream?.serviceId).toBe("st-pg");
    expect(parsedStream?.sessionTimeMs).toBe(1250);
    expect(parsedStream?.bytesSent).toBe(8192);
    expect(parsedStream?.bytesReceived).toBe(1024);
  });

  it("persists offsets, inserts logs into SQLite, and aggregates traffic stats", () => {
    expect(getLogOffset("host-1", "http")).toBeNull();
    saveLogOffset("host-1", "http", "123456", 2048);
    expect(getLogOffset("host-1", "http")).toEqual({
      inode: "123456",
      byteOffset: 2048,
    });

    const now = Date.now();
    insertHttpAccessLogs([
      {
        ts: now - 60_000,
        hostId: "host-1",
        hostName: "杭州",
        serviceId: "svc-nas",
        serviceName: "NAS",
        domain: "nas.example.com",
        clientIp: "203.0.113.10",
        method: "GET",
        uri: "/index.html",
        status: 200,
        requestTimeMs: 20,
        upstreamTimeMs: 15,
        bytesSent: 2000,
        requestLength: 200,
        userAgent: "Chrome",
        referer: "",
      },
      {
        ts: now - 30_000,
        hostId: "host-1",
        hostName: "杭州",
        serviceId: "svc-nas",
        serviceName: "NAS",
        domain: "nas.example.com",
        clientIp: "203.0.113.11",
        method: "POST",
        uri: "/api/upload",
        status: 502,
        requestTimeMs: 100,
        upstreamTimeMs: 95,
        bytesSent: 500,
        requestLength: 1024,
        userAgent: "curl/8.0",
        referer: "",
      },
    ]);

    insertStreamAccessLogs([
      {
        ts: now - 20_000,
        hostId: "host-1",
        hostName: "杭州",
        serviceId: "st-pg",
        serviceName: "PostgreSQL",
        clientIp: "198.51.100.7",
        protocol: "TCP",
        status: "200",
        sessionTimeMs: 500,
        bytesSent: 4000,
        bytesReceived: 1000,
        upstreamAddr: "192.168.10.50:5432",
      },
    ]);

    const stats = queryTrafficStats({ rangeHours: 24 });
    expect(stats.summary.totalRequests).toBe(3);
    expect(stats.summary.errorRequests).toBe(1);
    expect(stats.summary.uniqueIps).toBe(2);
    expect(stats.summary.totalBytesSent).toBe(6500);
    expect(stats.summary.totalBytesReceived).toBe(2224);
    expect(stats.summary.avgLatencyMs).toBe(60);
    expect(stats.topServices[0]?.serviceId).toBe("svc-nas");
    expect(stats.recentHttp).toHaveLength(2);
    expect(stats.recentStream).toHaveLength(1);

    const filtered = queryTrafficStats({ rangeHours: 24, search: "upload" });
    expect(filtered.summary.totalRequests).toBe(1);
    expect(filtered.recentHttp[0]?.uri).toBe("/api/upload");

    const { cert } = upsertCertificateRecord({
      name: "自动续签测试证书",
      domains: ["example.com"],
      source: "acme",
      dnsProvider: "tencentcloud",
      dnsCredentials: { provider: "tencentcloud", accessKeyId: "ak", accessKeySecret: "sk" },
    });
    expect(cert.autoRenew).toBe(true);
    const disabledState = setCertificateAutoRenew(cert.id, false);
    expect(disabledState.certificates.find((c) => c.id === cert.id)?.autoRenew).toBe(false);
  });
});

describe("services / nginx node capability probe parser", () => {
  it("marks modern Debian Nginx with SSL, HTTP/2 and dynamic stream module as ready", () => {
    const stdout = [
      "__NGINX_INSTALLED__=1",
      "__NGINX_VERSION_LINE__=nginx version: nginx/1.26.3",
      "__NGINX_V_BEGIN__",
      "nginx version: nginx/1.26.3",
      "configure arguments: --with-http_ssl_module --with-http_v2_module --with-stream=dynamic",
      "__NGINX_V_END__",
      "__NGINX_CONF_EXISTS__=1",
      "__CONF_D_INCLUDED__=1",
      "__STREAM_MOD_FILE__=1",
      "__NGINX_TEST_OK__=1",
      "__NGINX_ACTIVE__=active",
    ].join("\n");

    const cap = parseNginxCapabilityProbeOutput(stdout, "host-1", "长兴网关");
    expect(cap.ok).toBe(true);
    expect(cap.nginxInstalled).toBe(true);
    expect(cap.nginxVersion).toBe("1.26.3");
    expect(cap.versionOk).toBe(true);
    expect(cap.hasSslModule).toBe(true);
    expect(cap.hasHttp2Module).toBe(true);
    expect(cap.hasStreamModule).toBe(true);
    expect(cap.serviceActive).toBe(true);
    expect(cap.warnings).toHaveLength(0);
    expect(cap.message).toContain("nginx 1.26.3");
  });

  it("does not misreport --with-stream=dynamic as ready when libnginx-mod-stream is absent", () => {
    const dynamicMissing = parseNginxCapabilityProbeOutput(
      [
        "__NGINX_INSTALLED__=1",
        "__NGINX_VERSION_LINE__=nginx version: nginx/1.26.3",
        "__NGINX_V_BEGIN__",
        "configure arguments: --with-http_ssl_module --with-http_v2_module --with-stream=dynamic",
        "__NGINX_V_END__",
        "__NGINX_CONF_EXISTS__=1",
        "__CONF_D_INCLUDED__=1",
        "__STREAM_MOD_FILE__=0",
        "__NGINX_TEST_OK__=1",
        "__NGINX_ACTIVE__=active",
      ].join("\n"),
      "host-1b",
      "长兴网关",
    );
    expect(dynamicMissing.ok).toBe(true);
    expect(dynamicMissing.hasStreamModule).toBe(false);
    expect(dynamicMissing.warnings.some((w) => w.includes("libnginx-mod-stream"))).toBe(true);

    const staticBuiltIn = parseNginxCapabilityProbeOutput(
      [
        "__NGINX_INSTALLED__=1",
        "__NGINX_VERSION_LINE__=nginx version: nginx/1.26.3",
        "__NGINX_V_BEGIN__",
        "configure arguments: --with-http_ssl_module --with-stream --with-http_v2_module",
        "__NGINX_V_END__",
        "__NGINX_CONF_EXISTS__=1",
        "__CONF_D_INCLUDED__=1",
        "__STREAM_MOD_FILE__=0",
        "__NGINX_TEST_OK__=1",
        "__NGINX_ACTIVE__=active",
      ].join("\n"),
      "host-1c",
      "静态编译节点",
    );
    expect(staticBuiltIn.hasStreamModule).toBe(true);
    expect(staticBuiltIn.warnings).toHaveLength(0);
  });

  it("reports missing Nginx or outdated version clearly", () => {
    const notInstalled = parseNginxCapabilityProbeOutput(
      "__NGINX_INSTALLED__=0\n",
      "host-2",
      "杭州节点",
    );
    expect(notInstalled.ok).toBe(false);
    expect(notInstalled.nginxInstalled).toBe(false);
    expect(notInstalled.message).toContain("未安装 Nginx");

    const oldNginx = parseNginxCapabilityProbeOutput(
      [
        "__NGINX_INSTALLED__=1",
        "__NGINX_VERSION_LINE__=nginx version: nginx/1.14.2",
        "__NGINX_V_BEGIN__",
        "configure arguments: --with-http_ssl_module",
        "__NGINX_V_END__",
        "__NGINX_CONF_EXISTS__=1",
        "__CONF_D_INCLUDED__=1",
        "__STREAM_MOD_FILE__=0",
        "__NGINX_TEST_OK__=1",
        "__NGINX_ACTIVE__=active",
      ].join("\n"),
      "host-3",
      "旧节点",
    );
    expect(oldNginx.ok).toBe(false);
    expect(oldNginx.versionOk).toBe(false);
    expect(oldNginx.message).toContain("版本过低");
  });
});

function makeProxy(patch: Partial<ProxyServiceConfig> = {}): ProxyServiceConfig {
  return {
    id: "svc-1",
    name: "测试服务",
    enabled: true,
    domains: ["app.home.example.com"],
    listenPort: 80,
    upstreamScheme: "http",
    upstreamHost: "192.168.10.20",
    upstreamPort: 8080,
    websocketSupport: true,
    sslEnabled: false,
    forceHttps: false,
    http2: false,
    hsts: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  };
}

function makeStream(patch: Partial<StreamForwardConfig> = {}): StreamForwardConfig {
  return {
    id: "st-1",
    name: "测试转发",
    enabled: true,
    listenPort: 15432,
    protocol: "tcp",
    upstreamHost: "192.168.10.50",
    upstreamPort: 5432,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  };
}

const builtInSite: DefaultSiteSettings = { enabled: true, mode: "built-in" };

describe("services / nginx-builder default site", () => {
  it("emits catch-all default_server on 80 even with zero services", () => {
    const conf = buildNginxHttpConfig([], new Set(), { defaultSite: builtInSite });
    expect(conf).toContain("listen 80 default_server;");
    expect(conf).toContain("listen [::]:80 default_server;");
    expect(conf).toContain("server_name _;");
    expect(conf).toContain('set $hnc_service_id "default-site";');
    expect(conf).toContain("try_files /hnc-default.html =404;");
    // 无 SSL 服务时不生成 443 兜底
    expect(conf).not.toContain("listen 443 ssl default_server;");
  });

  it("disabled default site keeps legacy output", () => {
    const conf = buildNginxHttpConfig([], new Set(), {
      defaultSite: { enabled: false, mode: "built-in" },
    });
    expect(conf).not.toContain("default_server");
    expect(conf).toContain("# 当前暂无启用的 HTTP/HTTPS 反向代理服务");
    // 不传 options 的旧调用行为不变
    expect(buildNginxHttpConfig([], new Set())).toBe(conf);
  });

  it("redirect mode returns 301 to the normalized URL with injection chars neutralized", () => {
    const conf = buildNginxHttpConfig([], new Set(), {
      defaultSite: { enabled: true, mode: "redirect", redirectUrl: 'https://example.com/a";b' },
    });
    // 引号被百分号编码、分号被剥离，conf 中不出现裸注入字符
    expect(conf).toContain("return 301 https://example.com/a%22b;");
    expect(conf).not.toContain("try_files /hnc-default.html");

    const spaced = buildNginxHttpConfig([], new Set(), {
      defaultSite: { enabled: true, mode: "redirect", redirectUrl: "https://example.com/a b" },
    });
    expect(spaced).toContain("return 301 https://example.com/a%20b;");

    // 非法 URL 回落内置默认页而不是生成坏指令
    const invalid = buildNginxHttpConfig([], new Set(), {
      defaultSite: { enabled: true, mode: "redirect", redirectUrl: "not a url" },
    });
    expect(invalid).toContain("try_files /hnc-default.html =404;");
    expect(invalid).not.toContain("return 301");
  });

  it("html mode references the page file without embedding HTML into conf", () => {
    const customHtml = "<!DOCTYPE html><html><body>自定义站点</body></html>";
    const conf = buildNginxHttpConfig([], new Set(), {
      defaultSite: { enabled: true, mode: "html", customHtml },
    });
    expect(conf).toContain("try_files /hnc-default.html =404;");
    expect(conf).not.toContain("自定义站点");
    expect(buildDefaultPageHtml({ enabled: true, mode: "html", customHtml })).toBe(customHtml);
    expect(buildDefaultPageHtml(builtInSite)).toContain("默认站点");
    expect(buildForbiddenPageHtml()).toContain("403");
    expect(buildForbiddenPageHtml()).toContain("禁止访问");
  });

  it("443 default site honors explicit cert, falls back to first valid cert, degrades without certs", () => {
    const sslProxy = makeProxy({
      sslEnabled: true,
      sslCertId: "cert-1",
      listenPort: 443,
      forceHttps: true,
    });
    const certs = new Set(["cert-1", "cert-2"]);

    const explicit = buildNginxHttpConfig([sslProxy], certs, {
      defaultSite: { ...builtInSite, sslCertId: "cert-2" },
      fallbackCertId: "cert-1",
    });
    expect(explicit).toContain("listen 443 ssl default_server;");
    expect(explicit).toContain(`ssl_certificate ${NGINX_CERT_DIR}/cert-2/fullchain.pem;`);
    // 443 兜底块不加 http2（版本门槛）与 HSTS
    const defaultBlock = explicit.slice(explicit.indexOf("# Default Site"));
    expect(defaultBlock.slice(0, defaultBlock.indexOf("# Service"))).not.toContain("http2 on;");

    const fallback = buildNginxHttpConfig([sslProxy], certs, {
      defaultSite: builtInSite,
      fallbackCertId: "cert-1",
    });
    expect(fallback).toContain("listen 443 ssl default_server;");

    const noValidCert = buildNginxHttpConfig([sslProxy], new Set(), {
      defaultSite: builtInSite,
      fallbackCertId: "cert-1",
    });
    expect(noValidCert).not.toContain("listen 443 ssl default_server;");

    const noSslService = buildNginxHttpConfig([makeProxy()], certs, {
      defaultSite: builtInSite,
      fallbackCertId: "cert-1",
    });
    expect(noSslService).not.toContain("listen 443 ssl default_server;");
  });
});

describe("services / nginx-builder IP access control", () => {
  it("lan-only emits private-range allows, deny all and the friendly 403 page", () => {
    const conf = buildNginxHttpConfig(
      [makeProxy({ accessControl: { mode: "lan-only", rules: [] } })],
      new Set(),
    );
    expect(conf).toContain("allow 10.0.0.0/8;");
    expect(conf).toContain("allow 100.64.0.0/10;");
    expect(conf).toContain("allow fc00::/7;");
    expect(conf).toContain("deny all;");
    expect(conf).toContain("error_page 403 /hnc-403.html;");
    expect(conf).toContain("location = /hnc-403.html {");
    expect(conf).toContain("internal;");
  });

  it("allowlist / denylist / off modes generate matching directives", () => {
    const allow = buildNginxHttpConfig(
      [makeProxy({ accessControl: { mode: "allowlist", rules: ["203.0.113.0/24"] } })],
      new Set(),
    );
    expect(allow).toContain("allow 203.0.113.0/24;");
    expect(allow).toContain("deny all;");

    const deny = buildNginxHttpConfig(
      [makeProxy({ accessControl: { mode: "denylist", rules: ["198.51.100.7"] } })],
      new Set(),
    );
    expect(deny).toContain("deny 198.51.100.7;");
    expect(deny).toContain("allow all;");

    const off = buildNginxHttpConfig(
      [makeProxy({ accessControl: { mode: "off", rules: [] } })],
      new Set(),
    );
    expect(off).not.toContain("allow ");
    expect(off).not.toContain("deny ");
    expect(off).not.toContain("error_page 403");
  });

  it("forceHttps 80 redirect block carries no ACL (rewrite phase precedes access)", () => {
    const conf = buildNginxHttpConfig(
      [
        makeProxy({
          sslEnabled: true,
          sslCertId: "cert-1",
          listenPort: 443,
          forceHttps: true,
          accessControl: { mode: "lan-only", rules: [] },
        }),
      ],
      new Set(["cert-1"]),
    );
    const redirectBlock = conf.slice(
      conf.indexOf("# Service Redirect"),
      conf.indexOf("# Service:", conf.indexOf("# Service Redirect") + 1),
    );
    expect(redirectBlock).toContain("return 301 https://$host$request_uri;");
    expect(redirectBlock).not.toContain("allow ");
    expect(redirectBlock).not.toContain("deny ");
    // 主服务块仍有 ACL
    expect(conf).toContain("deny all;");
  });

  it("legacy records without accessControl keep the old output", () => {
    const legacy = makeProxy();
    delete legacy.accessControl;
    const conf = buildNginxHttpConfig([legacy], new Set());
    expect(conf).not.toContain("allow ");
    expect(conf).not.toContain("deny ");
    expect(conf).not.toContain("error_page 403");
  });

  it("stream TCP/UDP servers carry allow/deny; off emits none", () => {
    const conf = buildNginxStreamConfig([
      makeStream({
        protocol: "both",
        accessControl: { mode: "allowlist", rules: ["192.168.10.0/24"] },
      }),
    ]);
    expect(conf.match(/allow 192\.168\.10\.0\/24;/g)).toHaveLength(2);
    expect(conf.match(/deny all;/g)).toHaveLength(2);

    const off = buildNginxStreamConfig([makeStream()]);
    expect(off).not.toContain("allow ");
    expect(off).not.toContain("deny ");
  });
});

describe("services / store access control & default site persistence", () => {
  let tempDir = "";
  let prevDataDir: string | undefined;

  beforeEach(() => {
    prevDataDir = process.env.DATA_DIR;
    tempDir = mkdtempSync(join(tmpdir(), "hnc-services-acl-test-"));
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

  const proxyInput = {
    name: "NAS",
    domains: ["nas.example.com"],
    upstreamHost: "192.168.10.20",
    upstreamPort: 5000,
  };

  it("rejects invalid access control on proxy and stream upsert", () => {
    expect(() =>
      upsertProxyService({ ...proxyInput, accessControl: { mode: "allowlist", rules: ["bad"] } }),
    ).toThrow("IP/CIDR 格式无效");
    expect(() =>
      upsertProxyService({ ...proxyInput, accessControl: { mode: "allowlist", rules: [] } }),
    ).toThrow("白名单至少需要一条");
    expect(() =>
      upsertStreamForward({
        name: "RDP",
        listenPort: 13389,
        upstreamHost: "192.168.10.50",
        upstreamPort: 3389,
        accessControl: { mode: "denylist", rules: [] },
      }),
    ).toThrow("黑名单至少需要一条");
  });

  it("round-trips access control through toggle-style full upserts", () => {
    const { proxy } = upsertProxyService({
      ...proxyInput,
      accessControl: { mode: "allowlist", rules: ["192.168.10.0/24"] },
    });
    expect(proxy.accessControl).toEqual({ mode: "allowlist", rules: ["192.168.10.0/24"] });

    // 模拟启用/停用：{...proxy, enabled: !enabled} 整体提交
    const toggled = upsertProxyService({ ...proxy, enabled: !proxy.enabled });
    expect(toggled.proxy.enabled).toBe(false);
    expect(toggled.proxy.accessControl).toEqual({
      mode: "allowlist",
      rules: ["192.168.10.0/24"],
    });

    // 缺省 accessControl 时保留已有值
    const kept = upsertProxyService({ ...proxyInput, id: proxy.id });
    expect(kept.proxy.accessControl).toEqual({
      mode: "allowlist",
      rules: ["192.168.10.0/24"],
    });

    const { stream } = upsertStreamForward({
      name: "RDP",
      listenPort: 13389,
      upstreamHost: "192.168.10.50",
      upstreamPort: 3389,
      accessControl: { mode: "lan-only", rules: [] },
    });
    expect(readServicesWorkspace().streams.find((s) => s.id === stream.id)?.accessControl).toEqual({
      mode: "lan-only",
      rules: [],
    });
  });

  it("normalizes legacy JSON lacking defaultSite and accessControl", () => {
    writeFileSync(
      join(tempDir, "services-gateway.json"),
      JSON.stringify({
        version: 1,
        targetHostIds: [],
        proxies: [{ ...proxyInput, id: "legacy-1", enabled: true, listenPort: 80 }],
        streams: [],
        certificates: [],
      }),
      "utf8",
    );
    const state = readServicesWorkspace();
    expect(state.defaultSite).toEqual({
      enabled: true,
      mode: "built-in",
      customHtml: undefined,
      redirectUrl: undefined,
      sslCertId: undefined,
    });
    expect(state.proxies[0]?.accessControl).toEqual({ mode: "off", rules: [] });
  });

  it("updateDefaultSiteSettings validates and keeps drafts across mode switches", () => {
    expect(() => updateDefaultSiteSettings({ mode: "redirect", redirectUrl: "nope" })).toThrow(
      "http/https",
    );
    expect(() =>
      updateDefaultSiteSettings({ mode: "html", customHtml: "x".repeat(64 * 1024 + 1) }),
    ).toThrow("64KB");
    expect(() => updateDefaultSiteSettings({ mode: "built-in", sslCertId: "ghost" })).toThrow(
      "默认证书不存在",
    );

    updateDefaultSiteSettings({ mode: "html", customHtml: "<p>draft</p>" });
    const switched = updateDefaultSiteSettings({
      mode: "redirect",
      redirectUrl: "https://example.com/",
      customHtml: "<p>draft</p>",
    });
    expect(switched.defaultSite.mode).toBe("redirect");
    expect(switched.defaultSite.customHtml).toBe("<p>draft</p>");
  });

  it("deleting a certificate clears defaultSite.sslCertId", () => {
    const { cert } = upsertCertificateRecord({
      name: "默认证书",
      domains: ["example.com"],
      source: "manual",
    });
    updateDefaultSiteSettings({ mode: "built-in", sslCertId: cert.id });
    expect(readServicesWorkspace().defaultSite.sslCertId).toBe(cert.id);
    const after = deleteCertificateRecord(cert.id);
    expect(after.defaultSite.sslCertId).toBeUndefined();
  });
});
