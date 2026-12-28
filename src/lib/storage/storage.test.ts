import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createJsonStore } from "./json-store";
import { fArray, fNumber, fOptional, fString, looseObject, object, withFallback } from "./schema";

const docField = looseObject({
  version: withFallback(fOptional(fNumber({ int: true })), () => 1),
  name: fString({ trim: true }),
  tags: fOptional(fArray(fString())),
});

describe("json-store", () => {
  let tempDir: string;
  const originalDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-store-test-"));
    process.env.DATA_DIR = tempDir;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
  });

  it("round-trips schema-validated documents", async () => {
    const store = createJsonStore("doc.json", docField);
    expect(store.read()).toBeNull();

    await store.write({ version: 2, name: "  gateway  ", tags: ["a"] });
    const loaded = store.read();
    expect(loaded).toEqual({ version: 2, name: "gateway", tags: ["a"] });
  });

  it("returns null for corrupted json or schema-invalid documents", () => {
    const store = createJsonStore("bad.json", docField);
    writeFileSync(join(tempDir, "bad.json"), "{ not json", "utf8");
    expect(store.read()).toBeNull();

    writeFileSync(join(tempDir, "bad.json"), JSON.stringify({ version: "x" }), "utf8");
    let failure: string | null = null;
    expect(store.readSafe((f) => (failure = f.reason))).toBeNull();
    expect(failure).toBe("schema");
  });

  it("serializes concurrent mutate calls without losing updates", async () => {
    const store = createJsonStore("counter.json", object({ count: fNumber({ int: true }) }));
    await store.write({ count: 0 });

    await Promise.all(
      Array.from({ length: 20 }, () =>
        store.mutate((current) => ({ count: (current?.count ?? 0) + 1 })),
      ),
    );

    expect(store.read()).toEqual({ count: 20 });
  });

  it("leaves no stray temp files after writes", async () => {
    const store = createJsonStore("clean.json", docField);
    await Promise.all([
      store.write({ version: 1, name: "a" }),
      store.write({ version: 2, name: "b" }),
      store.mutate(() => ({ version: 3, name: "c" })),
    ]);
    const files = readdirSync(tempDir);
    expect(files.filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(files).toContain("clean.json");
  });
});

describe("schema", () => {
  it("looseObject keeps unknown fields and applies defaults", () => {
    const parsed = docField.parse({ version: "bad", name: " x ", future: true });
    expect(parsed).toEqual({ version: 1, name: "x", future: true });
  });

  it("object rejects missing required fields", () => {
    const strict = object({ id: fString({ nonEmpty: true }) });
    expect(() => strict.parse({})).toThrow(/schema/);
  });
});
