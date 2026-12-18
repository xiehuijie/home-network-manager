import { describe, expect, it } from "vite-plus/test";

import { appendDeployHistory, createDeployHistoryEntry } from "./history-types";

describe("deploy history utilities", () => {
  it("prepends new deploy entries, deduplicates by id, and trims to maxEntries", () => {
    let history = appendDeployHistory(
      undefined,
      createDeployHistoryEntry({
        id: "dh-1",
        module: "mesh",
        deployedAt: "2026-12-19T00:01:00.000Z",
        overallOk: true,
        summary: "first",
        nodeResults: [{ hostId: "h1", hostName: "长兴", ok: true }],
        files: [
          {
            id: "f1",
            label: "wg0.conf",
            path: "/etc/wireguard/wg0.conf",
            language: "ini",
            content: "[Interface]",
          },
        ],
      }),
      2,
    );

    history = appendDeployHistory(
      history,
      createDeployHistoryEntry({
        id: "dh-2",
        module: "mesh",
        deployedAt: "2026-12-19T00:02:00.000Z",
        overallOk: false,
        summary: "second",
        nodeResults: [{ hostId: "h1", hostName: "长兴", ok: false, error: "timeout" }],
        files: [],
      }),
      2,
    );

    history = appendDeployHistory(
      history,
      createDeployHistoryEntry({
        id: "dh-3",
        module: "mesh",
        deployedAt: "2026-12-19T00:03:00.000Z",
        overallOk: true,
        summary: "third",
        nodeResults: [{ hostId: "h1", hostName: "长兴", ok: true }],
        files: [],
      }),
      2,
    );

    expect(history).toHaveLength(2);
    expect(history[0]?.id).toBe("dh-3");
    expect(history[1]?.id).toBe("dh-2");
  });
});
