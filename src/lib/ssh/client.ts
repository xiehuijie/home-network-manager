import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { Client, type ConnectConfig } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { wrapCommandWithHooks } from "./proxy-hook";
import { formatEndpointHostPort, orderSshEndpoints } from "./endpoints";
import { markSshHostEndpointConnected, promoteSshHostTofuAfterConnect } from "./store";
import type {
  SshConnectionTestResult,
  SshEndpointAttempt,
  SshHostEndpoint,
  SshHostRecord,
} from "./types";

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/**
 * 将 ssh2 hostVerifier 传入的公钥（或已经按 hostHash 算好的哈希）统一格式化为 OpenSSH 标准 SHA256 指纹：
 * 例如 `SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU`
 *
 * 注意：ssh2 在设置了 `hostHash: 'sha256'` 时，传给 `hostVerifier` 的是 64 字符 hex 字符串，
 * 而不是原始公钥 Buffer；若不设置 `hostHash`，传入的才是原始公钥 Buffer。
 */
export function formatHostKeyFingerprint(hostKey: Buffer | string): string {
  if (typeof hostKey === "string") {
    const trimmed = hostKey.trim();
    if (trimmed.startsWith("SHA256:")) {
      return trimmed;
    }
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      const digest = Buffer.from(trimmed, "hex").toString("base64").replace(/=+$/, "");
      return `SHA256:${digest}`;
    }
  }
  const keyBuf = Buffer.isBuffer(hostKey) ? hostKey : Buffer.from(hostKey, "binary");
  const digest = createHash("sha256").update(keyBuf).digest("base64").replace(/=+$/, "");
  return `SHA256:${digest}`;
}

export type ConnectOptions = {
  /** 仅采信并展示远端指纹，不写入可信指纹；用于连接测试。 */
  allowUntrustedForProbe?: boolean;
  /** 连接超时毫秒数（按入口分别计算）。 */
  timeoutMs?: number;
  /** 只尝试指定入口，用于单入口测试。 */
  endpointId?: string;
};

export type SshConnectFailureKind = SshEndpointAttempt["kind"];

export type EstablishedSshConnection = {
  client: Client;
  fingerprint: string;
  fingerprintStatus: "matched" | "untrusted" | "mismatch";
  endpoint: SshHostEndpoint;
  attempts: SshEndpointAttempt[];
};

export type SshConnectionError = Error & {
  code?: string;
  attempts: SshEndpointAttempt[];
};

function createConnectionError(
  message: string,
  code: string,
  attempts: SshEndpointAttempt[],
): SshConnectionError {
  return Object.assign(new Error(message), { code, attempts });
}

function classifyConnectError(err: unknown, fingerprintRejected: boolean): SshConnectFailureKind {
  if (fingerprintRejected) return "fingerprint";
  const typed = err as Error & { code?: string; level?: string };
  const message = typed?.message ?? "";
  if (
    typed?.level === "client-authentication" ||
    /authentication methods failed|authentication failed/i.test(message)
  ) {
    return "auth";
  }
  if (typed?.code === "ETIMEDOUT" || /timed out|timeout/i.test(message)) return "timeout";
  if (
    [
      "ECONNREFUSED",
      "ECONNRESET",
      "ENOTFOUND",
      "EAI_AGAIN",
      "EHOSTUNREACH",
      "ENETUNREACH",
      "EPIPE",
    ].includes(typed?.code ?? "") ||
    /connect|handshake|socket|network/i.test(message)
  ) {
    return "network";
  }
  if (typed?.code === "ERR_INVALID_ARG_TYPE" || /invalid host|invalid port/i.test(message))
    return "config";
  return "unknown";
}

function normalizePrivateKey(raw: string): string {
  // 兼容 Windows 换行符、首尾空白及 BOM，确保 OpenSSH/PEM 解析与结尾换行完整
  const cleaned = raw
    .replace(/^\uFEFF/, "")
    .replaceAll("\r\n", "\n")
    .trim();
  return `${cleaned}\n`;
}

function buildBaseConnectConfig(
  record: SshHostRecord,
  endpoint: SshHostEndpoint,
  timeoutMs: number,
): ConnectConfig {
  const config: ConnectConfig = {
    host: endpoint.host,
    port: endpoint.port,
    username: record.username,
    readyTimeout: timeoutMs,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 4,
    // 不设置 hostHash，确保 hostVerifier 直接收到原始公钥 Buffer，精准计算标准 OpenSSH SHA256 指纹
    algorithms: {
      kex: [
        "curve25519-sha256",
        "curve25519-sha256@libssh.org",
        "ecdh-sha2-nistp256",
        "ecdh-sha2-nistp384",
        "ecdh-sha2-nistp521",
        "diffie-hellman-group-exchange-sha256",
        "diffie-hellman-group14-sha256",
        "diffie-hellman-group14-sha1",
        "diffie-hellman-group1-sha1",
      ],
      serverHostKey: [
        "ssh-ed25519",
        "ecdsa-sha2-nistp256",
        "ecdsa-sha2-nistp384",
        "ecdsa-sha2-nistp521",
        "rsa-sha2-512",
        "rsa-sha2-256",
        "ssh-rsa",
      ],
    },
  };

  if (record.authType === "privateKey") {
    if (record.privateKey) config.privateKey = normalizePrivateKey(record.privateKey);
    if (record.passphrase) config.passphrase = record.passphrase;
  } else {
    config.password = record.password;
    config.tryKeyboard = true;
  }
  return config;
}

/** 建立一个入口的连接；指纹校验和 TOFU 写入都发生在这一层。 */
function connectSshEndpoint(
  record: SshHostRecord,
  endpoint: SshHostEndpoint,
  options: ConnectOptions,
): Promise<EstablishedSshConnection> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const allowUntrustedForProbe = options.allowUntrustedForProbe ?? false;
  const address = formatEndpointHostPort(endpoint.host, endpoint.port);

  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    let observedFingerprint = "";
    let observedStatus: "matched" | "untrusted" | "mismatch" = "untrusted";
    let rejectedByFingerprint = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      client.end();
      reject(err);
    };

    const fingerprintError = (mismatch: boolean, expected?: string) =>
      Object.assign(
        new Error(
          mismatch
            ? `入口 ${endpoint.label}（${address}）主机指纹不匹配！预期 ${expected}，实际收到 ${observedFingerprint}`
            : `入口 ${endpoint.label}（${address}）的主机指纹尚未受信任（${observedFingerprint}）`,
        ),
        {
          code: mismatch ? "FINGERPRINT_MISMATCH" : "FINGERPRINT_UNTRUSTED",
          fingerprint: observedFingerprint,
          fingerprintStatus: mismatch ? "mismatch" : "untrusted",
        },
      );

    client.on("ready", () => {
      if (settled) return;
      // 只有完成认证的连接才能确定 TOFU 指纹；首次信任后立即切换为严格校验。
      // 连接测试也在认证成功后执行这一步，但指纹不匹配的探测结果绝不会被信任。
      if (
        observedStatus !== "mismatch" &&
        record.fingerprintPolicy === "tofu" &&
        observedFingerprint
      ) {
        const current = promoteSshHostTofuAfterConnect(record.id, observedFingerprint);
        if (current && current !== observedFingerprint) {
          observedStatus = "mismatch";
          finishError(fingerprintError(true, current));
          return;
        }
        if (current) observedStatus = "matched";
      }

      settled = true;
      markSshHostEndpointConnected(record.id, endpoint.id);
      resolve({
        client,
        fingerprint: observedFingerprint,
        fingerprintStatus: observedStatus,
        endpoint,
        attempts: [],
      });
    });

    client.on(
      "keyboard-interactive",
      (_name, _instructions, _instructionsLang, prompts, finish) => {
        if (record.authType === "password" && record.password) {
          finish(prompts.map(() => record.password ?? ""));
          return;
        }
        finish([]);
      },
    );

    client.on("error", (err) => {
      if (rejectedByFingerprint) {
        finishError(fingerprintError(observedStatus === "mismatch", record.trustedFingerprint));
        return;
      }

      const rawMessage = err.message || "SSH 连接失败";
      if (rawMessage.includes("Connection lost before handshake")) {
        finishError(
          new Error(
            `SSH 握手前连接被远端断开（Connection lost before handshake）。请确认 ${address} 确为 SSH 服务端口，且远端未限制来源 IP 或并发连接数。`,
          ),
        );
        return;
      }

      if (rawMessage.includes("All configured authentication methods failed")) {
        const authHint =
          record.authType === "privateKey"
            ? "请检查：1) 用户名是否正确；2) 该私钥对应的公钥是否已写入远端 ~/.ssh/authorized_keys（或 OpenWrt /etc/dropbear/authorized_keys）；3) 若私钥带口令请填写 Passphrase；4) 若为 PuTTY (.ppk) 格式请先转为 OpenSSH/PEM 格式。"
            : "请检查：1) 用户名与密码是否正确；2) 远端 sshd 是否禁用了密码登录（PasswordAuthentication no）或禁止了 root 密码登录（PermitRootLogin prohibit-password）。";
        finishError(
          Object.assign(
            new Error(`SSH 身份认证失败（${address}）。${authHint}`),
            observedFingerprint
              ? { fingerprint: observedFingerprint, fingerprintStatus: observedStatus }
              : {},
          ),
        );
        return;
      }

      finishError(err);
    });

    client.on("close", () => {
      if (!settled) finishError(new Error(`SSH 连接在握手完成前已关闭（${address}）。`));
    });

    const config = buildBaseConnectConfig(record, endpoint, timeoutMs);
    config.hostVerifier = (key: Buffer | string) => {
      observedFingerprint = formatHostKeyFingerprint(key);
      const expected = record.trustedFingerprint?.trim();
      if (expected) {
        if (observedFingerprint === expected) {
          observedStatus = "matched";
          return true;
        }
        observedStatus = "mismatch";
        if (allowUntrustedForProbe) return true;
        rejectedByFingerprint = true;
        return false;
      }
      observedStatus = "untrusted";
      if (record.fingerprintPolicy === "tofu" || allowUntrustedForProbe) return true;
      rejectedByFingerprint = true;
      return false;
    };

    try {
      client.connect(config);
    } catch (err) {
      finishError(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * 按「最近成功入口优先、其余保持用户顺序」建立主机连接。每次尝试都重新做
 * 主机密钥校验；只在连接建立阶段切换入口，命令发送后绝不换入口重放。
 */
export async function connectSshHost(
  record: SshHostRecord,
  options: ConnectOptions = {},
): Promise<EstablishedSshConnection> {
  const candidates = options.endpointId
    ? record.endpoints.filter((endpoint) => endpoint.enabled && endpoint.id === options.endpointId)
    : orderSshEndpoints(record.endpoints);
  if (candidates.length === 0) {
    throw createConnectionError(
      options.endpointId ? "未找到已启用的指定 SSH 入口。" : "该主机没有已启用的 SSH 连接入口。",
      "NO_ENDPOINT",
      [],
    );
  }

  const attempts: SshEndpointAttempt[] = [];
  for (const endpoint of candidates) {
    try {
      const established = await connectSshEndpoint(record, endpoint, options);
      attempts.push({
        endpointId: endpoint.id,
        label: endpoint.label,
        address: formatEndpointHostPort(endpoint.host, endpoint.port),
        kind: "unknown",
        ok: true,
      });
      return { ...established, attempts };
    } catch (err) {
      const typed = err as Error & {
        code?: string;
        fingerprintStatus?: string;
        fingerprint?: string;
      };
      const kind = classifyConnectError(
        err,
        typed.code === "FINGERPRINT_MISMATCH" || typed.code === "FINGERPRINT_UNTRUSTED",
      );
      attempts.push({
        endpointId: endpoint.id,
        label: endpoint.label,
        address: formatEndpointHostPort(endpoint.host, endpoint.port),
        kind,
        ok: false,
        error: typed.message || String(err),
      });
      // 账号口令错误不会因换地址而改变，继续尝试可能触发账号锁定。
      if (kind === "auth") {
        throw createConnectionError(typed.message, "AUTH_FAILED", attempts);
      }
      // 尚未配置可信指纹时，其他入口也共享同一指纹策略，没有可尝试的对象。
      if (typed.code === "FINGERPRINT_UNTRUSTED") {
        throw createConnectionError(typed.message, "FINGERPRINT_UNTRUSTED", attempts);
      }
      // 指纹不匹配只拒绝该入口，继续检查其他入口是否指向可信主机。
    }
  }

  const mismatches = attempts.filter((attempt) => attempt.kind === "fingerprint");
  if (mismatches.length > 0) {
    throw createConnectionError(
      `未找到可信入口。以下入口的主机指纹不匹配：${mismatches
        .map((attempt) => `${attempt.label}（${attempt.address}）`)
        .join("、")}。请核实主机密钥或是否存在中间人风险。`,
      "FINGERPRINT_MISMATCH",
      attempts,
    );
  }
  const summary = attempts
    .map((attempt) => `${attempt.label}（${attempt.address}）：${attempt.error ?? "连接失败"}`)
    .join("\n");
  throw createConnectionError(
    `所有 SSH 入口均无法连接。\n${summary}`,
    "ALL_ENDPOINTS_FAILED",
    attempts,
  );
}

/**
 * 在已有 SSH 连接上执行单条非交互命令（后续网络状态采集/配置下发复用此能力）。
 */
export function execSshCommand(
  client: Client,
  command: string,
): Promise<{
  stdout: string;
  stderr: string;
  code: number | null;
}> {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) {
        reject(err);
        return;
      }
      const stdoutDecoder = new StringDecoder("utf8");
      const stderrDecoder = new StringDecoder("utf8");
      let stdout = "";
      let stderr = "";

      stream.on("data", (chunk: Buffer) => {
        stdout += stdoutDecoder.write(chunk);
      });
      stream.stderr.on("data", (chunk: Buffer) => {
        stderr += stderrDecoder.write(chunk);
      });
      stream.on("close", (code: number | null) => {
        stdout += stdoutDecoder.end();
        stderr += stderrDecoder.end();
        resolve({ stdout: stdout.trim(), stderr: stderr.trim(), code });
      });
    });
  });
}

/**
 * 测试指定主机配置的连通性并采集远端真实 SHA256 指纹与系统信息。
 */
export async function testSshHostConnection(
  record: SshHostRecord,
  endpointId?: string,
): Promise<SshConnectionTestResult> {
  const startedAt = Date.now();
  const preferred = endpointId
    ? record.endpoints.find((endpoint) => endpoint.id === endpointId)
    : orderSshEndpoints(record.endpoints)[0];
  const attemptAddress = preferred
    ? formatEndpointHostPort(preferred.host, preferred.port)
    : "未配置入口";
  const { wrappedCommand, appliedProxyUrl } = wrapCommandWithHooks(
    "uname -srm 2>/dev/null || hostname",
    { proxy: record.proxy },
  );
  const activity =
    record.id && record.id !== "probe"
      ? sshActivityStore.openActivity({
          hostId: record.id,
          hostName: record.name || attemptAddress,
          category: "host",
          kind: "task",
          reason: `SSH 连接测试 (${record.username}@${attemptAddress})`,
          commandPreview: "uname -srm 2>/dev/null || hostname",
          proxyUrl: appliedProxyUrl,
          metadata: { action: "连接测试" },
          initialTranscript: `[连接测试] ${record.username}@${attemptAddress}${
            appliedProxyUrl ? ` [代理: ${appliedProxyUrl}]` : ""
          }\n`,
        })
      : null;

  try {
    const established = await connectSshHost(record, {
      allowUntrustedForProbe: true,
      timeoutMs: 8_000,
      endpointId,
    });
    const actualAddress = formatEndpointHostPort(
      established.endpoint.host,
      established.endpoint.port,
    );

    let remoteInfo: string | undefined;
    try {
      const result = await execSshCommand(established.client, wrappedCommand);
      if (result.stdout) remoteInfo = result.stdout;
      if (activity && result.stdout)
        sshActivityStore.appendTranscript(activity.id, `${result.stdout}\n`);
    } catch {
      // 某些精简嵌入式路由器不支持 exec 或 uname，忽略采集错误
    } finally {
      established.client.end();
    }

    const latencyMs = Date.now() - startedAt;
    const isFingerprintAllowed =
      established.fingerprintStatus === "matched" ||
      (established.fingerprintStatus === "untrusted" && record.fingerprintPolicy === "tofu");
    const errorMsg =
      established.fingerprintStatus === "mismatch"
        ? `已连接到 ${actualAddress}，但主机指纹与当前可信指纹不一致！请核实主机是否重装或存在中间人风险。`
        : established.fingerprintStatus === "untrusted" && record.fingerprintPolicy === "strict"
          ? `已连接到 ${actualAddress}，但该主机尚未设置可信指纹。点击「设为可信指纹」后即可开启终端。`
          : undefined;

    if (activity) {
      if (actualAddress !== attemptAddress) {
        sshActivityStore.appendTranscript(activity.id, `实际入口: ${actualAddress}\n`);
      }
      sshActivityStore.appendTranscript(
        activity.id,
        `结果: ${isFingerprintAllowed ? "通过" : "指纹校验未通过"} (耗时 ${latencyMs}ms)\n`,
      );
      sshActivityStore.closeActivity(activity.id, {
        status: isFingerprintAllowed ? "completed" : "failed",
        exitCode: isFingerprintAllowed ? 0 : 1,
        error: errorMsg,
      });
    }

    return {
      ok: isFingerprintAllowed,
      latencyMs,
      endpointId: established.endpoint.id,
      endpointLabel: established.endpoint.label,
      attempts: established.attempts,
      fingerprint: established.fingerprint,
      expectedFingerprint: record.trustedFingerprint,
      fingerprintStatus: established.fingerprintStatus,
      remoteInfo,
      error: errorMsg,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const typedErr = err as SshConnectionError & {
      fingerprint?: string;
      fingerprintStatus?: "untrusted" | "mismatch";
    };
    const errorMsg = typedErr.message || "SSH 连接测试失败。";
    if (activity) {
      sshActivityStore.appendTranscript(activity.id, `[ERROR] ${errorMsg}\n`);
      sshActivityStore.closeActivity(activity.id, { status: "failed", error: errorMsg });
    }
    return {
      ok: false,
      latencyMs,
      attempts: typedErr.attempts,
      fingerprint: typedErr.fingerprint,
      expectedFingerprint: record.trustedFingerprint,
      fingerprintStatus: typedErr.fingerprintStatus ?? "unknown",
      error: errorMsg,
    };
  }
}
