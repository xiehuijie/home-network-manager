import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { upsertProxySubscription } from "../proxy/store";
import { upsertProxyService } from "../services/store";
import { closeTrafficDb, insertHttpAccessLogs } from "../services/traffic-db";

import { buildDashboardOverview } from "./overview";

describe("dashboard / overview aggregator", () => {
  let tempDir = "";
  let prevDataDir: string | undefined;

  beforeEach(() => {
    prevDataDir = process.env.DATA_DIR;
    tempDir = mkdtempSync(join(tmpdir(), "hnc-dashboard-test-"));
    process.env.DATA_DIR = tempDir;
  });

  afterEach(() => {
    closeTrafficDb();
    if (prevDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = prevDataDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("aggregates nodes, mesh, services, 24h traffic, and transparent proxy cleanly", async () => {
    await upsertProxyService({
      name: "NAS",
      domains: ["nas.home.local"],
      listenPort: 443,
      upstreamScheme: "http",
      upstreamHost: "192.168.10.20",
      upstreamPort: 5000,
      sslEnabled: true,
    });

    await upsertProxySubscription({
      name: "主力订阅",
      url: "https://example.com/sub.yaml",
    });

    insertHttpAccessLogs([
      {
        ts: Date.now() - 10_000,
        hostId: "h1",
        hostName: "杭州",
        serviceId: "svc-nas",
        serviceName: "NAS",
        domain: "nas.home.local",
        clientIp: "192.168.10.99",
        method: "GET",
        uri: "/",
        status: 200,
        requestTimeMs: 12,
        upstreamTimeMs: 10,
        bytesSent: 1024,
        requestLength: 120,
        userAgent: "Mozilla",
        referer: "",
      },
    ]);

    const overview = buildDashboardOverview();
    expect(overview.healthScore).toBeGreaterThanOrEqual(0);
    expect(overview.healthScore).toBeLessThanOrEqual(100);
    expect(overview.services.enabledProxies).toBe(1);
    expect(overview.services.traffic24h.totalRequests).toBe(1);
    expect(overview.services.traffic24h.totalBytesSent).toBe(1024);
    expect(overview.proxy.enabledSubscriptions).toBe(1);
    expect(overview.mesh.nodeCount).toBe(0);
  });
});
