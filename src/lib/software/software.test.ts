import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  compareVersions,
  isValidAptPackageName,
  parseAptUpgradableList,
  queryAptPackageStatus,
} from "./adapters/debian/helpers";
import { mapUnameToDdnsGoArch, parseDdnsGoVersion } from "./adapters/debian/software/ddns-go";
import {
  buildDeployDpanelScript,
  buildDockerDaemonProxySyncScript,
  DockerSoftware,
  DPANEL_CONTAINER_NAME,
  DPANEL_IMAGE_ALIYUN,
  DPANEL_IMAGE_DOCKERHUB,
  extractDockerSemver,
  parseDockerMappedPort,
} from "./adapters/debian/software/docker";
import { mapUnameToMihomoArch, parseMihomoVersion } from "./adapters/debian/software/mihomo";
import { getSystemAdapter, listSystemAdapterMetas } from "./registry";
import { HostSoftwareService } from "./service";
import { SoftwareTaskManager } from "./task-manager";
import type { CommandExecResult, HostExecutionContext, StreamActionResult } from "./types";

function createMockContext(
  hostId: string,
  handler: (cmd: string) => CommandExecResult,
): HostExecutionContext {
  return {
    hostId,
    async runCommand(command: string): Promise<CommandExecResult> {
      return handler(command);
    },
    async streamCommand(
      command: string,
      onChunk: (chunk: string) => void,
    ): Promise<StreamActionResult> {
      const res = handler(command);
      if (res.stdout) onChunk(res.stdout);
      if (res.stderr) onChunk(res.stderr);
      return { ok: (res.exitCode ?? 0) === 0, exitCode: res.exitCode ?? 0 };
    },
  };
}

describe("System-level software adapter architecture & backend cache", () => {
  let tempDir: string;
  const origDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-software-test-"));
    process.env.DATA_DIR = tempDir;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (origDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = origDataDir;
    }
  });

  it("registers Debian adapter with nginx, ddns-go, wireguard, fail2ban, mihomo, docker, curl, and wget as sibling presets", () => {
    const adapters = listSystemAdapterMetas();
    const debian = adapters.find((a) => a.id === "debian");
    expect(debian).toBeDefined();
    expect(debian?.supported).toBe(true);
    expect(debian?.software.map((s) => s.id)).toEqual([
      "nginx",
      "ddns-go",
      "wireguard",
      "fail2ban",
      "mihomo",
      "docker",
      "curl",
      "wget",
    ]);

    const adapterInstance = getSystemAdapter("debian");
    expect(adapterInstance.getSoftware("ddns-go")?.meta.installMethod).toBe("binary");
    expect(adapterInstance.getSoftware("mihomo")?.meta.installMethod).toBe("binary");
    expect(adapterInstance.getSoftware("docker")?.meta.installMethod).toBe("script");
    expect(adapterInstance.getSoftware("nginx")?.meta.installMethod).toBe("apt");
    expect(adapterInstance.getSoftware("curl")?.meta.installMethod).toBe("apt");
    expect(adapterInstance.getSoftware("wget")?.meta.installMethod).toBe("apt");
    expect(adapterInstance.getSystemActions().length).toBeGreaterThanOrEqual(2);
  });

  it("parses ddns-go & mihomo versions, maps architectures, and compares semver versions", () => {
    expect(parseDdnsGoVersion("ddns-go version v6.9.1")).toBe("6.9.1");
    expect(parseDdnsGoVersion("6.7.3")).toBe("6.7.3");
    expect(mapUnameToDdnsGoArch("x86_64")).toBe("x86_64");
    expect(mapUnameToDdnsGoArch("aarch64")).toBe("arm64");
    expect(parseMihomoVersion("Mihomo Meta v1.19.2 linux amd64")).toBe("1.19.2");
    expect(mapUnameToMihomoArch("x86_64")).toBe("amd64-compatible");
    expect(mapUnameToMihomoArch("aarch64")).toBe("arm64");
    expect(compareVersions("6.9.1", "6.8.0")).toBeGreaterThan(0);
    expect(compareVersions("6.9.1", "6.9.1")).toBe(0);
  });

  it("parses apt upgradable list (English & Chinese) and validates package names", () => {
    expect(isValidAptPackageName("openssl")).toBe(true);
    expect(isValidAptPackageName("nginx; rm -rf /")).toBe(false);

    const parsed = parseAptUpgradableList(
      [
        "Listing... Done",
        "openssl/stable-security 3.5.1-1+deb13u2 amd64 [upgradable from: 3.5.1-1+deb13u1]",
        "curl/stable 8.11.0-1 arm64 [可从该版本升级：8.10.1-1]",
      ].join("\n"),
    );

    expect(parsed).toEqual([
      {
        name: "openssl",
        repo: "stable-security",
        newVersion: "3.5.1-1+deb13u2",
        arch: "amd64",
        currentVersion: "3.5.1-1+deb13u1",
      },
      {
        name: "curl",
        repo: "stable",
        newVersion: "8.11.0-1",
        arch: "arm64",
        currentVersion: "8.10.1-1",
      },
    ]);
  });

  it("verifies Debian host, caches refreshed software state on backend, and shares across instances", async () => {
    const serviceA = new HostSoftwareService();
    const serviceB = new HostSoftwareService();

    const mockCtx = createMockContext("host-debian-1", (cmd) => {
      if (cmd.includes("OS_ID=$ID")) {
        return {
          stdout: [
            "OS_ID=debian",
            "OS_LIKE=",
            "OS_NAME=Debian GNU/Linux 13 (trixie)",
            "HAS_APT=1",
            "ARCH=amd64",
            "ELEVATE=1",
          ].join("\n"),
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("debian|ubuntu")) {
        return { stdout: "MATCH=1\n", stderr: "", exitCode: 0 };
      }
      if (cmd.includes("dpkg-query -W") && cmd.includes('"nginx"')) {
        return {
          stdout: "DPKG=install ok installed|\t|1.26.3-1\nCAND=1.26.3-2\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("dpkg-query -W") && cmd.includes('"fail2ban"')) {
        return {
          stdout: "DPKG=\nCAND=1.1.0-8\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("dpkg-query -W") && cmd.includes('"wireguard-tools"')) {
        return {
          stdout: "DPKG=install ok installed|\t|1.0.20210914-1\nCAND=1.0.20210914-1\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("dpkg-query -W") && cmd.includes('"curl"')) {
        return {
          stdout: "DPKG=install ok installed|\t|8.11.0-1\nCAND=8.11.0-1\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("dpkg-query -W") && cmd.includes('"wget"')) {
        return {
          stdout: "DPKG=install ok installed|\t|1.24.5-2\nCAND=1.25.0-1\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("command -v curl")) {
        return {
          stdout: [
            "BIN=/usr/bin/curl",
            "VER_LINE=curl 8.11.0 (x86_64-pc-linux-gnu) libcurl/8.11.0 OpenSSL/3.4.0",
            "PROTOCOLS=http https socks5",
            "FEATURES=HTTP2 HTTP3 IPv6 SSL",
          ].join("\n"),
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("command -v wget")) {
        return {
          stdout: [
            "BIN=/usr/bin/wget",
            "CONF=/etc/wgetrc",
            "VER_LINE=GNU Wget 1.24.5 built on linux-gnu.",
            "FEATURES=+cares +digest +https +ipv6",
          ].join("\n"),
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("HAS_WG=")) {
        return {
          stdout:
            "HAS_WG=1\nIFACES=wg0\nUNIT=wg-quick@wg0.service\nACTIVE=active\nENABLED=enabled\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("BIN_PATH=")) {
        return {
          stdout: "BIN_PATH=/usr/local/bin/ddns-go\nVER_OUT=v6.8.0\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("apt list --upgradable")) {
        return {
          stdout:
            "Listing... Done\nopenssl/stable-security 3.5.1-1+deb13u2 amd64 [upgradable from: 3.5.1-1+deb13u1]\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("DOCKER_BIN=")) {
        return {
          stdout: [
            "DOCKER_BIN=/usr/bin/docker",
            "DOCKER_VER=Docker version 28.1.1, build 4eba377",
            "COMPOSE_VER=2.35.1",
            "BUILDX_VER=github.com/docker/buildx v0.22.0",
            "DPKG=install ok installed|\t|5:28.1.1-1~debian.13~trixie",
            "CAND=5:28.2.0-1~debian.13~trixie",
            "APT_UPG=1",
            "INFO=28.1.1|2|0|1|5|overlay2|systemd|/var/lib/docker",
            `PANEL_NAME=${DPANEL_CONTAINER_NAME}`,
            `PANEL_STATE=running|${DPANEL_IMAGE_ALIYUN}`,
            "PANEL_PORT_RAW=0.0.0.0:8807",
            "DAEMON_PROXY=http://127.0.0.1:7890",
            "USER_IN_GROUP=1",
          ].join("\n"),
          stderr: "",
          exitCode: 0,
        };
      }
      if (cmd.includes("systemctl list-unit-files")) {
        if (cmd.includes("nginx.service")) {
          return {
            stdout: "FOUND=1\nUNIT=nginx.service\nACTIVE=active\nENABLED=enabled\n",
            stderr: "",
            exitCode: 0,
          };
        }
        if (cmd.includes("ddns-go.service")) {
          return {
            stdout: "FOUND=1\nUNIT=ddns-go.service\nACTIVE=active\nENABLED=enabled\n",
            stderr: "",
            exitCode: 0,
          };
        }
        if (cmd.includes("docker.service")) {
          return {
            stdout: "FOUND=1\nUNIT=docker.service\nACTIVE=active\nENABLED=enabled\n",
            stderr: "",
            exitCode: 0,
          };
        }
        return { stdout: "FOUND=0\n", stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    });

    const verified = await serviceA.verifyAdapter("host-debian-1", { autoDetect: true }, mockCtx);
    expect(verified.verification.ok).toBe(true);
    expect(verified.state.adapterId).toBe("debian");
    expect(verified.state.software).toHaveLength(8);
    expect(verified.state.software.every((s) => s.inspected === false)).toBe(true);

    const refreshed = await serviceA.refreshHostSoftware("host-debian-1", {}, mockCtx);
    expect(refreshed.lastRefreshedAt).toBeDefined();

    // 另一服务实例（模拟多窗口/重启后读取）直接拿到完全一致的后端缓存数据
    const cachedFromB = serviceB.getHostState("host-debian-1");
    expect(cachedFromB.lastRefreshedAt).toBe(refreshed.lastRefreshedAt);

    const nginx = cachedFromB.software.find((s) => s.id === "nginx");
    expect(nginx?.installed).toBe(true);
    expect(nginx?.installedVersion).toBe("1.26.3-1");
    expect(nginx?.latestVersion).toBe("1.26.3-2");
    expect(nginx?.upgradable).toBe(true);
    expect(nginx?.service.active).toBe("active");

    const wg = cachedFromB.software.find((s) => s.id === "wireguard");
    expect(wg?.installed).toBe(true);
    expect(wg?.service.unit).toBe("wg-quick@wg0.service");
    expect(wg?.details?.find((d) => d.label === "活跃隧道接口")?.value).toContain("wg0");

    const f2b = cachedFromB.software.find((s) => s.id === "fail2ban");
    expect(f2b?.installed).toBe(false);
    expect(f2b?.latestVersion).toBe("1.1.0-8");

    const ddns = cachedFromB.software.find((s) => s.id === "ddns-go");
    expect(ddns?.installed).toBe(true);
    expect(ddns?.installedVersion).toBe("6.8.0");
    expect(ddns?.service.active).toBe("active");
    expect(ddns?.details?.find((d) => d.label === "二进制路径")?.value).toBe(
      "/usr/local/bin/ddns-go",
    );

    const docker = cachedFromB.software.find((s) => s.id === "docker");
    expect(docker?.installed).toBe(true);
    expect(docker?.installedVersion).toBe("28.1.1");
    expect(docker?.latestVersion).toBe("28.2.0");
    expect(docker?.upgradable).toBe(true);
    expect(docker?.service.active).toBe("active");
    expect(docker?.webPreview).toEqual({
      label: "Docker 管理面板",
      port: 8807,
      scheme: "http",
      path: "/",
    });
    expect(docker?.extraActions?.map((a) => a.id)).toContain("web-panel");
    expect(docker?.extraActions?.map((a) => a.id)).toContain("dpanel-deploy");
    expect(docker?.details?.find((d) => d.label === "容器数量")?.value).toBe("2 运行中 / 共 3 个");

    const curl = cachedFromB.software.find((s) => s.id === "curl");
    expect(curl?.installed).toBe(true);
    expect(curl?.installedVersion).toBe("8.11.0-1");
    expect(curl?.upgradable).toBe(false);
    expect(curl?.service.active).toBe("none");
    expect(curl?.details?.find((d) => d.label === "二进制路径")?.value).toBe("/usr/bin/curl");

    const wget = cachedFromB.software.find((s) => s.id === "wget");
    expect(wget?.installed).toBe(true);
    expect(wget?.installedVersion).toBe("1.24.5-2");
    expect(wget?.latestVersion).toBe("1.25.0-1");
    expect(wget?.upgradable).toBe(true);
    expect(wget?.service.active).toBe("none");
    expect(wget?.details?.find((d) => d.label === "全局配置文件")?.value).toBe("/etc/wgetrc");

    expect(cachedFromB.systemUpgradable).toHaveLength(1);
    expect(cachedFromB.systemUpgradable[0].name).toBe("openssl");
    expect(cachedFromB.systemUpgradable[0].newVersion).toBe("3.5.1-1+deb13u2");
  });

  it("tracks running software tasks on backend, buffers output for reconnects, and blocks dismissing running tasks", async () => {
    const manager = new SoftwareTaskManager();
    let resolveRunner!: (value: StreamActionResult) => void;
    let pushChunk!: (chunk: string) => void;

    const created = manager.createTask(
      {
        kind: "system",
        hostId: "host-debian-1",
        hostName: "长兴",
        title: "更新软件源元数据",
        actionId: "apt-update",
      },
      (onChunk) => {
        pushChunk = onChunk;
        return new Promise<StreamActionResult>((resolve) => {
          resolveRunner = resolve;
        });
      },
    );

    expect(created.status).toBe("running");
    expect(manager.listTasks()).toHaveLength(1);
    expect(manager.dismissTask(created.id).ok).toBe(false);

    pushChunk("Hit:1 http://deb.debian.org/debian trixie InRelease\n");

    // 模拟刷新页面后重新订阅：可以拿到完整历史输出并接收后续增量输出
    const received: string[] = [];
    let doneStatus = "";
    const sub = manager.subscribe(created.id, (evt) => {
      if (evt.type === "output") received.push(evt.data);
      if (evt.type === "done") doneStatus = evt.status;
    });
    expect(sub?.task.output).toContain("Hit:1 http://deb.debian.org/debian");

    pushChunk("Reading package lists... Done\n");
    resolveRunner({ ok: true, exitCode: 0 });
    await new Promise((r) => setTimeout(r, 10));

    expect(received).toContain("Reading package lists... Done\n");
    expect(doneStatus).toBe("success");
    expect(manager.getTask(created.id)?.status).toBe("success");

    sub?.unsubscribe();
    expect(manager.dismissTask(created.id).ok).toBe(true);
    expect(manager.listTasks()).toHaveLength(0);
  });

  it("handles Docker version parsing, residual data cleanup action, and symmetric install/uninstall scripts", async () => {
    expect(extractDockerSemver("Docker version 28.1.1, build 4eba377")).toBe("28.1.1");
    expect(extractDockerSemver("5:29.1.5-1~debian.13~trixie")).toBe("29.1.5");
    expect(extractDockerSemver("docker-v29.2.0")).toBe("29.2.0");
    expect(extractDockerSemver("(none)")).toBeUndefined();

    expect(parseDockerMappedPort("0.0.0.0:8807\n[::]:8807")).toBe(8807);
    expect(parseDockerMappedPort("[::]:18807")).toBe(18807);
    expect(parseDockerMappedPort("")).toBeUndefined();

    const docker = new DockerSoftware();

    // 1. 未安装但存在残留数据目录时：不暴露 web-panel，暴露危险操作 docker-purge-data
    const uninstalledCtx = createMockContext("host-docker-residual", (cmd) => {
      if (cmd.includes("DOCKER_BIN=")) {
        return {
          stdout: [
            "DOCKER_BIN=",
            "DPKG=",
            "CAND=5:28.2.0-1~debian.13~trixie",
            "RESIDUAL=/var/lib/docker (1.4G)",
          ].join("\n"),
          stderr: "",
          exitCode: 0,
        };
      }
      return { stdout: "FOUND=0\n", stderr: "", exitCode: 0 };
    });

    const snap = await docker.inspect(uninstalledCtx);
    expect(snap.installed).toBe(false);
    expect(snap.latestVersion).toBe("28.2.0");
    expect(snap.webPreview).toBeUndefined();
    expect(snap.extraActions).toHaveLength(1);
    expect(snap.extraActions?.[0]?.id).toBe("docker-purge-data");
    expect(snap.extraActions?.[0]?.tone).toBe("danger");

    // 2. 代理 drop-in 与 DPanel 双源脚本校验
    const proxyOnScript = buildDockerDaemonProxySyncScript(
      { url: "http://127.0.0.1:7890", noProxy: "127.0.0.1,localhost" },
      { restartIfActive: true },
    );
    expect(proxyOnScript).toContain("99-hnc-proxy.conf");
    expect(proxyOnScript).toContain('Environment="HTTP_PROXY=http://127.0.0.1:7890"');
    expect(proxyOnScript).toContain("systemctl restart docker.service");

    const proxyOffScript = buildDockerDaemonProxySyncScript(null);
    expect(proxyOffScript).toContain(
      "rm -f /etc/systemd/system/docker.service.d/99-hnc-proxy.conf",
    );

    const dpanelDirectScript = buildDeployDpanelScript({ hasProxy: false });
    expect(dpanelDirectScript).toContain(`DPANEL_IMG="${DPANEL_IMAGE_ALIYUN}"`);
    expect(dpanelDirectScript).toContain(`DPANEL_IMG="${DPANEL_IMAGE_DOCKERHUB}"`);
    expect(dpanelDirectScript).toContain(`--name ${DPANEL_CONTAINER_NAME}`);

    // 3. 安装与卸载脚本对称性校验
    const streamedCmds: string[] = [];
    const lifecycleCtx = createMockContext("host-docker-lifecycle", (cmd) => {
      streamedCmds.push(cmd);
      return { stdout: "ok\n", stderr: "", exitCode: 0 };
    });

    await docker.install(lifecycleCtx, () => {});
    await docker.uninstall(lifecycleCtx, () => {});

    expect(streamedCmds).toHaveLength(2);
    const [installCmd, uninstallCmd] = streamedCmds;

    expect(installCmd).toContain("get-docker.sh");
    expect(installCmd).toContain("--mirror Aliyun");
    expect(installCmd).toContain("mirrors.aliyun.com/docker-ce/linux/");
    expect(installCmd).toContain("usermod -aG docker");
    expect(installCmd).toContain("/etc/docker/.hnc-added-users");
    expect(installCmd).toContain(DPANEL_CONTAINER_NAME);

    expect(uninstallCmd).toContain(`docker rm -f ${DPANEL_CONTAINER_NAME}`);
    expect(uninstallCmd).toContain("rm -rf /opt/hnc-dpanel");
    expect(uninstallCmd).toContain("systemctl disable --now docker.socket");
    expect(uninstallCmd).toContain("apt-get purge -y docker-ce");
    expect(uninstallCmd).toContain("99-hnc-proxy.conf");
    expect(uninstallCmd).toContain("gpasswd -d");
    expect(uninstallCmd).toContain("groupdel docker");
    expect(uninstallCmd).not.toContain("rm -rf /var/lib/docker");
  });

  it("installs libnginx-mod-stream alongside nginx on Debian", async () => {
    const adapter = getSystemAdapter("debian");
    const nginx = adapter.getSoftware("nginx");
    expect(nginx).toBeDefined();

    const streamedCmds: string[] = [];
    const ctx = createMockContext("host-nginx-1", (cmd) => {
      streamedCmds.push(cmd);
      return { stdout: "ok\n", stderr: "", exitCode: 0 };
    });

    await nginx?.install(ctx, () => {});
    expect(streamedCmds).toHaveLength(1);
    expect(streamedCmds[0]).toContain("apt-get install -y nginx libnginx-mod-stream");
    expect(streamedCmds[0]).toContain("/etc/nginx/hnc-stream.conf.hnc-install-bak");
  });

  it("distinguishes half-configured APT packages as installBroken rather than uninstalled", async () => {
    const brokenCtx = createMockContext("host-apt-broken", () => ({
      stdout: "DPKG=install ok half-configured|\t|1.26.3-3+deb13u12\nCAND=1.26.3-3+deb13u12\n",
      stderr: "",
      exitCode: 0,
    }));
    const brokenProbe = await queryAptPackageStatus(brokenCtx, "nginx");
    expect(brokenProbe).toEqual({
      installed: false,
      installBroken: true,
      installStateDetail: "install ok half-configured",
      installedVersion: "1.26.3-3+deb13u12",
      candidateVersion: "1.26.3-3+deb13u12",
      upgradable: false,
    });

    const removedCtx = createMockContext("host-apt-removed", () => ({
      stdout: "DPKG=deinstall ok config-files|\t|1.26.3-3+deb13u12\nCAND=1.26.3-3+deb13u12\n",
      stderr: "",
      exitCode: 0,
    }));
    const removedProbe = await queryAptPackageStatus(removedCtx, "nginx");
    expect(removedProbe).toEqual({
      installed: false,
      installBroken: undefined,
      installStateDetail: undefined,
      installedVersion: undefined,
      candidateVersion: "1.26.3-3+deb13u12",
      upgradable: false,
    });
  });

  it("composes reinstall as uninstall followed by install and stops when uninstall fails", async () => {
    const adapter = getSystemAdapter("debian");
    const nginx = adapter.getSoftware("nginx");
    const ddnsGo = adapter.getSoftware("ddns-go");
    expect(nginx).toBeDefined();
    expect(ddnsGo).toBeDefined();

    const okCmds: string[] = [];
    const okCtx = createMockContext("host-reinstall-ok", (cmd) => {
      okCmds.push(cmd);
      return { stdout: "ok\n", stderr: "", exitCode: 0 };
    });

    const okRes = await nginx?.executeAction(okCtx, "reinstall", () => {});
    expect(okRes?.ok).toBe(true);
    expect(okCmds).toHaveLength(2);
    expect(okCmds[0]).toContain("apt-get remove -y nginx libnginx-mod-stream");
    expect(okCmds[0]).toContain('systemctl stop "nginx.service"');
    expect(okCmds[1]).toContain("apt-get install -y nginx libnginx-mod-stream");

    const failCmds: string[] = [];
    const failCtx = createMockContext("host-reinstall-fail", (cmd) => {
      failCmds.push(cmd);
      return { stdout: "", stderr: "remove failed\n", exitCode: 100 };
    });

    const failRes = await nginx?.executeAction(failCtx, "reinstall", () => {});
    expect(failRes?.ok).toBe(false);
    expect(failCmds).toHaveLength(1);

    const ddnsCmds: string[] = [];
    const ddnsCtx = createMockContext("host-ddns-uninstall", (cmd) => {
      ddnsCmds.push(cmd);
      return { stdout: "ok\n", stderr: "", exitCode: 0 };
    });
    await ddnsGo?.uninstall(ddnsCtx, () => {});
    expect(ddnsCmds[0]).toContain("command -v ddns-go 2>/dev/null || true");
  });
});
