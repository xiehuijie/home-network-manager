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

  it("records SSH activities with module metadata, live broadcast, cancellation, and restart recovery", async () => {
    const store = new SshActivityStore({
      db: null,
      dbPath: null,
      activeEntries: new Map(),
    });

    const keepalive = store.openActivity({
      hostId: "host-1",
      hostName: "杭州",
      category: "host",
      kind: "session",
      reason: "后台长连接与保活通道",
      proxyUrl: "http://192.168.10.10:7890",
      metadata: { action: "保活长连接" },
      initialTranscript: "[init] connected\n",
    });

    const install = store.openActivity({
      hostId: "host-1",
      hostName: "杭州",
      category: "software",
      kind: "task",
      reason: "安装 Mihomo (Clash)",
      commandPreview: "curl -fSL ...",
      asRoot: true,
      metadata: {
        adapter: "Debian",
        packageName: "Mihomo (Clash)",
        action: "安装",
      },
    });

    let cancelledCalled = false;
    const cancelTask = store.openActivity({
      hostId: "host-1",
      hostName: "杭州",
      category: "software",
      kind: "task",
      reason: "执行软件特殊操作：Nginx · 重载配置",
      metadata: {
        adapter: "Debian",
        packageName: "Nginx",
        action: "特殊操作",
        extraAction: "重载配置",
      },
      onCancel: () => {
        cancelledCalled = true;
      },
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

    // 手动提前终止任务，应调用 cancelHandler 并保留 cancelled 历史状态
    expect(store.getActivity(cancelTask.id)?.cancellable).toBe(true);
    const cancelRes = await store.cancelActivity(cancelTask.id, "用户取消测试");
    expect(cancelRes.ok).toBe(true);
    expect(cancelledCalled).toBe(true);
    expect(store.getActivity(cancelTask.id)?.status).toBe("cancelled");
    expect(store.getActivity(cancelTask.id)?.transcript).toContain("用户取消测试");
    // 后续重复 close 不得覆盖 cancelled 状态
    store.closeActivity(cancelTask.id, { status: "failed", exitCode: 130 });
    expect(store.getActivity(cancelTask.id)?.status).toBe("cancelled");

    // 列表排序：活跃会话置顶
    const list = store.listHostActivities("host-1");
    expect(list.total).toBe(3);
    expect(list.activeCount).toBe(1);
    expect(list.items[0].id).toBe(keepalive.id);
    expect(list.items[0].status).toBe("active");

    // 按模块分类筛选 + 元数据检索
    const softwareOnly = store.listHostActivities("host-1", { category: "software" });
    expect(softwareOnly.items).toHaveLength(2);
    const nginxSearch = store.listHostActivities("host-1", { search: "重载配置" });
    expect(nginxSearch.items).toHaveLength(1);
    expect(nginxSearch.items[0].metadata).toMatchObject({
      adapter: "Debian",
      packageName: "Nginx",
      action: "特殊操作",
      extraAction: "重载配置",
    });

    // 清空历史仅删除已结束会话，保留活跃会话
    const deleted = store.clearHostHistory("host-1");
    expect(deleted).toBe(2);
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
