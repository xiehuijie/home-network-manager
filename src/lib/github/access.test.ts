import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  clearGitHubReleaseCache,
  fetchGitHubLatestReleaseVersion,
  getGitHubAccessSettings,
  normalizeTagVersion,
  resolveGitHubUrl,
  saveGitHubAccessSettings,
} from "./access";

describe("GitHub access settings & URL resolution", () => {
  const originalDataDir = process.env.DATA_DIR;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-github-test-"));
    process.env.DATA_DIR = tempDir;
    clearGitHubReleaseCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("defaults to direct GitHub access and keeps URLs unchanged", () => {
    const settings = getGitHubAccessSettings();
    expect(settings.mode).toBe("direct");

    const releaseUrl =
      "https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_x86_64.tar.gz";
    expect(resolveGitHubUrl(releaseUrl)).toBe(releaseUrl);
  });

  it("rewrites GitHub URLs for prefix mirrors (gh-proxy.com) and replace-host mirrors (bgithub.xyz)", () => {
    const releaseUrl =
      "https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_x86_64.tar.gz";
    const apiUrl = "https://api.github.com/repos/jeessy2/ddns-go/releases/latest";
    const nonGithubUrl = "https://example.com/file.tar.gz";

    // 前缀代理镜像 gh-proxy.com
    saveGitHubAccessSettings({ mode: "mirror", mirrorPreset: "gh-proxy" });
    expect(resolveGitHubUrl(releaseUrl)).toBe(`https://gh-proxy.com/${releaseUrl}`);
    expect(resolveGitHubUrl(apiUrl)).toBe(`https://gh-proxy.com/${apiUrl}`);
    expect(resolveGitHubUrl(nonGithubUrl)).toBe(nonGithubUrl);

    // 域名镜像 bgithub.xyz
    saveGitHubAccessSettings({ mode: "mirror", mirrorPreset: "bgithub" });
    expect(resolveGitHubUrl(releaseUrl)).toBe(
      "https://bgithub.xyz/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_x86_64.tar.gz",
    );
    expect(
      resolveGitHubUrl("https://raw.githubusercontent.com/owner/repo/main/path/file.txt"),
    ).toBe("https://bgithub.xyz/owner/repo/raw/main/path/file.txt");
    expect(resolveGitHubUrl(nonGithubUrl)).toBe(nonGithubUrl);
  });

  it("validates custom mirror URLs and supports both prefix and replace-host custom mirrors", () => {
    expect(() =>
      saveGitHubAccessSettings({
        mode: "mirror",
        mirrorPreset: "custom",
        customMirrorUrl: "not-a-valid-url",
      }),
    ).toThrow("格式无效");

    saveGitHubAccessSettings({
      mode: "mirror",
      mirrorPreset: "custom",
      customMirrorUrl: "https://my-gh.example.com///",
      customMirrorStyle: "prefix",
    });
    expect(getGitHubAccessSettings().customMirrorUrl).toBe("https://my-gh.example.com");
    expect(resolveGitHubUrl("https://github.com/a/b/releases/latest")).toBe(
      "https://my-gh.example.com/https://github.com/a/b/releases/latest",
    );

    saveGitHubAccessSettings({
      mode: "mirror",
      mirrorPreset: "custom",
      customMirrorUrl: "https://mirror.example.com/",
      customMirrorStyle: "replace-host",
    });
    expect(resolveGitHubUrl("https://github.com/a/b/releases/latest")).toBe(
      "https://mirror.example.com/a/b/releases/latest",
    );
  });

  it("fetches latest release version via configured mirror and respects mirror on SSH fallback", async () => {
    saveGitHubAccessSettings({ mode: "mirror", mirrorPreset: "bgithub" });

    // 模拟 bgithub.xyz 302 重定向到 tag 页面
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: {
          location: "https://bgithub.xyz/jeessy2/ddns-go/releases/tag/v6.18.2",
        },
      }),
    );

    const version = await fetchGitHubLatestReleaseVersion("jeessy2/ddns-go", {
      bypassCache: true,
    });
    expect(version).toBe("6.18.2");
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://bgithub.xyz/jeessy2/ddns-go/releases/latest",
      expect.anything(),
    );

    // 模拟服务端不可达，走远端主机 SSH curl 兜底，确认同样使用配置的镜像地址
    fetchSpy.mockRejectedValue(new Error("network unreachable"));
    const ranCommands: string[] = [];
    const fallbackVersion = await fetchGitHubLatestReleaseVersion("MetaCubeX/mihomo", {
      bypassCache: true,
      ctx: {
        hostId: "test-host",
        async runCommand(command: string) {
          ranCommands.push(command);
          return {
            stdout: "https://bgithub.xyz/MetaCubeX/mihomo/releases/tag/v1.19.35",
            stderr: "",
            exitCode: 0,
          };
        },
        async streamCommand() {
          return { ok: true, exitCode: 0 };
        },
      },
    });
    expect(fallbackVersion).toBe("1.19.35");
    expect(ranCommands[0]).toContain("https://bgithub.xyz/MetaCubeX/mihomo/releases/latest");
  });

  it("normalizes prefixed release tags such as moby/moby docker-v29.x.x", async () => {
    expect(normalizeTagVersion("docker-v29.1.5")).toBe("29.1.5");
    expect(normalizeTagVersion("v6.18.2")).toBe("6.18.2");
    expect(normalizeTagVersion("28.0.1")).toBe("28.0.1");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ tag_name: "docker-v29.1.5" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const ver = await fetchGitHubLatestReleaseVersion("moby/moby", { bypassCache: true });
    expect(ver).toBe("29.1.5");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 302 重定向形式（如域名镜像站）同样应正确提取前缀标签版本号
    saveGitHubAccessSettings({ mode: "mirror", mirrorPreset: "bgithub" });
    fetchSpy.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: {
          location: "https://bgithub.xyz/moby/moby/releases/tag/docker-v29.2.0",
        },
      }),
    );

    const mirroredVer = await fetchGitHubLatestReleaseVersion("moby/moby", { bypassCache: true });
    expect(mirroredVer).toBe("29.2.0");
  });
});
