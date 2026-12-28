import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  buildClientWireGuardConfig,
  buildHubRoamingWireGuardConfig,
  buildNodeWireGuardConfig,
  buildRouterStaticRouteHints,
} from "./config-builder";
import {
  deriveWireGuardPublicKey,
  generateWireGuardKeyPair,
  generateWireGuardPresharedKey,
} from "./crypto";
import { computeIpv4NetworkCidr, parseWgDump } from "./service";
import {
  readMeshWorkspace,
  saveMeshGlobalAndNodes,
  syncSelectedMeshNodes,
  upsertMeshClient,
} from "./store";

describe("WireGuard mesh module", () => {
  let tempDir: string;
  const origDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hnc-mesh-test-"));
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

  it("generates valid 32-byte X25519 WireGuard keypairs and derives matching public key", () => {
    const pair = generateWireGuardKeyPair();
    expect(Buffer.from(pair.privateKey, "base64")).toHaveLength(32);
    expect(Buffer.from(pair.publicKey, "base64")).toHaveLength(32);
    expect(deriveWireGuardPublicKey(pair.privateKey)).toBe(pair.publicKey);
    expect(Buffer.from(generateWireGuardPresharedKey(), "base64")).toHaveLength(32);
  });

  it("computes IPv4 network CIDRs and builds transparent bridge configs for nodes and roaming clients", async () => {
    expect(computeIpv4NetworkCidr("192.168.10.10/24")).toBe("192.168.10.0/24");
    expect(computeIpv4NetworkCidr("192.168.100.10/24")).toBe("192.168.100.0/24");

    // 同步两个节点并配置杭州（Hub）和长兴
    const synced = await syncSelectedMeshNodes(["host-hz", "host-cx"]);
    expect(synced.nodes).toHaveLength(2);
    expect(synced.nodes[0].isHub).toBe(true);

    const saved = await saveMeshGlobalAndNodes({
      global: {
        interfaceName: "wg0",
        meshCidr: "10.10.0.0/24",
        listenPort: 51820,
        mtu: 1380,
        persistentKeepalive: 25,
        preserveSourceIp: true,
        mssClamping: true,
      },
      nodes: [
        {
          ...synced.nodes[0],
          name: "杭州",
          isHub: true,
          endpoint: "ddns-hz.example.com",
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
          endpoint: "ddns-cx.example.com",
          remoteInterface: "ens3",
          wgAddress: "10.10.0.2",
          lanCidr: "192.168.100.0/24",
          routerGateway: "192.168.100.1",
          staticAddress: "192.168.100.10/24",
        },
      ],
    });

    const { state, client } = await upsertMeshClient({
      name: "iPhone",
      routeMode: "lan",
      usePresharedKey: true,
    });
    // 默认独立漫游接口 wg-roam (10.20.0.0/24)，Hub 占 .1，客户端自动从 .2 起分配
    expect(client.wgAddress).toBe("10.20.0.2");
    expect(readMeshWorkspace().clients).toHaveLength(1);

    const hzNode = state.nodes[0];
    const cxNode = state.nodes[1];

    // 杭州（Hub）Mesh 配置应不含 MASQUERADE（保留真实源 IP），且包含长兴节点
    const hzConf = buildNodeWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
      hzNode,
    );
    expect(hzConf).not.toContain("MASQUERADE");
    expect(hzConf).toContain("iptables -I FORWARD -i wg0 -j ACCEPT");
    expect(hzConf).toContain("192.168.100.0/24");

    // 杭州独立漫游接口 wg-roam.conf 包含 Hub 漫游地址与 iPhone Peer
    const hubRoam = buildHubRoamingWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
    );
    expect(hubRoam).not.toBeNull();
    expect(hubRoam?.interfaceName).toBe("wg-roam");
    expect(hubRoam?.config).toContain("Address = 10.20.0.1/24");
    expect(hubRoam?.config).toContain("ListenPort = 51821");
    expect(hubRoam?.config).toContain("10.20.0.2/32");

    // 长兴（非 Hub）指向杭州的 AllowedIPs 应同时包含杭州 LAN 与漫游网段 10.20.0.0/24
    const cxConf = buildNodeWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
      cxNode,
    );
    expect(cxConf).toContain("192.168.10.0/24");
    expect(cxConf).toContain("10.20.0.0/24");
    expect(cxConf).toContain("Endpoint = ddns-hz.example.com:51820");

    // 漫游客户端配置指向 Hub 漫游端口 51821 且 AllowedIPs 包含漫游网段、Mesh 与两个站点 LAN
    const { config: clientConf } = buildClientWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      client,
    );
    expect(clientConf).toContain("Endpoint = ddns-hz.example.com:51821");
    expect(clientConf).toContain("10.20.0.0/24");
    expect(clientConf).toContain("10.10.0.0/24");
    expect(clientConf).toContain("192.168.10.0/24");
    expect(clientConf).toContain("192.168.100.0/24");
    expect(clientConf).toContain("PresharedKey =");

    // 主路由静态路由指引包含 Mesh 网段、漫游网段与对端站点 LAN
    const hints = buildRouterStaticRouteHints(state.global, state.roaming, state.nodes);
    expect(hints).toHaveLength(2);
    expect(hints[0].nextHopIp).toBe("192.168.10.10");
    expect(hints[0].destinationCidrs).toEqual(["10.10.0.0/24", "10.20.0.0/24", "192.168.100.0/24"]);
    expect(saved.version).toBeGreaterThan(synced.version);
  });

  it("parses wg show dump output with peer labels and transfer counters", () => {
    const raw = [
      "privkey\tpubkey-local\t51820\toff",
      "pubkey-peer\t(none)\t203.0.113.10:51820\t10.10.0.2/32,192.168.100.0/24\t1700000000\t1048576\t2097152\t25",
    ].join("\n");
    const parsed = parseWgDump(raw, new Map([["pubkey-peer", "节点 · 长兴"]]));
    expect(parsed.listenPort).toBe(51820);
    expect(parsed.peers).toHaveLength(1);
    expect(parsed.peers[0].label).toBe("节点 · 长兴");
    expect(parsed.peers[0].rxBytes).toBe(1048576);
    expect(parsed.peers[0].txBytes).toBe(2097152);
  });
});
