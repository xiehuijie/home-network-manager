import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  buildClientWireGuardConfig,
  buildHubRoamingWireGuardConfig,
  buildNodeWireGuardConfig,
} from "./config-builder";
import {
  readMeshWorkspace,
  saveMeshGlobalAndNodes,
  syncSelectedMeshNodes,
  upsertMeshClient,
} from "./store";

function setupTwoNodes(opts?: {
  hubEndpoint?: string;
  cxEndpoint?: string;
  roamingInterfaceName?: string;
  roamingEndpoint?: string;
}) {
  const synced = syncSelectedMeshNodes(["host-hz", "host-cx"]);
  return saveMeshGlobalAndNodes({
    global: {
      interfaceName: "wg0",
      meshCidr: "10.10.0.0/24",
      listenPort: 51820,
      mtu: 1380,
      persistentKeepalive: 25,
      preserveSourceIp: true,
      mssClamping: true,
    },
    roaming: {
      interfaceName: opts?.roamingInterfaceName ?? "wg-roam",
      roamingCidr: "10.20.0.0/24",
      hubAddress: "10.20.0.1",
      listenPort: 51821,
      endpoint: opts?.roamingEndpoint ?? "",
      mtu: 1380,
      persistentKeepalive: 25,
      defaultDns: "223.5.5.5",
    },
    nodes: [
      {
        ...synced.nodes[0],
        name: "杭州",
        isHub: true,
        endpoint: opts?.hubEndpoint ?? "ddns-hz.example.com",
        remoteInterface: "ens3",
        wgAddress: "10.10.0.1",
        lanCidr: "192.168.10.0/24",
        routerGateway: "192.168.10.1",
        staticAddress: "192.168.10.10/24",
      },
      {
        ...synced.nodes[1],
        name: "长兴",
        isHub: false,
        endpoint: opts?.cxEndpoint ?? "ddns-cx.example.com",
        remoteInterface: "ens3",
        wgAddress: "10.10.0.2",
        lanCidr: "192.168.100.0/24",
        routerGateway: "192.168.100.1",
        staticAddress: "192.168.100.10/24",
      },
    ],
  });
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("WireGuard client link mode (relay / direct)", () => {
  let tempDir: string;
  const origDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-mesh-link-test-"));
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

  it("defaults to relay, preserves customAllowedIps on update, and switches to direct", () => {
    setupTwoNodes();
    const created = upsertMeshClient({
      name: "iPhone",
      routeMode: "lan",
      customAllowedIps: "10.30.0.0/16",
      usePresharedKey: true,
    });
    expect(created.client.linkMode).toBe("relay");

    const switched = upsertMeshClient({
      id: created.client.id,
      name: created.client.name,
      linkMode: "direct",
    });
    expect(switched.client.linkMode).toBe("direct");
    expect(switched.client.customAllowedIps).toBe("10.30.0.0/16");
    expect(switched.client.routeMode).toBe("lan");
    expect(switched.client.presharedKey).toBe(created.client.presharedKey);
    expect(switched.client.wgAddress).toBe(created.client.wgAddress);

    const back = upsertMeshClient({
      id: created.client.id,
      name: created.client.name,
      linkMode: "relay",
    });
    expect(back.client.linkMode).toBe("relay");
    expect(back.client.customAllowedIps).toBe("10.30.0.0/16");
  });

  it("rejects direct mode when any node has no usable endpoint", () => {
    setupTwoNodes({ cxEndpoint: "" });
    expect(() => upsertMeshClient({ name: "iPhone", linkMode: "direct" })).toThrow(
      /长兴.*缺少 Endpoint|缺少 Endpoint.*长兴/,
    );
    // relay 模式不要求节点 Endpoint
    const relay = upsertMeshClient({ name: "iPhone", linkMode: "relay" });
    expect(relay.client.linkMode).toBe("relay");
  });

  it("falls back to the roaming endpoint host but keeps the hub wg0 listen port", () => {
    setupTwoNodes({ hubEndpoint: "", roamingEndpoint: "roam.example.com" });
    const { state, client } = upsertMeshClient({ name: "iPhone", linkMode: "direct" });
    const { config, peerNodes } = buildClientWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      client,
      state.clients,
    );
    expect(peerNodes.map((n) => n.name)).toEqual(["杭州", "长兴"]);
    expect(config).toContain("Endpoint = roam.example.com:51820");
    expect(config).not.toContain("roam.example.com:51821");
    expect(config).toContain("Endpoint = ddns-cx.example.com:51820");
  });

  it("builds direct configs: client multi-peer, per-node direct peer, wg-roam excludes direct clients", () => {
    setupTwoNodes();
    const relay = upsertMeshClient({ name: "iPad", routeMode: "lan" }).client;
    const direct = upsertMeshClient({
      name: "iPhone",
      routeMode: "lan",
      linkMode: "direct",
      usePresharedKey: true,
    }).client;
    const state = readMeshWorkspace();
    const hz = state.nodes[0];
    const cx = state.nodes[1];

    const hzConf = buildNodeWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
      hz,
    );
    const cxConf = buildNodeWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
      cx,
    );
    expect(hzConf).toContain(`PublicKey = ${direct.publicKey}`);
    expect(cxConf).toContain(`PublicKey = ${direct.publicKey}`);
    expect(countOccurrences(hzConf, `PublicKey = ${direct.publicKey}`)).toBe(1);
    expect(countOccurrences(cxConf, `PublicKey = ${direct.publicKey}`)).toBe(1);
    // 直连客户端在节点上作为 Peer，无 Endpoint
    const directBlock = cxConf.split(`PublicKey = ${direct.publicKey}`)[1]?.split("\n\n")[0] ?? "";
    expect(directBlock).not.toContain("Endpoint =");
    expect(directBlock).toContain(`AllowedIPs = ${direct.wgAddress}/32`);

    // 存在直连客户端时，非 Hub 的 Hub peer 不再放行整段 roamingCidr，改为逐个放行中继客户端
    const cxHubPeerLines = cxConf
      .split("[Peer]")
      .find((block) => block.includes(`PublicKey = ${hz.publicKey}`));
    expect(cxHubPeerLines).toBeDefined();
    expect(cxHubPeerLines).toContain(`${relay.wgAddress}/32`);
    expect(cxHubPeerLines).not.toContain("10.20.0.0/24");

    // Hub 独立漫游接口只包含中继客户端
    const hubRoam = buildHubRoamingWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
    );
    expect(hubRoam).not.toBeNull();
    expect(hubRoam?.config).toContain(`PublicKey = ${relay.publicKey}`);
    expect(hubRoam?.config).not.toContain(`PublicKey = ${direct.publicKey}`);

    // 直连客户端配置：两个 Peer、各自 Endpoint、PSK、keepalive、AllowedIPs
    const { config, linkMode, peerNodes } = buildClientWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      direct,
      state.clients,
    );
    expect(linkMode).toBe("direct");
    expect(peerNodes).toHaveLength(2);
    expect(config).toContain("Endpoint = ddns-hz.example.com:51820");
    expect(config).toContain("Endpoint = ddns-cx.example.com:51820");
    expect(config).toContain(`PresharedKey = ${direct.presharedKey}`);
    expect(config).toContain("PersistentKeepalive = 25");
    expect(config).toContain("Address = 10.20.0.3/32");
    // Hub peer 保留漫游网段以支持客户端互访；长兴 peer 只放行自身网段
    const peerBlocks = config.split("[Peer]").slice(1);
    expect(peerBlocks).toHaveLength(2);
    expect(peerBlocks[0]).toContain("10.20.0.0/24");
    expect(peerBlocks[0]).toContain("192.168.10.0/24");
    expect(peerBlocks[1]).toContain("192.168.100.0/24");
    expect(peerBlocks[1]).not.toContain("10.20.0.0/24");

    // relay 客户端配置不受影响
    const relayConf = buildClientWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      relay,
      state.clients,
    );
    expect(relayConf.linkMode).toBe("relay");
    expect(relayConf.config).toContain("Endpoint = ddns-hz.example.com:51821");
    expect(relayConf.peerNodes).toHaveLength(1);
  });

  it("keeps global-proxy route mode on direct clients: hub peer gets the default route", () => {
    setupTwoNodes();
    const { state, client } = upsertMeshClient({
      name: "iPhone",
      routeMode: "all",
      linkMode: "direct",
    });
    const { config } = buildClientWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      client,
      state.clients,
    );
    const peerBlocks = config.split("[Peer]").slice(1);
    expect(peerBlocks).toHaveLength(2);
    expect(peerBlocks[0]).toContain("AllowedIPs = 0.0.0.0/0, ::/0");
    expect(peerBlocks[1]).toContain("10.10.0.2/32");
    expect(peerBlocks[1]).toContain("192.168.100.0/24");
  });

  it("blocks saving global/nodes config that clears a node endpoint while direct clients exist", () => {
    setupTwoNodes();
    upsertMeshClient({ name: "iPhone", linkMode: "direct" });
    const state = readMeshWorkspace();
    const clearedNodes = state.nodes.map((n) => (n.name === "长兴" ? { ...n, endpoint: "" } : n));

    expect(() => saveMeshGlobalAndNodes({ nodes: clearedNodes })).toThrow(
      /长兴.*缺少 Endpoint|缺少 Endpoint.*长兴/,
    );

    // 仅存在中继客户端时允许清空节点 Endpoint
    const relayState = (() => {
      const current = readMeshWorkspace();
      const directClient = current.clients.find((c) => c.linkMode === "direct");
      if (!directClient) throw new Error("expected direct client");
      upsertMeshClient({ id: directClient.id, name: directClient.name, linkMode: "relay" });
      return readMeshWorkspace();
    })();
    const saved = saveMeshGlobalAndNodes({
      nodes: relayState.nodes.map((n) => (n.name === "长兴" ? { ...n, endpoint: "" } : n)),
    });
    expect(saved.nodes.find((n) => n.name === "长兴")?.endpoint).toBe("");
  });

  it("dedicated roaming interface config is still generated when no relay clients remain", () => {
    setupTwoNodes();
    upsertMeshClient({ name: "iPhone", linkMode: "direct" });
    const state = readMeshWorkspace();
    const hubRoam = buildHubRoamingWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
    );
    expect(hubRoam).not.toBeNull();
    expect(hubRoam?.config).not.toContain("PublicKey =");
  });

  it("reuse-interface mode: hub wg0 has a single direct peer and non-hub hub peer excludes it", () => {
    setupTwoNodes({ roamingInterfaceName: "wg0" });
    const relay = upsertMeshClient({ name: "iPad", routeMode: "lan" }).client;
    const direct = upsertMeshClient({
      name: "iPhone",
      routeMode: "lan",
      linkMode: "direct",
    }).client;
    const state = readMeshWorkspace();
    const hz = state.nodes[0];
    const cx = state.nodes[1];

    expect(
      buildHubRoamingWireGuardConfig(state.global, state.roaming, state.nodes, state.clients),
    ).toBeNull();

    const hzConf = buildNodeWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
      hz,
    );
    expect(countOccurrences(hzConf, `PublicKey = ${direct.publicKey}`)).toBe(1);
    expect(countOccurrences(hzConf, `PublicKey = ${relay.publicKey}`)).toBe(1);

    const cxConf = buildNodeWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
      cx,
    );
    const cxHubPeer = cxConf
      .split("[Peer]")
      .find((block) => block.includes(`PublicKey = ${hz.publicKey}`));
    expect(cxHubPeer).toContain(`${relay.wgAddress}/32`);
    expect(cxHubPeer).not.toContain(`${direct.wgAddress}/32`);

    // 复用接口下直连客户端 Hub peer 放行其他启用客户端 /32 以保留客户端互访
    const { config } = buildClientWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      direct,
      state.clients,
    );
    const hubPeer = config.split("[Peer]")[1] ?? "";
    expect(hubPeer).toContain(`${relay.wgAddress}/32`);
    expect(hubPeer).not.toContain("0.0.0.0/0");
  });
});
