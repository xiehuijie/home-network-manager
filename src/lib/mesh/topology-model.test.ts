import { describe, expect, it } from "vite-plus/test";

import {
  buildTopologyModel,
  findFocusPath,
  type BuildTopologyInput,
  type TopologyEdge,
} from "./topology-model";
import type {
  MeshClientConfig,
  MeshConnectivityReport,
  MeshNodeConfig,
  MeshPingCheckItem,
} from "./types";

const T0 = "2026-12-18T00:00:00.000Z";
const T1 = "2026-12-19T00:00:00.000Z";

const nodes: MeshNodeConfig[] = [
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
];

const clients: MeshClientConfig[] = [
  {
    id: "r1",
    name: "iPad",
    enabled: true,
    wgAddress: "10.20.0.2",
    dns: "223.5.5.5",
    routeMode: "lan",
    privateKey: "priv-r",
    publicKey: "pub-r",
    createdAt: T0,
    updatedAt: T0,
  },
  {
    id: "d1",
    name: "iPhone",
    enabled: true,
    wgAddress: "10.20.0.3",
    dns: "223.5.5.5",
    routeMode: "lan",
    linkMode: "direct",
    privateKey: "priv-d",
    publicKey: "pub-d",
    createdAt: T0,
    updatedAt: T0,
  },
];

function roamingPing(
  fromHostId: string,
  fromName: string,
  clientId: string,
  ok = true,
  latencyMs = 12,
): MeshPingCheckItem {
  return {
    fromHostId,
    fromName,
    toHostId: `client-${clientId}`,
    toName: clientId === "r1" ? "iPad" : "iPhone",
    targetType: "roaming",
    targetIp: clientId === "r1" ? "10.20.0.2" : "10.20.0.3",
    ok,
    latencyMs: ok ? latencyMs : undefined,
    error: ok ? undefined : "目标不可达或超时",
  };
}

const pings: MeshPingCheckItem[] = [
  {
    fromHostId: "host-hz",
    fromName: "杭州",
    toHostId: "host-cx",
    toName: "长兴",
    targetType: "tunnel",
    targetIp: "10.10.0.2",
    ok: true,
    latencyMs: 8,
  },
  {
    fromHostId: "host-cx",
    fromName: "长兴",
    toHostId: "host-hz",
    toName: "杭州",
    targetType: "tunnel",
    targetIp: "10.10.0.1",
    ok: true,
    latencyMs: 8,
  },
  {
    fromHostId: "host-hz",
    fromName: "杭州",
    toHostId: "host-cx",
    toName: "长兴",
    targetType: "lan",
    targetIp: "192.168.100.10",
    ok: true,
    latencyMs: 9,
  },
  roamingPing("host-hz", "杭州", "r1", true, 16),
  roamingPing("host-cx", "长兴", "r1", true, 33),
  roamingPing("host-hz", "杭州", "d1", true, 12),
  roamingPing("host-cx", "长兴", "d1", true, 25),
];

const report: MeshConnectivityReport = {
  testedAt: T1,
  overallOk: true,
  pings,
  nodes: [
    {
      hostId: "host-hz",
      nodeName: "杭州",
      interfaceName: "wg0",
      active: true,
      listenPort: 51820,
      peers: [
        { publicKey: "pub-cx", rxBytes: 1000, txBytes: 2000 },
        {
          publicKey: "pub-d",
          latestHandshakeSec: 10,
          endpoint: "203.0.113.2:3000",
          rxBytes: 10,
          txBytes: 20,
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
        { publicKey: "pub-hz", rxBytes: 2000, txBytes: 1000 },
        {
          publicKey: "pub-d",
          latestHandshakeSec: 15,
          endpoint: "203.0.113.2:3000",
          rxBytes: 30,
          txBytes: 40,
        },
      ],
    },
  ],
  roamingClients: [
    {
      clientId: "r1",
      name: "iPad",
      wgAddress: "10.20.0.2",
      routeMode: "lan",
      linkMode: "relay",
      latestHandshakeSec: 20,
      endpoint: "203.0.113.1:2000",
      rxBytes: 500,
      txBytes: 600,
      handshakeOnline: true,
      reachable: true,
      nodeLatencies: [
        { fromHostId: "host-hz", fromName: "杭州", isHub: true, ok: true, latencyMs: 16 },
        { fromHostId: "host-cx", fromName: "长兴", isHub: false, ok: true, latencyMs: 33 },
      ],
    },
    {
      clientId: "d1",
      name: "iPhone",
      wgAddress: "10.20.0.3",
      routeMode: "lan",
      linkMode: "direct",
      latestHandshakeSec: 10,
      endpoint: "203.0.113.2:3000",
      rxBytes: 40,
      txBytes: 60,
      handshakeOnline: true,
      reachable: true,
      nodeLatencies: [
        {
          fromHostId: "host-hz",
          fromName: "杭州",
          isHub: true,
          ok: true,
          latencyMs: 12,
          handshakeOnline: true,
          rxBytes: 10,
          txBytes: 20,
        },
        {
          fromHostId: "host-cx",
          fromName: "长兴",
          isHub: false,
          ok: true,
          latencyMs: 25,
          handshakeOnline: true,
          rxBytes: 30,
          txBytes: 40,
        },
      ],
    },
  ],
};

function baseInput(overrides?: Partial<BuildTopologyInput>): BuildTopologyInput {
  return {
    nodes,
    clients,
    report,
    dedicatedRoaming: true,
    interfaceName: "wg0",
    viewMode: "all",
    onlyOnlineRoaming: false,
    showSiteLinks: true,
    search: "",
    testing: false,
    ...overrides,
  };
}

function edgeKinds(edges: TopologyEdge[]): string[] {
  return edges.map((e) => e.kind).sort();
}

describe("buildTopologyModel", () => {
  it("only connects relay clients to the hub and direct clients to every node", () => {
    const model = buildTopologyModel(baseInput());
    expect(model.nodes.map((n) => n.id)).toEqual(["host-hz", "host-cx", "client-r1", "client-d1"]);
    expect(edgeKinds(model.edges)).toEqual([
      "direct-link",
      "direct-link",
      "relay-link",
      "site-link",
    ]);

    const relayEdge = model.edges.find((e) => e.kind === "relay-link");
    expect(relayEdge?.source).toBe("host-hz");
    expect(relayEdge?.target).toBe("client-r1");
    expect(relayEdge?.status).toBe("ok");
    expect(relayEdge?.primaryLabel).toBe("16.0 ms");
    expect(relayEdge?.routeText).toBe("经 Hub 转发");

    const directEdges = model.edges.filter((e) => e.kind === "direct-link");
    expect(directEdges.map((e) => e.source).sort()).toEqual(["host-cx", "host-hz"]);
    expect(directEdges.every((e) => e.target === "client-d1")).toBe(true);
    expect(directEdges.every((e) => e.status === "ok")).toBe(true);

    const siteEdge = model.edges.find((e) => e.kind === "site-link");
    expect(siteEdge?.status).toBe("ok");
  });

  it("filters by view mode and site-link toggle", () => {
    const sitesOnly = buildTopologyModel(baseInput({ viewMode: "sites" }));
    expect(sitesOnly.nodes.map((n) => n.id)).toEqual(["host-hz", "host-cx"]);
    expect(edgeKinds(sitesOnly.edges)).toEqual(["site-link"]);

    const roamingOnly = buildTopologyModel(baseInput({ viewMode: "roaming" }));
    expect(edgeKinds(roamingOnly.edges)).toEqual(["direct-link", "direct-link", "relay-link"]);

    const noSiteLinks = buildTopologyModel(baseInput({ showSiteLinks: false }));
    expect(edgeKinds(noSiteLinks.edges)).toEqual(["direct-link", "direct-link", "relay-link"]);
  });

  it("hides offline roaming clients when onlyOnlineRoaming is on", () => {
    const offline = buildTopologyModel(
      baseInput({
        onlyOnlineRoaming: true,
        report: {
          ...report,
          roamingClients: report.roamingClients?.map((c) =>
            c.clientId === "d1" ? { ...c, reachable: false, handshakeOnline: false } : c,
          ),
        },
      }),
    );
    expect(offline.nodes.map((n) => n.id)).toEqual(["host-hz", "host-cx", "client-r1"]);
    expect(edgeKinds(offline.edges)).toEqual(["relay-link", "site-link"]);
  });

  it("flags stale clients when the report predates the client update or link mode changed", () => {
    const fresh = buildTopologyModel(baseInput());
    expect(fresh.hasStaleClient).toBe(false);

    const staleByTime = buildTopologyModel(
      baseInput({
        clients: clients.map((c) =>
          c.id === "d1" ? { ...c, updatedAt: "2026-12-20T00:00:00.000Z" } : c,
        ),
      }),
    );
    expect(staleByTime.hasStaleClient).toBe(true);

    const staleByMode = buildTopologyModel(
      baseInput({
        report: {
          ...report,
          roamingClients: report.roamingClients?.map((c) =>
            c.clientId === "d1" ? { ...c, linkMode: "relay" as const } : c,
          ),
        },
      }),
    );
    expect(staleByMode.hasStaleClient).toBe(true);
  });

  it("falls back to summarizing from report.nodes when roamingClients is absent", () => {
    const legacy: MeshConnectivityReport = {
      testedAt: T1,
      overallOk: true,
      pings,
      nodes: report.nodes,
    };
    const model = buildTopologyModel(baseInput({ report: legacy }));
    const client = model.nodes.find((n) => n.id === "client-d1");
    expect(client?.kind).toBe("client");
    if (client && client.kind === "client") {
      expect(client.data.handshakeOnline).toBe(true);
      expect(client.data.rxBytes).toBe(40);
    }
  });
});

describe("findFocusPath", () => {
  it("highlights direct client links to every node", () => {
    const model = buildTopologyModel(baseInput());
    const path = findFocusPath(model, "client-d1");
    expect(path).not.toBeNull();
    expect([...(path?.edges ?? [])].sort()).toEqual(["direct-host-cx-d1", "direct-host-hz-d1"]);
    expect(path?.nodes.has("host-hz")).toBe(true);
    expect(path?.nodes.has("host-cx")).toBe(true);
    expect(path?.chain).toEqual(["杭州", "iPhone"]);
    expect(path?.routeText).toBe("直连 2 个节点");
  });

  it("highlights the single hub link for relay clients", () => {
    const model = buildTopologyModel(baseInput());
    const path = findFocusPath(model, "client-r1");
    expect([...(path?.edges ?? [])]).toEqual(["relay-host-hz-r1"]);
    expect(path?.chain).toEqual(["杭州", "iPad"]);
    expect(path?.routeText).toBe("经 Hub 转发");
  });

  it("highlights edges connected to a focused site and builds a hub-first chain", () => {
    const model = buildTopologyModel(baseInput());
    const path = findFocusPath(model, "host-cx");
    expect([...(path?.edges ?? [])].sort()).toEqual(["direct-host-cx-d1", "site-host-hz-host-cx"]);
    expect(path?.chain).toEqual(["杭州", "长兴"]);

    const hubPath = findFocusPath(model, "host-hz");
    expect(hubPath?.chain).toEqual(["杭州"]);
    expect(hubPath?.edges.has("relay-host-hz-r1")).toBe(true);
  });

  it("returns null for unknown or missing focus", () => {
    const model = buildTopologyModel(baseInput());
    expect(findFocusPath(model, null)).toBeNull();
    expect(findFocusPath(model, "missing")).toBeNull();
  });
});
