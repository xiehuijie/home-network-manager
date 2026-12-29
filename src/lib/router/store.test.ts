import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createRouter,
  deleteRouter,
  getRouterRecord,
  listRouters,
  saveRouterStatus,
  updateRouter,
} from "./store";

describe("router store", () => {
  let tmpDir: string;
  let prevDataDir: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hnc-router-store-"));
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

  it("rejects invalid create input", () => {
    expect(() => createRouter({ name: "", baseUrl: "https://1.1.1.1", token: "t" })).toThrow();
    expect(() => createRouter({ name: "R", baseUrl: "ftp://1.1.1.1", token: "t" })).toThrow();
    expect(() => createRouter({ name: "R", baseUrl: "https://1.1.1.1", token: "  " })).toThrow();
  });

  it("creates, lists, updates and deletes routers", () => {
    const created = createRouter({
      name: " 主路由 ",
      baseUrl: "https://192.168.9.1/",
      token: "tk",
      tags: ["a", "a", " b "],
      description: " home ",
    });
    expect(created.name).toBe("主路由");
    expect(created.baseUrl).toBe("https://192.168.9.1"); // 去尾斜杠
    expect(created.tags).toEqual(["a", "b"]); // 去重去空
    expect(listRouters()).toHaveLength(1);

    // token 留空保留旧值
    expect(updateRouter(created.id, { token: "  " })?.token).toBe("tk");
    expect(updateRouter(created.id, { token: "new" })?.token).toBe("new");
    expect(() => updateRouter(created.id, { baseUrl: "not-a-url" })).toThrow();

    expect(deleteRouter(created.id)).toBe(true);
    expect(deleteRouter(created.id)).toBe(false);
    expect(listRouters()).toHaveLength(0);
  });

  it("drops undeclared fields and forces vendor on read (field whitelist)", () => {
    fs.writeFileSync(
      path.join(tmpDir, "routers.json"),
      JSON.stringify([
        {
          id: "r1",
          name: "RT",
          baseUrl: "https://10.0.0.1/",
          token: "tk",
          tags: [],
          vendor: "openwrt",
          evil: "should-be-dropped",
          createdAt: "2020-01-01T00:00:00.000Z",
          updatedAt: "2020-01-01T00:00:00.000Z",
        },
      ]),
      "utf8",
    );
    const routers = listRouters();
    expect(routers).toHaveLength(1);
    const record = routers[0];
    expect(record.id).toBe("r1");
    expect(record.baseUrl).toBe("https://10.0.0.1");
    expect(record.vendor).toBe("ikuai");
    expect(Object.keys(record)).not.toContain("evil");
  });

  it("persists lastStatus and lastConnectedAt when online", () => {
    const created = createRouter({ name: "R", baseUrl: "https://1.1.1.1", token: "t" });
    saveRouterStatus(created.id, {
      routerId: created.id,
      status: "online",
      collectedAt: "2024-01-01T00:00:00.000Z",
      system: { version: "3.0.8" },
    });
    const record = getRouterRecord(created.id);
    expect(record?.lastStatus?.system?.version).toBe("3.0.8");
    expect(record?.lastConnectedAt).toBe("2024-01-01T00:00:00.000Z");
  });
});
