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
    expect(() =>
      createRouter({ name: "", baseUrl: "http://1.1.1.1", username: "admin", password: "p" }),
    ).toThrow();
    expect(() =>
      createRouter({ name: "R", baseUrl: "ftp://1.1.1.1", username: "admin", password: "p" }),
    ).toThrow();
    expect(() =>
      createRouter({ name: "R", baseUrl: "http://1.1.1.1", username: "  ", password: "p" }),
    ).toThrow();
    expect(() =>
      createRouter({ name: "R", baseUrl: "http://1.1.1.1", username: "admin", password: "" }),
    ).toThrow();
  });

  it("creates, lists, updates and deletes routers", () => {
    const created = createRouter({
      name: " 主路由 ",
      baseUrl: "http://192.168.9.1/",
      username: " admin ",
      password: "p@ss",
      tags: ["a", "a", " b "],
      description: " home ",
    });
    expect(created.name).toBe("主路由");
    expect(created.baseUrl).toBe("http://192.168.9.1"); // 去尾斜杠
    expect(created.username).toBe("admin"); // 去空白
    expect(created.password).toBe("p@ss");
    expect(created.tags).toEqual(["a", "b"]); // 去重去空
    expect(listRouters()).toHaveLength(1);

    // 密码留空保留旧值，用户名留空保留旧值
    expect(updateRouter(created.id, { password: "" })?.password).toBe("p@ss");
    expect(updateRouter(created.id, { password: "new" })?.password).toBe("new");
    expect(updateRouter(created.id, { username: "  " })?.username).toBe("admin");
    expect(updateRouter(created.id, { username: "root" })?.username).toBe("root");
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
          baseUrl: "http://10.0.0.1/",
          username: "admin",
          password: "secret",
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
    expect(record.baseUrl).toBe("http://10.0.0.1");
    expect(record.vendor).toBe("ikuai");
    expect(Object.keys(record)).not.toContain("evil");
  });

  it("tolerates a legacy record lacking username/password (defaults to empty)", () => {
    fs.writeFileSync(
      path.join(tmpDir, "routers.json"),
      JSON.stringify([{ id: "r1", name: "Old", baseUrl: "http://10.0.0.1", token: "obsolete" }]),
      "utf8",
    );
    const routers = listRouters();
    expect(routers).toHaveLength(1);
    expect(routers[0]?.username).toBe("");
    expect(routers[0]?.password).toBe("");
    expect(Object.keys(routers[0] ?? {})).not.toContain("token");
  });

  it("persists lastStatus and lastConnectedAt when online", () => {
    const created = createRouter({
      name: "R",
      baseUrl: "http://1.1.1.1",
      username: "admin",
      password: "p",
    });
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
