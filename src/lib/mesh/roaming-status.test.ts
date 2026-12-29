import { describe, expect, it } from "vite-plus/test";

import { summarizeRoamingClients } from "./roaming-status";
import type {
  MeshClientConfig,
  MeshNodeConfig,
  MeshNodeRuntimeStatus,
  MeshPingCheckItem,
} from "./types";

const nodes: MeshNodeConfig[] = [
  {
    hostId: "host-cx",
    name: "长兴",
    isHub: false,
    endpoint: "ddns-cx.example.com",
    remoteInterface: "ens3",
    wgAddress: "10.10.0.2",
    lanCidr: "192.168.100.0/24",
    routerGateway: "192.168.100.1",
    staticAddress: "192.168.100.10/24",
    dnsPrimary: "223.5.5.5",
    dnsSecondary: "114.114.114.114",
    privateKey: "priv-cx",
    publicKey: "pub-cx",
  },
  {
    hostId: "host-hz",
    name: "杭州",
    isHub: true,
    endpoint: "ddns-hz.example.com",
    remoteInterface: "ens3",
    wgAddress: "10.10.0.1",
    lanCidr: "192.168.10.0/24",
    routerGateway: "192.168.10.1",
    staticAddress: "192.168.10.10/24",
    dnsPrimary: "223.5.5.5",
    dnsSecondary: "114.114.114.114",
    privateKey: "priv-hz",
    publicKey: "pub-hz",
  },
];

function makePing(overrides: Partial<MeshPingCheckItem>): MeshPingCheckItem {
  return {
    fromHostId: "host-hz",
    fromName: "杭州",
    toHostId: "client-1",
    toName: "iPhone",
    targetType: "roaming",
    targetIp: "10.20.0.2",
    ok: true,
    latencyMs: 10,
    ...overrides,
  };
}

describe("summarizeRoamingClients", () => {
  it("aggregates direct clients across all node runtimes", () => {
    const client: MeshClientConfig = {
      id: "1",
      name: "iPhone",
      enabled: true,
      wgAddress: "10.20.0.2",
      dns: "223.5.5.5",
      routeMode: "lan",
      linkMode: "direct",
      privateKey: "priv",
      publicKey: "pub-direct",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const runtimes: MeshNodeRuntimeStatus[] = [
      {
        hostId: "host-hz",
        nodeName: "杭州",
        interfaceName: "wg0",
        active: true,
        listenPort: 51820,
        peers: [
          {
            publicKey: "pub-direct",
            endpoint: "203.0.113.8:40000",
            latestHandshakeSec: 60,
            rxBytes: 100,
            txBytes: 200,
          },
        ],
      },
      {
        hostId: "host-cx",
        nodeName: "长兴",
        interfaceName: "wg0",
        active: true,
        listenPort: 51820,
        peers: [
          {
            publicKey: "pub-direct",
            endpoint: "203.0.113.9:50000",
            latestHandshakeSec: 12,
            rxBytes: 30,
            txBytes: 70,
          },
        ],
      },
    ];
    const pings = [
      makePing({ fromHostId: "host-hz", fromName: "杭州", toHostId: "client-1", latencyMs: 16 }),
      makePing({ fromHostId: "host-cx", fromName: "长兴", toHostId: "client-1", latencyMs: 33 }),
    ];

    const [summary] = summarizeRoamingClients(nodes, [client], runtimes, true, pings);
    expect(summary.linkMode).toBe("direct");
    expect(summary.handshakeOnline).toBe(true);
    expect(summary.latestHandshakeSec).toBe(12);
    expect(summary.endpoint).toBe("203.0.113.9:50000");
    expect(summary.rxBytes).toBe(130);
    expect(summary.txBytes).toBe(270);
    expect(summary.reachable).toBe(true);
    // Hub 排前，且每个节点带各自的链路运行态
    expect(summary.nodeLatencies.map((l) => l.fromName)).toEqual(["杭州", "长兴"]);
    expect(summary.nodeLatencies[0].handshakeOnline).toBe(true);
    expect(summary.nodeLatencies[0].rxBytes).toBe(100);
    expect(summary.nodeLatencies[1].rxBytes).toBe(30);
    expect(summary.nodeLatencies[1].latestHandshakeSec).toBe(12);
  });

  it("marks direct clients offline when no node has a fresh handshake", () => {
    const client: MeshClientConfig = {
      id: "1",
      name: "iPhone",
      enabled: true,
      wgAddress: "10.20.0.2",
      dns: "223.5.5.5",
      routeMode: "lan",
      linkMode: "direct",
      privateKey: "priv",
      publicKey: "pub-direct",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const runtimes: MeshNodeRuntimeStatus[] = [
      {
        hostId: "host-hz",
        nodeName: "杭州",
        interfaceName: "wg0",
        active: true,
        peers: [{ publicKey: "pub-direct", latestHandshakeSec: 900, rxBytes: 5, txBytes: 6 }],
      },
    ];
    const [summary] = summarizeRoamingClients(nodes, [client], runtimes, true, [
      makePing({ ok: false, error: "超时" }),
    ]);
    expect(summary.handshakeOnline).toBe(false);
    expect(summary.reachable).toBe(false);
    expect(summary.nodeLatencies[0].handshakeOnline).toBe(false);
    expect(summary.nodeLatencies[1].handshakeOnline).toBeUndefined();
  });

  it("reads relay clients from the hub runtime only (dedicated roaming interface)", () => {
    const relay: MeshClientConfig = {
      id: "2",
      name: "iPad",
      enabled: true,
      wgAddress: "10.20.0.3",
      dns: "223.5.5.5",
      routeMode: "all",
      privateKey: "priv",
      publicKey: "pub-relay",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const runtimes: MeshNodeRuntimeStatus[] = [
      {
        hostId: "host-hz",
        nodeName: "杭州",
        interfaceName: "wg0",
        active: true,
        peers: [],
        roamingInterface: {
          interfaceName: "wg-roam",
          active: true,
          peers: [
            {
              publicKey: "pub-relay",
              endpoint: "203.0.113.8:54321",
              latestHandshakeSec: 18,
              rxBytes: 20480,
              txBytes: 40960,
            },
          ],
        },
      },
      {
        hostId: "host-cx",
        nodeName: "长兴",
        interfaceName: "wg0",
        active: true,
        peers: [{ publicKey: "pub-relay", latestHandshakeSec: 1, rxBytes: 999, txBytes: 999 }],
      },
    ];
    const [summary] = summarizeRoamingClients(nodes, [relay], runtimes, true, [
      makePing({ fromHostId: "host-hz", toHostId: "client-2", ok: true }),
      makePing({ fromHostId: "host-cx", toHostId: "client-2", ok: false, error: "超时" }),
    ]);
    expect(summary.linkMode).toBe("relay");
    expect(summary.handshakeOnline).toBe(true);
    expect(summary.endpoint).toBe("203.0.113.8:54321");
    expect(summary.rxBytes).toBe(20480);
    expect(summary.txBytes).toBe(40960);
    expect(summary.reachable).toBe(true);
    expect(summary.nodeLatencies[0].rxBytes).toBeUndefined();
  });
});
