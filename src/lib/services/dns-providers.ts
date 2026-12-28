import { createHash, createHmac, randomBytes } from "node:crypto";

import {
  DNS_PROVIDERS,
  getDnsProviderLabel,
  getDnsProviderMeta,
  isSupportedDnsProvider,
  resolveDdnsGoProvider,
  type DnsProviderMeta,
} from "./dns-provider-meta";
import type { DnsProviderCredentials } from "./types";

export {
  DNS_PROVIDERS,
  getDnsProviderLabel,
  getDnsProviderMeta,
  isSupportedDnsProvider,
  resolveDdnsGoProvider,
  type DnsProviderMeta,
};

const SECOND_LEVEL_SUFFIXES = new Set([
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "ac.cn",
  "co.uk",
  "org.uk",
  "me.uk",
  "ac.uk",
  "gov.uk",
  "com.hk",
  "org.hk",
  "net.hk",
  "edu.hk",
  "com.tw",
  "org.tw",
  "net.tw",
  "idv.tw",
  "com.mo",
  "co.jp",
  "ne.jp",
  "or.jp",
  "ac.jp",
  "com.au",
  "org.au",
  "net.au",
  "co.nz",
  "co.kr",
  "com.sg",
  "com.my",
  "eu.org",
  "com.br",
  "co.in",
  "co.za",
]);

/**
 * 拆分根域名与主机记录 RR（兼容 `.com.cn` 等常见二级公共后缀）。
 * 例如 `_acme-challenge.a.example.com` -> `{ rootDomain: "example.com", rr: "_acme-challenge.a" }`
 */
export function splitRootDomain(fqdn: string): { rootDomain: string; rr: string } {
  const clean = fqdn.replace(/\.$/, "").toLowerCase();
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) {
    return { rootDomain: clean, rr: "@" };
  }
  const lastTwo = parts.slice(-2).join(".");
  const rootLabelCount = SECOND_LEVEL_SUFFIXES.has(lastTwo) && parts.length >= 3 ? 3 : 2;
  if (parts.length <= rootLabelCount) {
    return { rootDomain: clean, rr: "@" };
  }
  const rootDomain = parts.slice(-rootLabelCount).join(".");
  const rr = parts.slice(0, -rootLabelCount).join(".");
  return { rootDomain, rr };
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str)
    .replaceAll("!", "%21")
    .replaceAll("'", "%27")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("*", "%2A");
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function hmacSha256Hex(key: string | Buffer, data: string): string {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}

function formatIsoBasicUtc(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

// ============================================================================
// 1. 阿里云 DNS (AliDNS — HMAC-SHA1 RPC)
// ============================================================================

async function aliDnsRequest(
  accessKeyId: string,
  accessKeySecret: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const allParams: Record<string, string> = {
    Format: "JSON",
    Version: "2015-01-09",
    AccessKeyId: accessKeyId.trim(),
    SignatureMethod: "HMAC-SHA1",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    SignatureVersion: "1.0",
    SignatureNonce: randomBytes(8).toString("hex"),
    ...params,
  };

  const canonicalQuery = Object.keys(allParams)
    .toSorted()
    .map((k) => `${rfc3986Encode(k)}=${rfc3986Encode(allParams[k])}`)
    .join("&");

  const stringToSign = `GET&%2F&${rfc3986Encode(canonicalQuery)}`;
  const signature = createHmac("sha1", `${accessKeySecret.trim()}&`)
    .update(stringToSign)
    .digest("base64");

  const url = `https://alidns.aliyuncs.com/?${canonicalQuery}&Signature=${rfc3986Encode(signature)}`;
  const res = await fetch(url);
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const msg = typeof data.Message === "string" ? data.Message : String(res.status);
    throw new Error(`阿里云 DNS API 错误: ${msg}`);
  }
  return data;
}

// ============================================================================
// 2. 阿里云 ESA (ACS3-HMAC-SHA256, Version 2024-09-10)
// ============================================================================

export function signAliyunAcs3Headers(options: {
  accessKeyId: string;
  accessKeySecret: string;
  host: string;
  method: "GET" | "POST";
  action: string;
  version: string;
  queryParams?: Record<string, string>;
  body?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const now = options.now ?? new Date();
  const isoDate = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const nonce = randomBytes(8).toString("hex");
  const bodyStr = options.body ?? "";
  const payloadHash = sha256Hex(bodyStr);

  const qEntries = Object.entries(options.queryParams ?? {}).toSorted(([a], [b]) =>
    a.localeCompare(b),
  );
  const canonicalQuery = qEntries
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join("&");

  const headersToSign: Record<string, string> = {
    host: options.host,
    "x-acs-action": options.action,
    "x-acs-content-sha256": payloadHash,
    "x-acs-date": isoDate,
    "x-acs-signature-nonce": nonce,
    "x-acs-version": options.version,
  };
  if (bodyStr) {
    headersToSign["content-type"] = "application/x-www-form-urlencoded";
  }

  const sortedHeaderKeys = Object.keys(headersToSign).toSorted();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headersToSign[k]}\n`).join("");
  const signedHeaders = sortedHeaderKeys.join(";");
  const canonicalRequest = [
    options.method,
    "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const stringToSign = `ACS3-HMAC-SHA256\n${sha256Hex(canonicalRequest)}`;
  const signature = hmacSha256Hex(options.accessKeySecret.trim(), stringToSign);
  const authorization = `ACS3-HMAC-SHA256 Credential=${options.accessKeyId.trim()},SignedHeaders=${signedHeaders},Signature=${signature}`;

  const url = `https://${options.host}/${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return {
    url,
    headers: {
      ...headersToSign,
      Authorization: authorization,
    },
  };
}

async function aliEsaRequest(
  accessKeyId: string,
  accessKeySecret: string,
  method: "GET" | "POST",
  action: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const host = "esa.cn-hangzhou.aliyuncs.com";
  // 参考 DDNS-Go (dns/aliesa.go): ESA OpenAPI 2024-09-10 的参数通过 URL Query 传递
  const signed = signAliyunAcs3Headers({
    accessKeyId,
    accessKeySecret,
    host,
    method,
    action,
    version: "2024-09-10",
    queryParams: params,
    body: "",
  });

  const res = await fetch(signed.url, { method, headers: signed.headers });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  if (!res.ok || data.Code) {
    const code =
      typeof data.Code === "string" || typeof data.Code === "number"
        ? String(data.Code)
        : String(res.status);
    const msg = typeof data.Message === "string" ? data.Message : String(res.status);
    throw new Error(`阿里云 ESA API 错误 (${code}): ${msg}`);
  }
  return data;
}

// ============================================================================
// 3. 腾讯云 (TC3-HMAC-SHA256, dnspod.tencentcloudapi.com — 参考 DDNS-Go util/tencent_cloud_signer.go)
// ============================================================================

export function signTencentCloudTc3Headers(options: {
  secretId: string;
  secretKey: string;
  action: string;
  payload: string;
  service?: string;
  version?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const service = options.service ?? "dnspod";
  const host = `${service}.tencentcloudapi.com`;
  const version = options.version ?? "2021-03-23";
  const now = options.now ?? new Date();
  const timestamp = Math.floor(now.getTime() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const hashedPayload = sha256Hex(options.payload);

  // 与 DDNS-Go util/tencent_cloud_signer.go 保持完全一致
  const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-tc-action:${options.action.toLowerCase()}\n`;
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${hashedPayload}`;

  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = `TC3-HMAC-SHA256\n${timestamp}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

  const kDate = hmacSha256(`TC3${options.secretKey.trim()}`, date);
  const kService = hmacSha256(kDate, service);
  const kSigning = hmacSha256(kService, "tc3_request");
  const signature = hmacSha256Hex(kSigning, stringToSign);

  const authHeader = `TC3-HMAC-SHA256 Credential=${options.secretId.trim()}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `https://${host}`,
    headers: {
      "Content-Type": "application/json",
      Host: host,
      "X-TC-Action": options.action,
      "X-TC-Version": version,
      "X-TC-Timestamp": String(timestamp),
      Authorization: authHeader,
    },
  };
}

async function tencentDnsRequest(
  secretId: string,
  secretKey: string,
  action: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const bodyStr = JSON.stringify(payload);
  const signed = signTencentCloudTc3Headers({
    secretId,
    secretKey,
    action,
    payload: bodyStr,
  });

  const res = await fetch(signed.url, {
    method: "POST",
    headers: signed.headers,
    body: bodyStr,
  });

  const text = await res.text();
  let data: { Response?: Record<string, unknown> } = {};
  try {
    data = (text ? JSON.parse(text) : {}) as { Response?: Record<string, unknown> };
  } catch {
    if (!res.ok) {
      throw new Error(`腾讯云 DNS API HTTP 错误 (${res.status}): ${text.slice(0, 200)}`);
    }
  }
  const resp = data.Response ?? {};
  if (!res.ok || resp.Error) {
    const errObj = resp.Error as { Code?: string; Message?: string } | undefined;
    const code = errObj?.Code ? ` (${errObj.Code})` : !res.ok ? ` (${res.status})` : "";
    throw new Error(`腾讯云 DNS API 错误${code}: ${errObj?.Message ?? "未知错误"}`);
  }
  return resp;
}

// ============================================================================
// 4. DnsPod 原生 Token API (dnsapi.cn, login_token=ID,Token)
// ============================================================================

async function dnspodTokenApiRequest(
  id: string,
  token: string,
  endpoint: "Record.Create" | "Record.Remove",
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const form = new URLSearchParams({
    login_token: `${id.trim()},${token.trim()}`,
    format: "json",
    lang: "cn",
    ...params,
  });

  const res = await fetch(`https://dnsapi.cn/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "home-network-console/1.0 (acme-dns01)",
    },
    body: form.toString(),
  });

  const data = (await res.json()) as {
    status?: { code?: string; message?: string };
    record?: { id?: string | number };
  };

  if (!res.ok || data.status?.code !== "1") {
    throw new Error(
      `DNSPod API 错误 (${data.status?.code ?? res.status}): ${data.status?.message ?? "未知错误"}`,
    );
  }
  return data as unknown as Record<string, unknown>;
}

// ============================================================================
// 5. Cloudflare (Bearer API Token)
// ============================================================================

async function cfRequest<T>(
  token: string,
  apiPath: string,
  init: RequestInit = {},
): Promise<{ success: boolean; result: T; errors?: Array<{ message?: string }> }> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token.trim()}`);
  headers.set("Content-Type", "application/json");
  const res = await fetch(`https://api.cloudflare.com/client/v4${apiPath}`, {
    ...init,
    headers,
  });
  return (await res.json()) as {
    success: boolean;
    result: T;
    errors?: Array<{ message?: string }>;
  };
}

// ============================================================================
// 6. 华为云 DNS (SDK-HMAC-SHA256, dns.myhuaweicloud.com)
// ============================================================================

export function signHuaweiSdkHeaders(options: {
  accessKeyId: string;
  accessKeySecret: string;
  method: "GET" | "POST" | "DELETE";
  host: string;
  path: string;
  queryParams?: Record<string, string>;
  body?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const now = options.now ?? new Date();
  const sdkDate = formatIsoBasicUtc(now);
  const bodyStr = options.body ?? "";
  const canonicalUri = options.path.endsWith("/") ? options.path : `${options.path}/`;
  const canonicalQuery = Object.entries(options.queryParams ?? {})
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join("&");

  const headersToSign: Record<string, string> = {
    "content-type": "application/json",
    host: options.host,
    "x-sdk-date": sdkDate,
  };
  const sortedKeys = Object.keys(headersToSign).toSorted();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    options.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    sha256Hex(bodyStr),
  ].join("\n");

  const stringToSign = `SDK-HMAC-SHA256\n${sdkDate}\n${sha256Hex(canonicalRequest)}`;
  const signature = hmacSha256Hex(options.accessKeySecret.trim(), stringToSign);
  const authorization = `SDK-HMAC-SHA256 Access=${options.accessKeyId.trim()}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const url = `https://${options.host}${options.path}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return {
    url,
    headers: {
      "Content-Type": "application/json",
      Host: options.host,
      "X-Sdk-Date": sdkDate,
      Authorization: authorization,
    },
  };
}

async function huaweiDnsRequest(
  accessKeyId: string,
  accessKeySecret: string,
  method: "GET" | "POST" | "DELETE",
  apiPath: string,
  queryParams?: Record<string, string>,
  payload?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const body = payload ? JSON.stringify(payload) : "";
  const signed = signHuaweiSdkHeaders({
    accessKeyId,
    accessKeySecret,
    method,
    host: "dns.myhuaweicloud.com",
    path: apiPath,
    queryParams,
    body,
  });

  const init: RequestInit = { method, headers: signed.headers };
  if (method === "POST") init.body = body;
  const res = await fetch(signed.url, init);
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof data.message === "string"
        ? data.message
        : typeof data.error_msg === "string"
          ? data.error_msg
          : String(res.status);
    throw new Error(`华为云 DNS API 错误 (${res.status}): ${msg}`);
  }
  return data;
}

// ============================================================================
// 7. 百度云域名服务 BCD (bce-auth-v1, bcd.baidubce.com — 参考 DDNS-Go dns/baidu.go)
// ============================================================================

export function signBaiduBceHeaders(options: {
  accessKeyId: string;
  accessKeySecret: string;
  method: "GET" | "POST" | "DELETE";
  host: string;
  path: string;
  queryParams?: Record<string, string>;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const authStringPrefix = `bce-auth-v1/${options.accessKeyId.trim()}/${timestamp}/1800`;
  const signingKey = hmacSha256Hex(options.accessKeySecret.trim(), authStringPrefix);

  const canonicalUri = options.path
    .split("/")
    .map((seg) => rfc3986Encode(seg))
    .join("/");
  const canonicalQuery = Object.entries(options.queryParams ?? {})
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join("&");

  // 与 DDNS-Go util/baidu_signer.go 保持一致：仅对 host 签名
  const canonicalHeaders = `host:${rfc3986Encode(options.host)}`;
  const signedHeaders = "host";
  const canonicalRequest = [options.method, canonicalUri, canonicalQuery, canonicalHeaders].join(
    "\n",
  );

  const signature = hmacSha256Hex(signingKey, canonicalRequest);
  const authorization = `${authStringPrefix}/${signedHeaders}/${signature}`;

  const url = `https://${options.host}${options.path}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return {
    url,
    headers: {
      Host: options.host,
      "Content-Type": "application/json; charset=utf-8",
      Authorization: authorization,
    },
  };
}

async function baiduDnsRequest(
  accessKeyId: string,
  accessKeySecret: string,
  method: "GET" | "POST" | "DELETE",
  apiPath: string,
  queryParams?: Record<string, string>,
  payload?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const signed = signBaiduBceHeaders({
    accessKeyId,
    accessKeySecret,
    method,
    host: "bcd.baidubce.com",
    path: apiPath,
    queryParams,
  });

  const init: RequestInit = { method, headers: signed.headers };
  if (payload && method === "POST") init.body = JSON.stringify(payload);
  const res = await fetch(signed.url, init);
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  if (!res.ok) {
    const msg = typeof data.message === "string" ? data.message : String(res.status);
    throw new Error(`百度云 DNS API 错误 (${res.status}): ${msg}`);
  }
  return data;
}

// ============================================================================
// 8. 火山引擎 TrafficRoute DNS (Volcengine V4 HMAC-SHA256, open.volcengineapi.com)
// ============================================================================

export function signVolcengineV4Headers(options: {
  accessKeyId: string;
  accessKeySecret: string;
  method: "GET" | "POST";
  action: string;
  version?: string;
  queryParams?: Record<string, string>;
  body?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const host = "open.volcengineapi.com";
  const region = "cn-north-1";
  const service = "DNS";
  const version = options.version ?? "2018-08-01";
  const now = options.now ?? new Date();
  const xDate = formatIsoBasicUtc(now);
  const shortDate = xDate.slice(0, 8);
  const bodyStr = options.body ?? "";
  const contentSha256 = sha256Hex(bodyStr);

  const allQuery: Record<string, string> = {
    Action: options.action,
    Version: version,
    ...options.queryParams,
  };
  const canonicalQuery = Object.entries(allQuery)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join("&");

  const headersToSign: Record<string, string> = {
    "content-type": "application/json",
    host,
    "x-content-sha256": contentSha256,
    "x-date": xDate,
  };
  const sortedKeys = Object.keys(headersToSign).toSorted();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    options.method,
    "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    contentSha256,
  ].join("\n");

  const credentialScope = `${shortDate}/${region}/${service}/request`;
  const stringToSign = `HMAC-SHA256\n${xDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

  const kDate = hmacSha256(options.accessKeySecret.trim(), shortDate);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "request");
  const signature = hmacSha256Hex(kSigning, stringToSign);

  const authorization = `HMAC-SHA256 Credential=${options.accessKeyId.trim()}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `https://${host}/?${canonicalQuery}`,
    headers: {
      "Content-Type": "application/json",
      Host: host,
      "X-Date": xDate,
      "X-Content-Sha256": contentSha256,
      Authorization: authorization,
    },
  };
}

async function volcengineDnsRequest(
  accessKeyId: string,
  accessKeySecret: string,
  method: "GET" | "POST",
  action: string,
  queryParams?: Record<string, string>,
  payload?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const body = payload ? JSON.stringify(payload) : "";
  const signed = signVolcengineV4Headers({
    accessKeyId,
    accessKeySecret,
    method,
    action,
    queryParams,
    body,
  });

  const init: RequestInit = { method, headers: signed.headers };
  if (method === "POST") init.body = body;
  const res = await fetch(signed.url, init);
  const data = (await res.json()) as {
    ResponseMetadata?: { Error?: { Code?: string; Message?: string } };
    Result?: Record<string, unknown>;
  };
  const err = data.ResponseMetadata?.Error;
  if (!res.ok || err) {
    throw new Error(
      `火山引擎 DNS API 错误 (${err?.Code ?? res.status}): ${err?.Message ?? "未知错误"}`,
    );
  }
  return data.Result ?? {};
}

// ============================================================================
// 9. GoDaddy (优先 v3 Bearer Token，兼容旧版 v1 sso-key — 参考 DDNS-Go dns/godaddy.go)
// ============================================================================

async function godaddyV3Request<T>(
  token: string,
  apiPath: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token.trim()}`);
  headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");

  const res = await fetch(`https://api.godaddy.com/v3/domains/zones${apiPath}`, {
    ...init,
    headers,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = String(res.status);
    try {
      const parsed = JSON.parse(text) as { message?: string };
      if (parsed.message) msg = parsed.message;
    } catch {
      if (text) msg = text.slice(0, 200);
    }
    throw new Error(`GoDaddy v3 API 错误 (${res.status}): ${msg}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

async function godaddyRequest<T>(
  key: string,
  secret: string,
  apiPath: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `sso-key ${key.trim()}:${secret.trim()}`);
  headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");

  const res = await fetch(`https://api.godaddy.com/v1${apiPath}`, {
    ...init,
    headers,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = String(res.status);
    try {
      const parsed = JSON.parse(text) as { message?: string };
      if (parsed.message) msg = parsed.message;
    } catch {
      if (text) msg = text.slice(0, 200);
    }
    throw new Error(`GoDaddy API 错误 (${res.status}): ${msg}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

// ============================================================================
// 统一 DNS-01 TXT 记录创建与清理入口
// ============================================================================

function requireKeyPair(
  creds: DnsProviderCredentials,
  providerLabel: string,
): { id: string; secret: string } {
  const id = creds.accessKeyId?.trim();
  const secret = creds.accessKeySecret?.trim();
  if (!id || !secret) {
    throw new Error(`缺少 ${providerLabel} 凭证（ID / Secret）。`);
  }
  return { id, secret };
}

/**
 * 为指定 FQDN 创建 ACME DNS-01 TXT 记录，并返回对应的清理函数。
 */
export async function createDns01TxtRecord(
  creds: DnsProviderCredentials,
  fqdn: string,
  value: string,
): Promise<() => Promise<void>> {
  const { rootDomain, rr } = splitRootDomain(fqdn);

  switch (creds.provider) {
    case "alidns": {
      const { id, secret } = requireKeyPair(creds, "阿里云 DNS");
      const created = await aliDnsRequest(id, secret, {
        Action: "AddDomainRecord",
        DomainName: rootDomain,
        RR: rr,
        Type: "TXT",
        Value: value,
        TTL: "600",
      });
      const recordId =
        typeof created.RecordId === "string" || typeof created.RecordId === "number"
          ? String(created.RecordId)
          : "";
      return async () => {
        if (recordId) {
          await aliDnsRequest(id, secret, {
            Action: "DeleteDomainRecord",
            RecordId: recordId,
          }).catch(() => {});
        }
      };
    }

    case "aliesa": {
      const { id, secret } = requireKeyPair(creds, "阿里云 ESA");
      const sitesRes = await aliEsaRequest(id, secret, "GET", "ListSites", {
        SiteName: rootDomain,
        SiteSearchType: "exact",
      });
      const sites = Array.isArray(sitesRes.Sites)
        ? (sitesRes.Sites as Array<{ SiteId?: number | string; SiteName?: string }>)
        : [];
      const siteId =
        sites.find((s) => s.SiteName?.toLowerCase() === rootDomain)?.SiteId ?? sites[0]?.SiteId;
      if (!siteId) {
        throw new Error(`阿里云 ESA 中未找到站点：${rootDomain}`);
      }
      const created = await aliEsaRequest(id, secret, "POST", "CreateRecord", {
        SiteId: String(siteId),
        RecordName: fqdn.replace(/\.$/, ""),
        Type: "TXT",
        Data: JSON.stringify({ Value: value }),
        Ttl: "600",
      });
      const recordId =
        typeof created.RecordId === "string" || typeof created.RecordId === "number"
          ? String(created.RecordId)
          : "";
      return async () => {
        if (recordId) {
          await aliEsaRequest(id, secret, "POST", "DeleteRecord", {
            RecordId: recordId,
          }).catch(() => {});
        }
      };
    }

    case "tencentcloud": {
      const { id, secret } = requireKeyPair(creds, "腾讯云");
      const created = await tencentDnsRequest(id, secret, "CreateRecord", {
        Domain: rootDomain,
        SubDomain: rr,
        RecordType: "TXT",
        RecordLine: "默认",
        Value: value,
        TTL: 600,
      });
      const recordId = Number(created.RecordId ?? 0);
      return async () => {
        if (recordId > 0) {
          await tencentDnsRequest(id, secret, "DeleteRecord", {
            Domain: rootDomain,
            RecordId: recordId,
          }).catch(() => {});
        }
      };
    }

    case "dnspod": {
      const { id, secret } = requireKeyPair(creds, "DnsPod");
      // 兼容旧保存的腾讯云 AKID 凭证，非纯数字自动走腾讯云 API 3.0
      if (!/^\d+$/.test(id)) {
        const created = await tencentDnsRequest(id, secret, "CreateRecord", {
          Domain: rootDomain,
          SubDomain: rr,
          RecordType: "TXT",
          RecordLine: "默认",
          Value: value,
          TTL: 600,
        });
        const recordId = Number(created.RecordId ?? 0);
        return async () => {
          if (recordId > 0) {
            await tencentDnsRequest(id, secret, "DeleteRecord", {
              Domain: rootDomain,
              RecordId: recordId,
            }).catch(() => {});
          }
        };
      }

      const created = await dnspodTokenApiRequest(id, secret, "Record.Create", {
        domain: rootDomain,
        sub_domain: rr,
        record_type: "TXT",
        record_line: "默认",
        value,
        ttl: "600",
      });
      const recordObj = created.record as { id?: string | number } | undefined;
      const recordId =
        typeof recordObj?.id === "string" || typeof recordObj?.id === "number"
          ? String(recordObj.id)
          : "";
      return async () => {
        if (recordId) {
          await dnspodTokenApiRequest(id, secret, "Record.Remove", {
            domain: rootDomain,
            record_id: recordId,
          }).catch(() => {});
        }
      };
    }

    case "cloudflare": {
      const token = creds.apiToken?.trim() || creds.accessKeySecret?.trim();
      if (!token) throw new Error("缺少 Cloudflare API Token。");
      const zoneRes = await cfRequest<Array<{ id: string }>>(
        token,
        `/zones?name=${encodeURIComponent(rootDomain)}`,
      );
      const zoneId = zoneRes.result?.[0]?.id;
      if (!zoneId) throw new Error(`Cloudflare 中未找到域名 Zone：${rootDomain}`);

      const created = await cfRequest<{ id: string }>(token, `/zones/${zoneId}/dns_records`, {
        method: "POST",
        body: JSON.stringify({ type: "TXT", name: fqdn, content: value, ttl: 120 }),
      });
      if (!created.success || !created.result?.id) {
        throw new Error(`Cloudflare 创建 TXT 记录失败: ${created.errors?.[0]?.message ?? ""}`);
      }
      const recordId = created.result.id;
      return async () => {
        await cfRequest(token, `/zones/${zoneId}/dns_records/${recordId}`, {
          method: "DELETE",
        }).catch(() => {});
      };
    }

    case "huaweicloud": {
      const { id, secret } = requireKeyPair(creds, "华为云");
      const zoneRes = await huaweiDnsRequest(id, secret, "GET", "/v2/zones", {
        name: rootDomain,
      });
      const zones = Array.isArray(zoneRes.zones)
        ? (zoneRes.zones as Array<{ id?: string; name?: string }>)
        : [];
      const zoneId =
        zones.find((z) => z.name?.toLowerCase() === `${rootDomain}.`)?.id ?? zones[0]?.id;
      if (!zoneId) {
        throw new Error(`华为云 DNS 中未找到域名 Zone：${rootDomain}`);
      }

      const fqdnDot = fqdn.endsWith(".") ? fqdn : `${fqdn}.`;
      // 参考 DDNS-Go (dns/huawei.go): 使用 /v2.1/zones/{zone_id}/recordsets
      const created = await huaweiDnsRequest(
        id,
        secret,
        "POST",
        `/v2.1/zones/${zoneId}/recordsets`,
        undefined,
        {
          name: fqdnDot,
          type: "TXT",
          ttl: 300,
          records: [`"${value}"`],
        },
      );
      const recordsetId = typeof created.id === "string" ? created.id : "";
      return async () => {
        if (recordsetId) {
          await huaweiDnsRequest(
            id,
            secret,
            "DELETE",
            `/v2.1/zones/${zoneId}/recordsets/${recordsetId}`,
          ).catch(() => {});
        }
      };
    }

    case "baiducloud": {
      const { id, secret } = requireKeyPair(creds, "百度云");
      // 参考 DDNS-Go (dns/baidu.go): 百度智能云 BCD 接口 bcd.baidubce.com
      await baiduDnsRequest(id, secret, "POST", "/v1/domain/resolve/add", undefined, {
        domain: rr,
        rdType: "TXT",
        ttl: 300,
        rdata: value,
        zoneName: rootDomain,
      });
      return async () => {
        try {
          const listRes = await baiduDnsRequest(
            id,
            secret,
            "POST",
            "/v1/domain/resolve/list",
            undefined,
            {
              domain: rootDomain,
              pageNum: 1,
              pageSize: 1000,
            },
          );
          const records = Array.isArray(listRes.result)
            ? (listRes.result as Array<{
                recordId?: number;
                domain?: string;
                rdtype?: string;
                rdata?: string;
              }>)
            : [];
          const target = records.find(
            (r) =>
              r.domain === rr &&
              r.rdtype?.toUpperCase() === "TXT" &&
              (r.rdata === value || r.rdata === `"${value}"`),
          );
          if (typeof target?.recordId === "number") {
            await baiduDnsRequest(id, secret, "POST", "/v1/domain/resolve/delete", undefined, {
              zoneName: rootDomain,
              recordId: target.recordId,
            });
          }
        } catch {
          // ignore cleanup errors
        }
      };
    }

    case "volcengine": {
      const { id, secret } = requireKeyPair(creds, "火山引擎");
      const zoneRes = await volcengineDnsRequest(id, secret, "GET", "ListZones", {
        Key: rootDomain,
      });
      const zones = Array.isArray(zoneRes.Zones)
        ? (zoneRes.Zones as Array<{ ZID?: number | string; ZoneName?: string }>)
        : [];
      const zid = zones.find((z) => z.ZoneName?.toLowerCase() === rootDomain)?.ZID ?? zones[0]?.ZID;
      if (!zid) {
        throw new Error(`火山引擎 TrafficRoute 中未找到域名：${rootDomain}`);
      }

      const created = await volcengineDnsRequest(id, secret, "POST", "CreateRecord", undefined, {
        ZID: Number(zid),
        Host: rr,
        Type: "TXT",
        Value: value,
        TTL: 600,
        Line: "default",
      });
      const recordId =
        typeof created.RecordID === "string" || typeof created.RecordID === "number"
          ? String(created.RecordID)
          : "";
      return async () => {
        if (recordId) {
          await volcengineDnsRequest(id, secret, "POST", "DeleteRecord", undefined, {
            RecordID: recordId,
          }).catch(() => {});
        }
      };
    }

    case "godaddy": {
      const key = creds.accessKeyId?.trim() ?? "";
      const secret = creds.accessKeySecret?.trim() ?? "";
      const v3Token =
        creds.apiToken?.trim() || (secret.startsWith("gd_") || (!key && secret) ? secret : "");

      // 参考 DDNS-Go (dns/godaddy.go): GoDaddy v3 使用 Bearer Personal Access Token（以 gd_ 开头，无需 Key）
      if (v3Token) {
        const zonePath = `/${encodeURIComponent(rootDomain)}/dns-records`;
        const created = await godaddyV3Request<{ recordId?: string }>(v3Token, zonePath, {
          method: "POST",
          body: JSON.stringify({
            type: "TXT",
            name: rr,
            data: value,
            ttl: 600,
          }),
        });
        let recordId = typeof created.recordId === "string" ? created.recordId : "";
        return async () => {
          try {
            if (!recordId) {
              const listed = await godaddyV3Request<
                | { items?: Array<{ recordId?: string; data?: string }> }
                | Array<{ recordId?: string; data?: string }>
              >(v3Token, `${zonePath}?type=TXT&name=${encodeURIComponent(rr)}&page=1&pageSize=100`);
              const items = Array.isArray(listed) ? listed : (listed.items ?? []);
              recordId = items.find((r) => r.data === value)?.recordId ?? "";
            }
            if (recordId) {
              await godaddyV3Request(v3Token, `${zonePath}/${encodeURIComponent(recordId)}`, {
                method: "DELETE",
              });
            }
          } catch {
            // ignore cleanup errors
          }
        };
      }

      // 兼容旧版 GoDaddy v1 sso-key (Key + Secret)
      const { id, secret: v1Secret } = requireKeyPair(creds, "GoDaddy");
      await godaddyRequest(id, v1Secret, `/domains/${encodeURIComponent(rootDomain)}/records`, {
        method: "PATCH",
        body: JSON.stringify([
          {
            type: "TXT",
            name: rr,
            data: value,
            ttl: 600,
          },
        ]),
      });
      return async () => {
        try {
          const existing = await godaddyRequest<
            Array<{ data: string; name: string; ttl: number; type: string }>
          >(
            id,
            v1Secret,
            `/domains/${encodeURIComponent(rootDomain)}/records/TXT/${encodeURIComponent(rr)}`,
          );
          const remaining = Array.isArray(existing) ? existing.filter((r) => r.data !== value) : [];
          if (remaining.length === 0) {
            await godaddyRequest(
              id,
              v1Secret,
              `/domains/${encodeURIComponent(rootDomain)}/records/TXT/${encodeURIComponent(rr)}`,
              { method: "DELETE" },
            );
          } else {
            await godaddyRequest(
              id,
              v1Secret,
              `/domains/${encodeURIComponent(rootDomain)}/records/TXT/${encodeURIComponent(rr)}`,
              { method: "PUT", body: JSON.stringify(remaining) },
            );
          }
        } catch {
          // ignore cleanup errors
        }
      };
    }

    default:
      throw new Error(`不支持的 DNS 服务商：${String(creds.provider)}`);
  }
}
