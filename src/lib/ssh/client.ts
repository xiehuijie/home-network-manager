import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { Client, type ConnectConfig } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { wrapCommandWithHooks } from "./proxy-hook";
import { setSshHostTrustedFingerprint, touchSshHostConnectedAt } from "./store";
import type { SshConnectionTestResult, SshHostRecord } from "./types";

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
  /** 允许在连接测试时绕过未信任指纹拦截，以便采集远端真实指纹供用户确认信任 */
  allowUntrustedForProbe?: boolean;
  /** 连接超时毫秒数 */
  timeoutMs?: number;
};

export type EstablishedSshConnection = {
  client: Client;
  fingerprint: string;
  fingerprintStatus: "matched" | "untrusted" | "mismatch";
};

function normalizePrivateKey(raw: string): string {
  // 兼容 Windows 换行符、首尾空白及 BOM，确保 OpenSSH/PEM 解析与结尾换行完整
  const cleaned = raw
    .replace(/^\uFEFF/, "")
    .replaceAll("\r\n", "\n")
    .trim();
  return `${cleaned}\n`;
}

function buildBaseConnectConfig(record: SshHostRecord, timeoutMs: number): ConnectConfig {
  const config: ConnectConfig = {
    host: record.host,
    port: record.port,
    username: record.username,
    readyTimeout: timeoutMs,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 4,
    // 不设置 hostHash，确保 hostVerifier 直接收到原始公钥 Buffer，精准计算标准 OpenSSH SHA256 指纹
    // 同时补充兼容老旧嵌入式路由/NAS/OpenWrt (Dropbear / OpenSSH) 的常见密钥交换与主机密钥算法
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
    if (record.privateKey) {
      config.privateKey = normalizePrivateKey(record.privateKey);
    }
    if (record.passphrase) {
      config.passphrase = record.passphrase;
    }
  } else {
    config.password = record.password;
    config.tryKeyboard = true;
  }

  return config;
}

/**
 * 基于 ssh2 建立底层 SSH 连接，执行主机指纹校验（Strict / TOFU）。
 * 这是整个项目后续所有 SSH 命令执行、状态采集、多路终端的统一连接基座。
 */
export function connectSshHost(
  record: SshHostRecord,
  options: ConnectOptions = {},
): Promise<EstablishedSshConnection> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const allowUntrustedForProbe = options.allowUntrustedForProbe ?? false;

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

    client.on("ready", () => {
      if (settled) return;
      settled = true;

      // TOFU 模式：首次连接无已存指纹时自动写入可信指纹
      if (
        !record.trustedFingerprint &&
        record.fingerprintPolicy === "tofu" &&
        observedFingerprint &&
        !allowUntrustedForProbe
      ) {
        setSshHostTrustedFingerprint(record.id, observedFingerprint);
        observedStatus = "matched";
      }

      touchSshHostConnectedAt(record.id);
      resolve({
        client,
        fingerprint: observedFingerprint,
        fingerprintStatus: observedStatus,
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
        const fpError = new Error(
          observedStatus === "mismatch"
            ? `主机指纹不匹配！预期 ${record.trustedFingerprint}，实际收到 ${observedFingerprint}`
            : `主机指纹尚未受信任（${observedFingerprint}），请先在主机管理中信任该指纹。`,
        ) as Error & {
          code?: string;
          fingerprint?: string;
          fingerprintStatus?: "untrusted" | "mismatch";
        };
        fpError.code =
          observedStatus === "mismatch" ? "FINGERPRINT_MISMATCH" : "FINGERPRINT_UNTRUSTED";
        fpError.fingerprint = observedFingerprint;
        fpError.fingerprintStatus = observedStatus === "mismatch" ? "mismatch" : "untrusted";
        finishError(fpError);
        return;
      }

      const rawMessage = err.message || "SSH 连接失败";
      if (rawMessage.includes("Connection lost before handshake")) {
        finishError(
          new Error(
            `SSH 握手前连接被远端断开（Connection lost before handshake）。请确认 ${record.host}:${record.port} 确为 SSH 服务端口，且远端未限制来源 IP 或并发连接数。`,
          ),
        );
        return;
      }

      if (rawMessage.includes("All configured authentication methods failed")) {
        const authHint =
          record.authType === "privateKey"
            ? "请检查：1) 用户名是否正确；2) 该私钥对应的公钥是否已写入远端 ~/.ssh/authorized_keys（或 OpenWrt /etc/dropbear/authorized_keys）；3) 若私钥带口令请填写 Passphrase；4) 若为 PuTTY (.ppk) 格式请先转为 OpenSSH/PEM 格式。"
            : "请检查：1) 用户名与密码是否正确；2) 远端 sshd 是否禁用了密码登录（PasswordAuthentication no）或禁止了 root 密码登录（PermitRootLogin prohibit-password）。";
        const authError = new Error(
          `SSH 身份认证失败（All configured authentication methods failed）。${authHint}`,
        ) as Error & {
          fingerprint?: string;
          fingerprintStatus?: "matched" | "untrusted" | "mismatch";
        };
        if (observedFingerprint) {
          authError.fingerprint = observedFingerprint;
          authError.fingerprintStatus = observedStatus;
        }
        finishError(authError);
        return;
      }

      finishError(err);
    });

    client.on("close", () => {
      if (!settled) {
        finishError(new Error("SSH 连接在握手完成前已关闭。"));
      }
    });

    const config = buildBaseConnectConfig(record, timeoutMs);
    config.hostVerifier = (key: Buffer | string) => {
      observedFingerprint = formatHostKeyFingerprint(key);
      const expected = record.trustedFingerprint?.trim();

      if (expected) {
        if (observedFingerprint === expected) {
          observedStatus = "matched";
          return true;
        }
        observedStatus = "mismatch";
        if (allowUntrustedForProbe) {
          return true;
        }
        rejectedByFingerprint = true;
        return false;
      }

      observedStatus = "untrusted";
      if (record.fingerprintPolicy === "tofu" || allowUntrustedForProbe) {
        return true;
      }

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
): Promise<SshConnectionTestResult> {
  const startedAt = Date.now();
  const { wrappedCommand, appliedProxyUrl } = wrapCommandWithHooks(
    "uname -srm 2>/dev/null || hostname",
    { proxy: record.proxy },
  );
  const activity =
    record.id && record.id !== "probe"
      ? sshActivityStore.openActivity({
          hostId: record.id,
          hostName: record.name || record.host,
          category: "host",
          kind: "task",
          reason: `SSH 连接测试 (${record.username}@${record.host}:${record.port})`,
          commandPreview: "uname -srm 2>/dev/null || hostname",
          proxyUrl: appliedProxyUrl,
          metadata: {
            action: "连接测试",
          },
          initialTranscript: `[连接测试] ${record.username}@${record.host}:${record.port}${
            appliedProxyUrl ? ` [代理: ${appliedProxyUrl}]` : ""
          }\n`,
        })
      : null;

  try {
    const established = await connectSshHost(record, {
      allowUntrustedForProbe: true,
      timeoutMs: 8_000,
    });

    let remoteInfo: string | undefined;
    try {
      const result = await execSshCommand(established.client, wrappedCommand);
      if (result.stdout) {
        remoteInfo = result.stdout;
      }
      if (activity && result.stdout) {
        sshActivityStore.appendTranscript(activity.id, `${result.stdout}\n`);
      }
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
        ? "连接认证成功，但远端主机指纹与当前可信指纹不一致！请核实主机是否重装或存在中间人风险。"
        : established.fingerprintStatus === "untrusted" && record.fingerprintPolicy === "strict"
          ? "连接认证成功，但该主机尚未设置可信指纹。点击「设为可信指纹」后即可开启终端。"
          : undefined;

    if (activity) {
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
      fingerprint: established.fingerprint,
      expectedFingerprint: record.trustedFingerprint,
      fingerprintStatus: established.fingerprintStatus,
      remoteInfo,
      error: errorMsg,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const typedErr = err as Error & {
      fingerprint?: string;
      fingerprintStatus?: "untrusted" | "mismatch";
    };
    const errorMsg = typedErr.message || "SSH 连接测试失败。";
    if (activity) {
      sshActivityStore.appendTranscript(activity.id, `[ERROR] ${errorMsg}\n`);
      sshActivityStore.closeActivity(activity.id, {
        status: "failed",
        error: errorMsg,
      });
    }
    return {
      ok: false,
      latencyMs,
      fingerprint: typedErr.fingerprint,
      expectedFingerprint: record.trustedFingerprint,
      fingerprintStatus: typedErr.fingerprintStatus ?? "unknown",
      error: errorMsg,
    };
  }
}
