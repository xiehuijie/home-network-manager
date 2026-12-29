import { primarySshEndpoint } from "../ssh/endpoints";
import { createHash } from "node:crypto";

import { utils as ssh2Utils } from "ssh2";

import { sshExecutor } from "../ssh/executor";
import { shellQuote } from "../ssh/shell";
import { getSshHostRecord, updateSshHost } from "../ssh/store";

import type {
  GeneratedSshKeyPairResult,
  GenerateSshKeyPairInput,
  SshAuthorizedKeyEntry,
  SshConfigSnapshot,
  SshDaemonConfig,
  SshRootLoginPolicy,
  UpdateSshDaemonConfigInput,
} from "./types";

const MANAGED_SSHD_CONF = "/etc/ssh/sshd_config.d/00-hnc.conf";
const LEGACY_SSHD_CONF = "/etc/ssh/sshd_config.d/99-hnc.conf";

const USERNAME_REGEX = /^[a-z_][a-z0-9_-]{0,31}$/;
const ALLOWED_KEY_TYPES = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
]);

export function computePublicKeyFingerprint(keyBody: string): string {
  try {
    const raw = Buffer.from(keyBody, "base64");
    const digest = createHash("sha256").update(raw).digest("base64").replace(/=+$/, "");
    return `SHA256:${digest}`;
  } catch {
    return "SHA256:unknown";
  }
}

export function parseAuthorizedKeys(user: string, raw: string): SshAuthorizedKeyEntry[] {
  const entries: SshAuthorizedKeyEntry[] = [];
  const lines = raw.replaceAll("\r\n", "\n").split("\n");

  lines.forEach((rawLine, index) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const parts = trimmed.split(/\s+/);
    // 兼容带 options 前缀的公钥行：找到第一个合法 keyType
    const typeIdx = parts.findIndex((p) => ALLOWED_KEY_TYPES.has(p));
    if (typeIdx < 0 || typeIdx + 1 >= parts.length) return;

    const options = typeIdx > 0 ? parts.slice(0, typeIdx).join(" ") : undefined;
    const keyType = parts[typeIdx]!;
    const keyBody = parts[typeIdx + 1]!;
    const comment = parts.slice(typeIdx + 2).join(" ");
    const fingerprint = computePublicKeyFingerprint(keyBody);

    entries.push({
      id: `${user}-${index}-${fingerprint.slice(7, 19)}`,
      user,
      keyType,
      keyBody,
      comment,
      fingerprint,
      rawLine: trimmed,
      ...(options ? { options } : {}),
    });
  });

  return entries;
}

export function parseSshdEffectiveConfig(
  rawEffective: string,
  availableUsers: string[],
): SshDaemonConfig {
  const kv = new Map<string, string>();
  const allowUsers: string[] = [];

  for (const line of rawEffective.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const firstSpace = trimmed.search(/\s+/);
    if (firstSpace <= 0) continue;
    const key = trimmed.slice(0, firstSpace).toLowerCase();
    const val = trimmed.slice(firstSpace).trim();
    if (key === "allowusers") {
      allowUsers.push(...val.split(/\s+/).filter(Boolean));
    } else if (!kv.has(key)) {
      kv.set(key, val);
    }
  }

  const rawRoot = (kv.get("permitrootlogin") ?? "prohibit-password").toLowerCase();
  const permitRootLogin: SshRootLoginPolicy =
    rawRoot === "yes" ||
    rawRoot === "no" ||
    rawRoot === "prohibit-password" ||
    rawRoot === "forced-commands-only"
      ? rawRoot
      : rawRoot === "without-password"
        ? "prohibit-password"
        : "prohibit-password";

  const parseBool = (k: string, def: boolean) => {
    const v = kv.get(k)?.toLowerCase();
    if (v === "yes" || v === "true") return true;
    if (v === "no" || v === "false") return false;
    return def;
  };

  const port = Number.parseInt(kv.get("port") ?? "22", 10) || 22;
  const maxAuthTries = Number.parseInt(kv.get("maxauthtries") ?? "6", 10) || 6;
  const clientAliveInterval = Number.parseInt(kv.get("clientaliveinterval") ?? "0", 10) || 0;
  const clientAliveCountMax = Number.parseInt(kv.get("clientalivecountmax") ?? "3", 10) || 3;

  return {
    port,
    permitRootLogin,
    pubkeyAuthentication: parseBool("pubkeyauthentication", true),
    passwordAuthentication: parseBool("passwordauthentication", true),
    permitEmptyPasswords: parseBool("permitemptypasswords", false),
    maxAuthTries,
    loginGraceTime: kv.get("logingracetime") ?? "120",
    clientAliveInterval,
    clientAliveCountMax,
    allowUsers: Array.from(new Set(allowUsers)),
    availableUsers,
    configPath: MANAGED_SSHD_CONF,
    rawEffective: rawEffective.slice(0, 8000),
  };
}

export async function getHostSshConfig(hostId: string): Promise<SshConfigSnapshot> {
  const record = getSshHostRecord(hostId);
  if (!record) {
    throw new Error("未找到指定的主机配置。");
  }
  const currentUser = record.username;

  const script = [
    "echo '___SSHD_BEGIN___'",
    "sshd -T 2>/dev/null || grep -hEv '^[[:space:]]*(#|$)' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null || true",
    "echo '___SSHD_END___'",
    "echo '___USERS_BEGIN___'",
    'awk -F: \'($1=="root" || $3>=1000) && $7 !~ /(nologin|false)$/ {print $1":"$6}\' /etc/passwd 2>/dev/null || true',
    "echo '___USERS_END___'",
    "echo '___KEYS_BEGIN___'",
    'for entry in $(awk -F: \'($1=="root" || $3>=1000) && $7 !~ /(nologin|false)$/ {print $1":"$6}\' /etc/passwd 2>/dev/null); do',
    "  u=${entry%%:*}",
    "  h=${entry#*:}",
    '  echo "___USER_KEY_START:${u}___"',
    '  cat "${h}/.ssh/authorized_keys" 2>/dev/null || true',
    '  echo "___USER_KEY_END:${u}___"',
    "done",
    "echo '___KEYS_END___'",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: "读取 SSH 服务配置与用户公钥",
      metadata: { action: "SSH 配置查询" },
    },
  });

  if ((res.code ?? 0) !== 0 && !res.stdout.includes("___SSHD_BEGIN___")) {
    throw new Error(res.stderr.trim() || "读取 SSH 配置失败。");
  }

  const sshdMatch = /___SSHD_BEGIN___\r?\n([\s\S]*?)___SSHD_END___/.exec(res.stdout);
  const usersMatch = /___USERS_BEGIN___\r?\n([\s\S]*?)___USERS_END___/.exec(res.stdout);
  const keysMatch = /___KEYS_BEGIN___\r?\n([\s\S]*?)___KEYS_END___/.exec(res.stdout);

  const availableUsers = Array.from(
    new Set(
      (usersMatch?.[1] ?? "")
        .split(/\r?\n/)
        .map((line) => line.split(":")[0]?.trim())
        .filter((u): u is string => Boolean(u)),
    ),
  );
  if (!availableUsers.includes(currentUser)) {
    availableUsers.push(currentUser);
  }

  const keysByUser: Record<string, SshAuthorizedKeyEntry[]> = {};
  for (const user of availableUsers) {
    keysByUser[user] = [];
  }

  const keysBlock = keysMatch?.[1] ?? "";
  const userKeyRegex = /___USER_KEY_START:([^\r\n_]+)___\r?\n([\s\S]*?)___USER_KEY_END:\1___/g;
  let m: RegExpExecArray | null;
  while ((m = userKeyRegex.exec(keysBlock)) !== null) {
    const user = m[1];
    const rawKeys = m[2] ?? "";
    keysByUser[user] = parseAuthorizedKeys(user, rawKeys);
  }

  const daemon = parseSshdEffectiveConfig(sshdMatch?.[1] ?? "", availableUsers);
  return {
    daemon,
    currentUser,
    keysByUser,
  };
}

export async function updateHostSshDaemonConfig(
  hostId: string,
  input: UpdateSshDaemonConfigInput,
): Promise<SshConfigSnapshot> {
  const directives: string[] = ["# Managed by Home Network Console"];

  if (input.port !== undefined) {
    const port = Math.floor(input.port);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      throw new Error("SSH 端口必须为 1~65535 之间的整数。");
    }
    directives.push(`Port ${port}`);
  }

  if (input.permitRootLogin !== undefined) {
    const allowed: SshRootLoginPolicy[] = [
      "yes",
      "prohibit-password",
      "forced-commands-only",
      "no",
    ];
    if (!allowed.includes(input.permitRootLogin)) {
      throw new Error("无效的 PermitRootLogin 策略。");
    }
    directives.push(`PermitRootLogin ${input.permitRootLogin}`);
  }

  if (input.pubkeyAuthentication !== undefined) {
    directives.push(`PubkeyAuthentication ${input.pubkeyAuthentication ? "yes" : "no"}`);
  }

  // 安全防呆：不允许同时禁用公钥与密码登录
  if (input.pubkeyAuthentication === false && input.passwordAuthentication === false) {
    throw new Error("不能同时禁用公钥认证与密码认证，否则将导致主机无法通过 SSH 登录。");
  }

  // 一致性约束：禁用密码登录时，强制关闭空密码登录
  const effectiveEmptyPasswords =
    input.passwordAuthentication === false ? false : input.permitEmptyPasswords;

  if (input.passwordAuthentication !== undefined) {
    directives.push(`PasswordAuthentication ${input.passwordAuthentication ? "yes" : "no"}`);
  }

  if (effectiveEmptyPasswords !== undefined) {
    directives.push(`PermitEmptyPasswords ${effectiveEmptyPasswords ? "yes" : "no"}`);
  }

  if (input.maxAuthTries !== undefined) {
    const v = Math.floor(input.maxAuthTries);
    if (!Number.isFinite(v) || v < 1 || v > 20) {
      throw new Error("MaxAuthTries 必须为 1~20 之间的整数。");
    }
    directives.push(`MaxAuthTries ${v}`);
  }

  if (input.clientAliveInterval !== undefined) {
    const v = Math.floor(input.clientAliveInterval);
    if (!Number.isFinite(v) || v < 0 || v > 3600) {
      throw new Error("ClientAliveInterval 必须为 0~3600 之间的整数。");
    }
    directives.push(`ClientAliveInterval ${v}`);
  }

  if (input.clientAliveCountMax !== undefined) {
    const v = Math.floor(input.clientAliveCountMax);
    if (!Number.isFinite(v) || v < 1 || v > 20) {
      throw new Error("ClientAliveCountMax 必须为 1~20 之间的整数。");
    }
    directives.push(`ClientAliveCountMax ${v}`);
  }

  if (input.allowUsers !== undefined) {
    const users = input.allowUsers.map((u) => u.trim()).filter(Boolean);
    for (const u of users) {
      if (!USERNAME_REGEX.test(u)) {
        throw new Error(`无效的用户名: ${u}`);
      }
    }
    if (users.length > 0) {
      directives.push(`AllowUsers ${users.join(" ")}`);
    }
  }

  const content = `${directives.join("\n")}\n`;
  const b64 = Buffer.from(content, "utf8").toString("base64");

  const script = [
    "set -eu",
    "mkdir -p /etc/ssh/sshd_config.d",
    // 确保主 sshd_config 包含 sshd_config.d/*.conf（OpenSSH 遵循首匹配生效，00-hnc.conf 优先于 50-cloud-init.conf）
    "if ! grep -qE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\\.d/\\*\\.conf' /etc/ssh/sshd_config; then",
    "  cp /etc/ssh/sshd_config /etc/ssh/sshd_config.hnc.bak",
    "  { echo 'Include /etc/ssh/sshd_config.d/*.conf'; cat /etc/ssh/sshd_config.hnc.bak; } > /etc/ssh/sshd_config",
    "fi",
    `if [ -f ${MANAGED_SSHD_CONF} ]; then cp ${MANAGED_SSHD_CONF} ${MANAGED_SSHD_CONF}.bak; fi`,
    `if [ -f ${LEGACY_SSHD_CONF} ]; then cp ${LEGACY_SSHD_CONF} ${LEGACY_SSHD_CONF}.bak && rm -f ${LEGACY_SSHD_CONF}; fi`,
    `printf '%s' '${b64}' | base64 -d > ${MANAGED_SSHD_CONF}`,
    `chmod 600 ${MANAGED_SSHD_CONF}`,
    "if ! sshd -t; then",
    "  echo 'sshd -t 校验失败，正在自动回滚配置' >&2",
    `  if [ -f ${MANAGED_SSHD_CONF}.bak ]; then mv ${MANAGED_SSHD_CONF}.bak ${MANAGED_SSHD_CONF}; else rm -f ${MANAGED_SSHD_CONF}; fi`,
    `  if [ -f ${LEGACY_SSHD_CONF}.bak ]; then mv ${LEGACY_SSHD_CONF}.bak ${LEGACY_SSHD_CONF}; fi`,
    "  exit 1",
    "fi",
    `rm -f ${MANAGED_SSHD_CONF}.bak ${LEGACY_SSHD_CONF}.bak`,
    "systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || service ssh reload 2>/dev/null || service sshd reload 2>/dev/null",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: "更新 SSH 服务配置并重载 sshd",
      metadata: { action: "更新 SSH 配置", filePath: MANAGED_SSHD_CONF },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "更新 SSH 服务配置失败。");
  }

  return getHostSshConfig(hostId);
}

export function validatePublicKeyLine(publicKey: string): string {
  const cleaned = publicKey.replaceAll("\r", "").replaceAll("\n", " ").trim();
  const parts = cleaned.split(/\s+/);
  if (parts.length < 2) {
    throw new Error("公钥格式不正确，应为 `<key-type> <base64-key> [comment]`。");
  }
  const typeIdx = parts.findIndex((p) => ALLOWED_KEY_TYPES.has(p));
  if (typeIdx < 0 || typeIdx + 1 >= parts.length) {
    throw new Error("不支持的 SSH 公钥算法类型（支持 ssh-ed25519、ssh-rsa、ecdsa-sha2-*）。");
  }
  const keyBody = parts[typeIdx + 1]!;
  if (!/^[A-Za-z0-9+/=]{20,}$/.test(keyBody)) {
    throw new Error("SSH 公钥主体不是合法的 Base64 数据。");
  }
  return cleaned;
}

export async function addAuthorizedKey(
  hostId: string,
  user: string,
  publicKey: string,
): Promise<SshConfigSnapshot> {
  const cleanUser = user.trim();
  if (!USERNAME_REGEX.test(cleanUser)) {
    throw new Error(`无效的用户名: ${user}`);
  }
  const validKey = validatePublicKeyLine(publicKey);
  const keyParts = validKey.split(/\s+/);
  const typeIdx = keyParts.findIndex((p) => ALLOWED_KEY_TYPES.has(p));
  const keyBody = keyParts[typeIdx + 1]!;
  const b64Key = Buffer.from(`${validKey}\n`, "utf8").toString("base64");

  const script = [
    "set -eu",
    `TARGET_USER=${shellQuote(cleanUser)}`,
    `KEY_BODY=${shellQuote(keyBody)}`,
    'USER_HOME=$(getent passwd "$TARGET_USER" | cut -d: -f6)',
    'USER_GID=$(getent passwd "$TARGET_USER" | cut -d: -f4)',
    'if [ -z "$USER_HOME" ]; then echo "未找到用户: $TARGET_USER" >&2; exit 1; fi',
    'mkdir -p "$USER_HOME/.ssh"',
    'chmod 700 "$USER_HOME/.ssh"',
    'touch "$USER_HOME/.ssh/authorized_keys"',
    'chmod 600 "$USER_HOME/.ssh/authorized_keys"',
    `NEW_KEY=$(printf '%s' '${b64Key}' | base64 -d)`,
    'if ! grep -Fq "$KEY_BODY" "$USER_HOME/.ssh/authorized_keys"; then',
    '  printf \'%s\\n\' "$NEW_KEY" >> "$USER_HOME/.ssh/authorized_keys"',
    "fi",
    'chown -R "$TARGET_USER:$USER_GID" "$USER_HOME/.ssh"',
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `为用户 ${cleanUser} 添加 SSH 公钥`,
      metadata: { action: "添加 SSH 公钥", target: cleanUser },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "添加 SSH 公钥失败。");
  }

  return getHostSshConfig(hostId);
}

export async function removeAuthorizedKey(
  hostId: string,
  user: string,
  keyBody: string,
): Promise<SshConfigSnapshot> {
  const cleanUser = user.trim();
  if (!USERNAME_REGEX.test(cleanUser)) {
    throw new Error(`无效的用户名: ${user}`);
  }
  const cleanBody = keyBody.trim();
  if (!cleanBody || cleanBody.length < 16) {
    throw new Error("无效的公钥标识。");
  }

  const script = [
    "set -eu",
    `TARGET_USER=${shellQuote(cleanUser)}`,
    `KEY_BODY=${shellQuote(cleanBody)}`,
    'USER_HOME=$(getent passwd "$TARGET_USER" | cut -d: -f6)',
    'USER_GID=$(getent passwd "$TARGET_USER" | cut -d: -f4)',
    'AUTH_FILE="$USER_HOME/.ssh/authorized_keys"',
    'if [ ! -f "$AUTH_FILE" ]; then exit 0; fi',
    'cp "$AUTH_FILE" "${AUTH_FILE}.hnc.bak"',
    'grep -Fv "$KEY_BODY" "${AUTH_FILE}.hnc.bak" > "${AUTH_FILE}.tmp" || true',
    'mv "${AUTH_FILE}.tmp" "$AUTH_FILE"',
    'chmod 600 "$AUTH_FILE"',
    'chown "$TARGET_USER:$USER_GID" "$AUTH_FILE"',
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    skipProxy: true,
    meta: {
      category: "host",
      reason: `移除用户 ${cleanUser} 的 SSH 公钥`,
      metadata: { action: "移除 SSH 公钥", target: cleanUser },
    },
  });

  if ((res.code ?? 0) !== 0) {
    throw new Error(res.stderr.trim() || "移除 SSH 公钥失败。");
  }

  return getHostSshConfig(hostId);
}

/**
 * 为指定系统用户在服务端内存生成 OpenSSH 密钥对（私钥绝不写入远端主机），
 * 可选自动写入目标用户的 authorized_keys，以及同步更新当前主机的控制台 SSH 私钥凭证。
 */
export async function generateUserSshKeyPair(
  hostId: string,
  input: GenerateSshKeyPairInput,
): Promise<{ snapshot: SshConfigSnapshot; generated: GeneratedSshKeyPairResult }> {
  const record = getSshHostRecord(hostId);
  if (!record) {
    throw new Error("未找到指定的主机配置。");
  }

  const cleanUser = input.user.trim();
  if (!USERNAME_REGEX.test(cleanUser)) {
    throw new Error(`无效的用户名: ${input.user}`);
  }

  const algorithm = input.algorithm === "rsa-4096" ? "rsa-4096" : "ed25519";
  const dateTag = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const hostSlug = (record.name || primarySshEndpoint(record.endpoints)?.host || "host")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const rawComment = (input.comment ?? "").replace(/[\r\n]+/g, " ").trim();
  const comment = rawComment || `${cleanUser}@${hostSlug || "host"}-${dateTag}`;
  const passphrase = input.passphrase?.trim() ? input.passphrase : undefined;

  const keyPair =
    algorithm === "rsa-4096"
      ? ssh2Utils.generateKeyPairSync("rsa", {
          bits: 4096,
          comment,
          ...(passphrase ? { passphrase, cipher: "aes256-ctr" } : {}),
        })
      : ssh2Utils.generateKeyPairSync("ed25519", {
          comment,
          ...(passphrase ? { passphrase, cipher: "aes256-ctr" } : {}),
        });

  const publicKey = keyPair.public.trim();
  const privateKey = keyPair.private;
  const parts = publicKey.split(/\s+/);
  const keyType = parts[0] ?? (algorithm === "rsa-4096" ? "ssh-rsa" : "ssh-ed25519");
  const keyBody = parts[1] ?? "";
  const fingerprint = computePublicKeyFingerprint(keyBody);

  const autoAuthorize = input.autoAuthorize !== false;
  let snapshot: SshConfigSnapshot;
  if (autoAuthorize) {
    snapshot = await addAuthorizedKey(hostId, cleanUser, publicKey);
  } else {
    snapshot = await getHostSshConfig(hostId);
  }

  let syncedCredential = false;
  if (autoAuthorize && input.syncToHostCredential && cleanUser === record.username) {
    updateSshHost(hostId, {
      authType: "privateKey",
      privateKey,
      passphrase: passphrase ?? "",
    });
    syncedCredential = true;
  }

  return {
    snapshot,
    generated: {
      user: cleanUser,
      algorithm,
      keyType,
      comment,
      fingerprint,
      publicKey,
      privateKey,
      authorized: autoAuthorize,
      syncedCredential,
    },
  };
}
