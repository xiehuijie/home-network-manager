import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { setupAdminPassword, updateAdminPassword } from "../auth";
import { computeIpv4NetworkCidr, isValidHostsIp, isValidIpOrCidr, isValidIpv6 } from "../net/ip";
import { signPreviewAuthCookie, verifyPreviewAuthCookie } from "../preview/proxy-session";
import { JsonFileStore } from "./json-store";

describe("JsonFileStore", () => {
  let tmpDir: string;
  let prevDataDir: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hnc-json-store-test-"));
    prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = prevDataDir;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writes atomically and preserves corrupt files instead of silently wiping", () => {
    const store = new JsonFileStore<{ count: number }>({
      filename: "sample.json",
      createDefault: () => ({ count: 0 }),
    });

    store.write({ count: 42 });
    expect(store.read()).toEqual({ count: 42 });

    // 模拟文件损坏
    fs.writeFileSync(store.getFilePath(), "{broken json", "utf8");
    expect(store.read()).toEqual({ count: 0 });

    const files = fs.readdirSync(tmpDir);
    expect(files.some((f) => f.startsWith("sample.json.corrupt.") && f.endsWith(".bak"))).toBe(
      true,
    );
  });

  it("serializes concurrent async updates without losing mutations", async () => {
    const store = new JsonFileStore<{ items: number[] }>({
      filename: "concurrent.json",
      createDefault: () => ({ items: [] }),
    });

    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        store.update(async (cur) => {
          await new Promise((r) => setTimeout(r, 2));
          return { items: [...cur.items, idx] };
        }),
      ),
    );

    const finalState = store.read();
    expect(finalState.items).toHaveLength(10);
    expect(new Set(finalState.items).size).toBe(10);
  });

  it("revokes preview auth cookies automatically when admin password changes", async () => {
    await setupAdminPassword("InitialPass123!");
    const cookie = signPreviewAuthCookie("pv-a1b2c3d4e5f6");
    expect(verifyPreviewAuthCookie(cookie, "pv-a1b2c3d4e5f6")).toBe(true);

    await updateAdminPassword("InitialPass123!", "RotatedPass456!");
    expect(verifyPreviewAuthCookie(cookie, "pv-a1b2c3d4e5f6")).toBe(false);
  });
});

describe("strict IP/CIDR utilities (ipaddr.js)", () => {
  it("rejects malformed strings that loose regexes previously accepted", () => {
    expect(isValidIpOrCidr("999.999.999.999/99")).toBe(false);
    expect(isValidIpOrCidr("...///:::")).toBe(false);
    expect(isValidIpOrCidr("192.168.1.1/33")).toBe(false);
    expect(isValidIpOrCidr("2001:db8::1/129")).toBe(false);
    expect(isValidIpv6("2001::db8::1")).toBe(false);
  });

  it("accepts valid IPv4/IPv6/CIDR and computes network CIDR", () => {
    expect(isValidIpOrCidr("192.168.10.0/24")).toBe(true);
    expect(isValidIpOrCidr("2409:8a28:c10:abd1::925")).toBe(true);
    expect(isValidIpOrCidr("2409:8a28:c10:abd1::/64")).toBe(true);
    expect(isValidHostsIp("fe80::1%eth0")).toBe(true);
    expect(computeIpv4NetworkCidr("192.168.10.10/24")).toBe("192.168.10.0/24");
  });
});
