import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generate, verify } from "otplib";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  buildOtpauthUri,
  createTotpSetup,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  matchRecoveryCode,
  normalizeTotpSecret,
  verifyTotpCode,
} from "./totp";

// RFC 6238 Appendix B 的 SHA-1 密钥 "12345678901234567890"（20 字节）的 base32 形式
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const RFC_VECTORS: Array<[number, string]> = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1234567890, "89005924"],
];

describe("otplib 13 semantics we depend on", () => {
  for (const [epoch, code] of RFC_VECTORS) {
    it(`matches RFC 6238 vector at epoch ${epoch}`, async () => {
      const result = await verify({ secret: RFC_SECRET, token: code, digits: 8, epoch });
      expect(result.valid).toBe(true);
    });
  }

  it("treats epochTolerance as seconds and honours a [past, future] tuple", async () => {
    const code59 = await generate({ secret: RFC_SECRET, digits: 8, epoch: 59 });

    // epoch 89 的当前步是 2；默认零容差下 step1 的码已失效
    expect((await verify({ secret: RFC_SECRET, token: code59, digits: 8, epoch: 89 })).valid).toBe(
      false,
    );
    // [30, 30] 表示回看 30 秒 = 1 个周期，因此仍然接受
    const within = await verify({
      secret: RFC_SECRET,
      token: code59,
      digits: 8,
      epoch: 89,
      epochTolerance: [30, 30],
    });
    expect(within.valid).toBe(true);
    // 超出回看半径就重新失效，证明它是「秒」而不是「窗口个数」
    expect(
      (
        await verify({
          secret: RFC_SECRET,
          token: code59,
          digits: 8,
          epoch: 149,
          epochTolerance: [30, 30],
        })
      ).valid,
    ).toBe(false);
  });

  it("throws rather than returning false on dirty input", async () => {
    await expect(
      verify({ secret: RFC_SECRET, token: "123456", digits: 8, epoch: 59 }),
    ).rejects.toBeInstanceOf(Error);
    // 16 字符 base32 = 10 字节，低于 otplib 13 的 128 bit 下限
    await expect(verify({ secret: "JBSWY3DPEHPK3PXP", token: "123456" })).rejects.toThrow(
      /at least 16 bytes/,
    );
  });

  it("throws rather than returning false on dirty input", async () => {
    await expect(
      verify({ secret: RFC_SECRET, token: "123456", digits: 8, epoch: 59 }),
    ).rejects.toBeInstanceOf(Error);
    // 16 字符 base32 = 10 字节，低于 otplib 13 的 128 bit 下限
    await expect(verify({ secret: "JBSWY3DPEHPK3PXP", token: "123456" })).rejects.toThrow(
      /at least 16 bytes/,
    );
  });

  it("generates an unpadded base32 secret of the requested byte length", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(secret.includes("=")).toBe(false);
  });
});

describe("totp wrapper", () => {
  let tempDir: string;
  const originalDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-totp-test-"));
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

  it("verifies a live code and rejects wrong, short or non-numeric ones", async () => {
    const secret = generateTotpSecret();
    const live = await generate({ secret, digits: 6, period: 30 });

    expect((await verifyTotpCode(secret, live)).ok).toBe(true);
    // 用户从 Authenticator 复制时可能带空格
    expect((await verifyTotpCode(secret, `${live.slice(0, 3)} ${live.slice(3)}`)).ok).toBe(true);
    expect((await verifyTotpCode(secret, "000000")).ok).toBe(false);
    expect((await verifyTotpCode(secret, "12345")).ok).toBe(false);
    expect((await verifyTotpCode(secret, "abcdef")).ok).toBe(false);
    expect((await verifyTotpCode(secret, "")).ok).toBe(false);
    expect((await verifyTotpCode(secret, live, 2 ** 40)).ok).toBe(false);
  });

  it("never throws for a stored secret that the library rejects", async () => {
    expect((await verifyTotpCode("JBSWY3DPEHPK3PXP", "123456")).ok).toBe(false);
    expect((await verifyTotpCode("!!!not-base32!!!", "123456")).ok).toBe(false);
  });

  it("enforces single-use within the tolerance window via afterTimeStep", async () => {
    const secret = generateTotpSecret();
    const live = await generate({ secret, digits: 6, period: 30 });
    const first = await verifyTotpCode(secret, live);
    expect(first.ok).toBe(true);
    expect(typeof first.timeStep).toBe("number");

    const replay = await verifyTotpCode(secret, live, first.timeStep);
    expect(replay.ok).toBe(false);
  });

  it("builds a provisioning URI with both issuer and a sanitized label", () => {
    const secret = generateTotpSecret();
    const uri = buildOtpauthUri(secret, "admin/?#:evil@host");
    expect(uri.startsWith("otpauth://totp/")).toBe(true);
    expect(uri).toContain("secret=");
    expect(uri).toContain("issuer=");
    expect(uri).not.toContain("undefined");
    expect(uri).not.toMatch(/[\r\n]/);
  });

  it("refuses to build a URI from a garbage secret", () => {
    expect(() => buildOtpauthUri("nope!", "admin")).toThrow();
  });

  it("creates a setup bundle with QR without persisting anything", async () => {
    const setup = await createTotpSetup("admin");
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.otpauthUri).toContain("secret=");
    expect(setup.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(setup.qrDataUrl.length).toBeGreaterThan(100);
  });

  it("issues distinct recovery codes and matches them by keyed HMAC", () => {
    const key = createHmac("sha256", "k").update("x").digest();
    const codes = generateRecoveryCodes(10);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[0-9a-f]{5}(-[0-9a-f]{5}){3}$/);

    const records = codes
      .map((code) => hashRecoveryCode(code, key))
      .filter((entry): entry is string => entry !== null)
      .map((hmac) => ({ hmac, usedAt: null }));
    expect(records).toHaveLength(10);

    expect(matchRecoveryCode(codes[7], records, key)).toBe(7);
    // 手抄时的大小写与分隔符差异必须不影响匹配
    expect(matchRecoveryCode(codes[7].toUpperCase().replace(/-/g, " "), records, key)).toBe(7);
    expect(
      matchRecoveryCode(codes[7], records, createHmac("sha256", "other").update("x").digest()),
    ).toBe(-1);
    expect(matchRecoveryCode("zzzz", records, key)).toBe(-1);
  });

  it("normalizes an authenticator-style secret pasted with spaces", () => {
    const secret = generateTotpSecret();
    const grouped = secret.match(/.{1,4}/g)!.join(" ");
    expect(normalizeTotpSecret(grouped)).toBe(secret);
  });
});
