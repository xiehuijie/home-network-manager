import { describe, expect, it } from "vite-plus/test";

import { buildTopologyModel } from "./topology-model";
import { layoutTopology, topologyNodeSize } from "./topology-layout";
import type { MeshClientConfig, MeshConnectivityReport, MeshNodeConfig } from "./types";

const T0 = "2026-12-18T00:00:00.000Z";

function siteNode(hostId: string, name: string, isHub: boolean, octet: number): MeshNodeConfig {
  return {
    hostId,
    name,
    isHub,
    endpoint: `${hostId}.example.com`,
    remoteInterface: "ens3",
    wgAddress: `10.10.0.${octet}`,
    lanCidr: `192.168.${octet}.0/24`,
    routerGateway: `192.168.${octet}.1`,
    staticAddress: `192.168.${octet}.10/24`,
    dnsPrimary: "223.5.5.5",
    dnsSecondary: "114.114.114.114",
    privateKey: `priv-${hostId}`,
    publicKey: `pub-${hostId}`,
  };
}

function client(id: string, name: string, linkMode?: "relay" | "direct"): MeshClientConfig {
  return {
    id,
    name,
    enabled: true,
    wgAddress: `10.20.0.${id === "relay" ? 2 : 3}`,
    dns: "223.5.5.5",
    routeMode: "lan",
    ...(linkMode ? { linkMode } : {}),
    privateKey: `priv-${id}`,
    publicKey: `pub-${id}`,
    createdAt: T0,
    updatedAt: T0,
  };
}

function buildModel() {
  const nodes = [
    siteNode("hub", "杭州", true, 1),
    siteNode("site-a", "长兴", false, 2),
    siteNode("site-b", "嘉兴", false, 3),
  ];
  const clients = [client("relay", "iPad"), client("direct", "iPhone", "direct")];
  const report: MeshConnectivityReport = {
    testedAt: T0,
    overallOk: true,
    pings: [],
    nodes: [],
    roamingClients: [],
  };
  return buildTopologyModel({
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
  });
}

describe("layoutTopology", () => {
  it("assigns finite deterministic positions and separates hub, sites and clients", () => {
    const model = buildModel();
    const layout = layoutTopology(model);

    for (const node of model.nodes) {
      const pos = layout.positions[node.id];
      expect(pos).toBeDefined();
      expect(Number.isFinite(pos.x)).toBe(true);
      expect(Number.isFinite(pos.y)).toBe(true);
    }

    const hubPos = layout.positions.hub;
    const sitePos = layout.positions["site-b"];
    const directPos = layout.positions["client-direct"];
    expect(hubPos.x).toBeLessThan(sitePos.x);
    expect(sitePos.x).toBeLessThan(directPos.x);
  });

  it("does not overlap any node rectangles", () => {
    const model = buildModel();
    const layout = layoutTopology(model);

    for (let i = 0; i < model.nodes.length; i += 1) {
      for (let j = i + 1; j < model.nodes.length; j += 1) {
        const a = model.nodes[i];
        const b = model.nodes[j];
        const pa = layout.positions[a.id];
        const pb = layout.positions[b.id];
        const sa = topologyNodeSize(a.kind);
        const sb = topologyNodeSize(b.kind);
        const separatedX = pa.x + sa.width <= pb.x || pb.x + sb.width <= pa.x;
        const separatedY = pa.y + sa.height <= pb.y || pb.y + sb.height <= pa.y;
        expect(separatedX || separatedY).toBe(true);
      }
    }
  });

  it("derives site-link handles from vertical node order and ignores site loops in layout", () => {
    const model = buildModel();
    const layout = layoutTopology(model);
    const siteEdges = model.edges.filter((e) => e.kind === "site-link");
    // 3 个站点 → 3 条两两全互联边
    expect(siteEdges).toHaveLength(3);
    for (const edge of siteEdges) {
      const handles = layout.siteEdgeHandles[edge.id];
      expect(handles).toBeDefined();
      const sourceY = layout.positions[edge.source].y;
      const targetY = layout.positions[edge.target].y;
      if (sourceY <= targetY) {
        expect(handles).toEqual({ sourceHandle: "site-bottom-out", targetHandle: "site-top-in" });
      } else {
        expect(handles).toEqual({ sourceHandle: "site-top-out", targetHandle: "site-bottom-in" });
      }
    }
  });
});
