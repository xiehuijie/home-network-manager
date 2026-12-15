import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";

// X25519 PKCS#8 DER 固定前缀（16 字节）+ 32 字节原始私钥
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

/**
 * 使用 Node.js 原生 X25519（Curve25519）生成标准 WireGuard 32 字节 Base64 密钥对。
 */
export function generateWireGuardKeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const privDer = privateKey.export({ format: "der", type: "pkcs8" });
  const pubDer = publicKey.export({ format: "der", type: "spki" });

  // PKCS8 DER 最后 32 字节为原始私钥，SPKI DER 最后 32 字节为原始公钥
  const rawPriv = privDer.subarray(privDer.length - 32);
  const rawPub = pubDer.subarray(pubDer.length - 32);

  return {
    privateKey: rawPriv.toString("base64"),
    publicKey: rawPub.toString("base64"),
  };
}

/**
 * 由标准 WireGuard Base64 私钥推导对应公钥。
 */
export function deriveWireGuardPublicKey(privateKeyBase64: string): string {
  const rawPriv = Buffer.from(privateKeyBase64.trim(), "base64");
  if (rawPriv.length !== 32) {
    throw new Error("无效的 WireGuard 私钥长度（必须为 32 字节 Base64）。");
  }
  const keyObj = createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, rawPriv]),
    format: "der",
    type: "pkcs8",
  });
  const pubDer = createPublicKey(keyObj).export({ format: "der", type: "spki" });
  return pubDer.subarray(pubDer.length - 32).toString("base64");
}

/**
 * 生成 32 字节随机 WireGuard PresharedKey（Base64）。
 */
export function generateWireGuardPresharedKey(): string {
  return randomBytes(32).toString("base64");
}
