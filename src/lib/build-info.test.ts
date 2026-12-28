import { describe, expect, it } from "vite-plus/test";

import { getAppAboutInfo, parseRecentCommits } from "./build-info";

describe("build-info metadata", () => {
  it("parses recent git commit log lines", () => {
    const raw = [
      "2fb448d\u001f2026-12-18T20:45:00+08:00\u001fxiehuijie\u001fchore(config): add domain",
      "5e11c8e\u001f2026-12-18T20:40:00+08:00\u001fxiehuijie\u001ffix(preview): cookie ttl",
    ].join("\n");

    const list = parseRecentCommits(raw);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      shortSha: "2fb448d",
      date: "2026-12-18T20:45:00+08:00",
      author: "xiehuijie",
      message: "chore(config): add domain",
    });
  });

  it("collects runtime and git metadata in non-production mode", () => {
    const info = getAppAboutInfo();
    expect(info.appName).toBe("Home Network Console");
    expect(info.mode).toBe("development");
    expect(info.runtime.nodeVersion).toBe(process.version);
    expect(info.build.commitShort.length).toBeGreaterThan(0);
    expect(info.devInfo).toBeDefined();
    expect(Array.isArray(info.devInfo?.recentCommits)).toBe(true);
  });
});
