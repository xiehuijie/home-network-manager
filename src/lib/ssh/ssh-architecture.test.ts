import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { runAsRootScript } from "../software/adapters/debian/helpers";
import { SshActivityStore, type SshActivityStreamEvent } from "./activity-store";
import {
  buildInteractiveProxyInitCommand,
  DEFAULT_HOST_NO_PROXY,
  wrapCommandWithHooks,
} from "./proxy-hook";
import { createSshHost, getSshHostRecord, updateSshHost } from "./store";

describe("SSH proxy pre-hook, host proxy config & activity store", () => {
  const originalDataDir = process.env.DATA_DIR;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-ssh-arch-test-"));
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

  it("injects proxy env vars into normal commands, asRoot scripts, legacy runAsRootScript, and interactive shells", () => {
    const proxy = {
      enabled: true,
      url: "http://192.168.10.10:7890",
    };

    // 普通命令
    const normal = wrapCommandWithHooks("curl -I https://example.com", { proxy });
    expect(normal.appliedProxyUrl).toBe("http://192.168.10.10:7890");
    expect(normal.wrappedCommand).toContain("export http_proxy='http://192.168.10.10:7890'");
    expect(normal.wrappedCommand).toContain(`no_proxy='${DEFAULT_HOST_NO_PROXY}'`);
    expect(normal.wrappedCommand).toContain("curl -I https://example.com");

    // 原生 asRoot=true（注入在 sudo sh -c 内部）
    const asRoot = wrapCommandWithHooks("apt-get update", { asRoot: true, proxy });
    expect(asRoot.appliedProxyUrl).toBe("http://192.168.10.10:7890");
    expect(asRoot.wrappedCommand).toContain("sudo -n sh -c '");
    expect(asRoot.wrappedCommand).toContain("http_proxy=");
    expect(asRoot.wrappedCommand).toContain("apt-get update");

    // 兼容旧版 runAsRootScript（自动注入 sudo -n env ... 穿透 env_reset）
    const legacy = wrapCommandWithHooks(runAsRootScript("apt-get install -y curl"), { proxy });
    expect(legacy.wrappedCommand).toContain("sudo -n env http_proxy='http://192.168.10.10:7890'");

    // 交互式 Shell 初始化命令（带前导空格避免污染 history）
    const interactive = buildInteractiveProxyInitCommand(proxy);
    expect(interactive?.proxyUrl).toBe("http://192.168.10.10:7890");
    expect(interactive?.command.startsWith(" export http_proxy=")).toBe(true);
    expect(interactive?.command.endsWith("\n")).toBe(true);

    // 未启用代理时原样返回
    const disabled = wrapCommandWithHooks("uname -a", {
      proxy: { enabled: false, url: "http://192.168.10.10:7890" },
    });
    expect(disabled.appliedProxyUrl).toBeUndefined();
    expect(disabled.wrappedCommand).toBe("uname -a");
  });

  it("validates and persists per-host proxy settings in store", () => {
    const created = createSshHost({
      name: "杭州节点",
      host: "192.168.10.10",
      port: 22,
      username: "root",
      authType: "password",
      password: "secret",
    });

    // 非法协议应被拒绝
    expect(() =>
      updateSshHost(created.id, {
        proxy: { enabled: true, url: "ftp://192.168.10.10:21" },
      }),
    ).toThrow("仅支持 http://");

    const updated = updateSshHost(created.id, {
      proxy: {
        enabled: true,
        url: "http://192.168.10.10:7890",
        noProxy: "127.0.0.1,localhost",
      },
    });
    expect(updated?.proxy).toEqual({
      enabled: true,
      url: "http://192.168.10.10:7890",
      noProxy: "127.0.0.1,localhost",
    });

    const record = getSshHostRecord(created.id);
    expect(record?.proxy?.enabled).toBe(true);
    expect(record?.proxy?.url).toBe("http://192.168.10.10:7890");
  });

  it("records SSH activities in SQLite, broadcasts live transcripts, filters, and preserves active sessions on clear", () => {
    const store = new SshActivityStore({
      db: null,
      dbPath: null,
      activeEntries: new Map(),
    });

    const keepalive = store.openActivity({
      hostId: "host-1",
      hostName: "杭州",
      category: "host_keepalive",
      reason: "后台长连接与保活通道",
      proxyUrl: "http://192.168.10.10:7890",
      initialTranscript: "[init] connected\n",
    });

    const install = store.openActivity({
      hostId: "host-1",
      hostName: "杭州",
      category: "software_install",
      reason: "安装 Mihomo (Clash)",
      commandPreview: "curl -fSL ...",
      asRoot: true,
    });

    // 实时只读订阅
    const events: SshActivityStreamEvent[] = [];
    const sub = store.subscribe(keepalive.id, (evt) => events.push(evt));
    expect(sub?.detail.transcript).toContain("[init] connected");

    store.appendTranscript(keepalive.id, "[probe] OS=Debian 13\n");
    expect(events).toEqual([{ type: "chunk", data: "[probe] OS=Debian 13\n" }]);

    // 完成安装任务
    store.appendTranscript(install.id, "Downloading mihomo...\nDone!\n");
    store.closeActivity(install.id, { status: "completed", exitCode: 0 });

    // 列表排序：活跃会话置顶
    const list = store.listHostActivities("host-1");
    expect(list.total).toBe(2);
    expect(list.activeCount).toBe(1);
    expect(list.items[0].id).toBe(keepalive.id);
    expect(list.items[0].status).toBe("active");
    expect(list.items[1].id).toBe(install.id);
    expect(list.items[1].status).toBe("completed");

    // 分类筛选
    const installOnly = store.listHostActivities("host-1", { category: "software_install" });
    expect(installOnly.items).toHaveLength(1);
    expect(installOnly.items[0].reason).toBe("安装 Mihomo (Clash)");

    // 清空历史仅删除已结束会话，保留活跃会话
    const deleted = store.clearHostHistory("host-1");
    expect(deleted).toBe(1);
    const afterClear = store.listHostActivities("host-1");
    expect(afterClear.total).toBe(1);
    expect(afterClear.items[0].id).toBe(keepalive.id);

    sub?.unsubscribe();
    store.close();

    // 模拟服务重启：新实例读取磁盘时自动把遗留 active 标记为 closed
    const restartedStore = new SshActivityStore({
      db: null,
      dbPath: null,
      activeEntries: new Map(),
    });
    const recovered = restartedStore.getActivity(keepalive.id);
    expect(recovered?.status).toBe("closed");
    expect(recovered?.error).toContain("服务重启");
    restartedStore.close();
  });
});
