import { describe, expect, it } from "vite-plus/test";

import { parseFirewalldOutput, parseNftablesOutput, parseUfwOutput } from "./firewall";
import { parseHostnameProbeOutput, validateHostname } from "./hostname";
import { parseHostsFile, serializeHostsEntries } from "./hosts-file";
import {
  detectIfupdownMethod,
  parseHostNetworkSnapshot,
  parseResolvConfNameservers,
} from "./network";
import {
  parseListeningPortsOutput,
  parseProcessesOutput,
  parseTaskManagerOutput,
} from "./processes";
import { parseIpRouteJson, parseIpRouteText } from "./routes";
import { parseAuthorizedKeys, parseSshdEffectiveConfig, validatePublicKeyLine } from "./ssh-config";
import { parseHostTimeOutput } from "./time";

describe("host-config parsers & validators", () => {
  it("validates and parses hostname info", () => {
    expect(validateHostname("debian-nas.local")).toBe("debian-nas.local");
    expect(() => validateHostname("-bad-host")).toThrow();

    const parsed = parseHostnameProbeOutput(
      [
        "HOSTNAME=changxing-gw",
        "KERNEL=Linux 6.12.0",
        "ARCH=x86_64",
        "HAS_HOSTNAMECTL=1",
        "Static hostname=changxing-gw",
        "Operating System=Debian GNU/Linux 13 (trixie)",
      ].join("\n"),
    );
    expect(parsed.hostname).toBe("changxing-gw");
    expect(parsed.operatingSystem).toBe("Debian GNU/Linux 13 (trixie)");
    expect(parsed.hasHostnamectl).toBe(true);
  });

  it("parses and serializes /etc/hosts including disabled entries", () => {
    const raw = [
      "# System hosts",
      "127.0.0.1 localhost",
      "# 192.168.10.20 nas.lan nas # disabled nas",
      "::1 localhost ip6-localhost",
    ].join("\n");

    const entries = parseHostsFile(raw);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ ip: "127.0.0.1", hostnames: ["localhost"], enabled: true });
    expect(entries[1]).toMatchObject({
      ip: "192.168.10.20",
      hostnames: ["nas.lan", "nas"],
      comment: "disabled nas",
      enabled: false,
    });

    const serialized = serializeHostsEntries(entries);
    expect(serialized).toContain("127.0.0.1\tlocalhost");
    expect(serialized).toContain("# 192.168.10.20\tnas.lan nas # disabled nas");
  });

  it("parses sshd effective config and authorized_keys", () => {
    const cfg = parseSshdEffectiveConfig(
      [
        "port 2222",
        "permitrootlogin prohibit-password",
        "pubkeyauthentication yes",
        "passwordauthentication no",
        "maxauthtries 4",
        "allowusers root xiehuijie",
      ].join("\n"),
      ["root", "xiehuijie"],
    );
    expect(cfg.port).toBe(2222);
    expect(cfg.permitRootLogin).toBe("prohibit-password");
    expect(cfg.pubkeyAuthentication).toBe(true);
    expect(cfg.passwordAuthentication).toBe(false);
    expect(cfg.allowUsers).toEqual(["root", "xiehuijie"]);

    const sampleKey =
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl dev@laptop";
    const restrictedKey = `from="192.168.10.0/24",no-port-forwarding ${sampleKey}`;
    expect(validatePublicKeyLine(sampleKey)).toBe(sampleKey);
    const keys = parseAuthorizedKeys("root", `# comment\n${sampleKey}\n${restrictedKey}\n`);
    expect(keys).toHaveLength(2);
    expect(keys[0]?.keyType).toBe("ssh-ed25519");
    expect(keys[0]?.comment).toBe("dev@laptop");
    expect(keys[0]?.fingerprint.startsWith("SHA256:")).toBe(true);
    expect(keys[0]?.options).toBeUndefined();
    expect(keys[1]?.options).toBe('from="192.168.10.0/24",no-port-forwarding');
    expect(cfg.configPath).toBe("/etc/ssh/sshd_config.d/00-hnc.conf");
  });

  it("parses task manager load, processes, and listening ports", () => {
    const ports = parseListeningPortsOutput(
      [
        `tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=512,fd=3))`,
        `tcp LISTEN 0 511 [::]:443 [::]:* users:(("nginx",pid=1024,fd=6))`,
      ].join("\n"),
    );
    expect(ports).toHaveLength(2);
    expect(ports[0]).toMatchObject({ protocol: "tcp", port: 22, pid: 512, processName: "sshd" });
    expect(ports[1]).toMatchObject({ protocol: "tcp", port: 443, pid: 1024, processName: "nginx" });

    const portMap = new Map<number, string[]>([[512, ["tcp/22"]]]);
    const procs = parseProcessesOutput(
      "  512     1 root Ss 0.1 0.5 8192 2-03:10:00 sshd sshd: /usr/sbin/sshd -D",
      portMap,
    );
    expect(procs).toHaveLength(1);
    expect(procs[0]).toMatchObject({
      pid: 512,
      user: "root",
      cpuPercent: 0.1,
      listeningPorts: ["tcp/22"],
    });

    const snap = parseTaskManagerOutput(
      [
        "___LOAD_BEGIN___",
        "0.25 0.18 0.12 1/142 9999",
        "___LOAD_END___",
        "___CORES_BEGIN___",
        "4",
        "___CORES_END___",
        "___UPTIME_BEGIN___",
        "86405.21 300000.00",
        "___UPTIME_END___",
        "___MEM_BEGIN___",
        "MemTotal: 4096000 kB",
        "MemAvailable: 2048000 kB",
        "___MEM_END___",
        "___PORTS_BEGIN___",
        `tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=512,fd=3))`,
        "___PORTS_END___",
        "___PS_BEGIN___",
        "512 1 root Ss 0.1 0.5 8192 01:00 sshd /usr/sbin/sshd -D",
        "___PS_END___",
      ].join("\n"),
    );
    expect(snap.summary.cpuCores).toBe(4);
    expect(snap.summary.memTotalMb).toBe(4000);
    expect(snap.summary.memUsedMb).toBe(2000);
    expect(snap.processes[0]?.listeningPorts).toEqual(["tcp/22"]);
  });

  it("parses network snapshot, resolv.conf, and ifupdown method", () => {
    expect(
      parseResolvConfNameservers("nameserver 223.5.5.5\nnameserver 114.114.114.114\n"),
    ).toEqual(["223.5.5.5", "114.114.114.114"]);
    expect(
      detectIfupdownMethod("auto ens3\niface ens3 inet static\n  address 192.168.10.10/24", "ens3"),
    ).toBe("static");

    const net = parseHostNetworkSnapshot(
      [
        "___BACKEND_BEGIN___",
        "ifupdown|ifupdown (/etc/network/interfaces)",
        "___BACKEND_END___",
        "___IPADDR_BEGIN___",
        JSON.stringify([
          {
            ifname: "ens3",
            operstate: "UP",
            address: "52:54:00:11:22:33",
            mtu: 1500,
            flags: ["BROADCAST", "UP"],
            addr_info: [{ family: "inet", local: "192.168.10.10", prefixlen: 24, scope: "global" }],
          },
        ]),
        "___IPADDR_END___",
        "___DEFROUTE_BEGIN___",
        "default via 192.168.10.1 dev ens3",
        "___DEFROUTE_END___",
        "___RESOLV_BEGIN___",
        "nameserver 223.5.5.5",
        "___RESOLV_END___",
        "___IFUPDOWN_BEGIN___",
        "iface ens3 inet static",
        "___IFUPDOWN_END___",
      ].join("\n"),
    );
    expect(net.backend).toBe("ifupdown");
    expect(net.defaultGateway).toBe("192.168.10.1");
    expect(net.interfaces[0]?.ipv4Method).toBe("static");
  });

  it("parses routes and time info", () => {
    const jsonRoutes = parseIpRouteJson(
      JSON.stringify([{ dst: "default", gateway: "192.168.10.1", dev: "ens3", metric: 100 }]),
      "ipv4",
    );
    expect(jsonRoutes[0]).toMatchObject({
      destination: "default",
      gateway: "192.168.10.1",
      dev: "ens3",
      metric: 100,
      isDefault: true,
    });

    const textRoutes = parseIpRouteText("10.10.0.0/24 via 192.168.10.2 dev ens3 metric 50", "ipv4");
    expect(textRoutes[0]).toMatchObject({
      destination: "10.10.0.0/24",
      gateway: "192.168.10.2",
      dev: "ens3",
      metric: 50,
    });

    const time = parseHostTimeOutput(
      [
        "LOCAL_TIME=2026-12-18 23:20:00 +0800",
        "UTC_TIME=2026-12-18 15:20:00 UTC",
        "HAS_TIMEDATECTL=1",
        "TIMEZONE=Asia/Shanghai",
        "NTP_ENABLED=yes",
        "NTP_SYNC=yes",
        "NTP_SERVICE=systemd-timesyncd",
        "NTP_SERVER=ntp.aliyun.com",
      ].join("\n"),
    );
    expect(time.timezone).toBe("Asia/Shanghai");
    expect(time.ntpSynchronized).toBe(true);
    expect(time.ntpServers).toEqual(["ntp.aliyun.com"]);
  });

  it("parses ufw and firewalld outputs", () => {
    const ufw = parseUfwOutput(
      "Status: active\nDefault: deny (incoming), allow (outgoing), disabled (routed)",
      "[ 1] 22/tcp                     ALLOW IN    Anywhere                   # SSH\n[ 2] 443/tcp                    ALLOW IN    192.168.10.0/24",
    );
    expect(ufw.active).toBe(true);
    expect(ufw.defaultIncoming).toBe("deny");
    expect(ufw.rules).toHaveLength(2);
    expect(ufw.rules[0]).toMatchObject({
      number: 1,
      to: "22/tcp",
      action: "ALLOW",
      comment: "SSH",
    });

    const fwd = parseFirewalldOutput(
      "running",
      "public (active)\n  services: ssh dhcpv6-client\n  ports: 80/tcp 443/tcp\n",
    );
    expect(fwd.active).toBe(true);
    expect(fwd.defaultZone).toBe("public");
    expect(fwd.rules.some((r) => r.to === "443/tcp")).toBe(true);

    const nft = parseNftablesOutput(
      [
        "table inet hnc_firewall {",
        "  chain input {",
        "    type filter hook input priority 0; policy drop;",
        '    tcp dport 22 accept comment "HNC SSH Guard" # handle 5',
        '    ip saddr 192.168.10.0/24 tcp dport 8080 accept comment "LAN Web" # handle 6',
        "  }",
        "}",
      ].join("\n"),
      "table ip filter {}",
    );
    expect(nft.backend).toBe("nftables");
    expect(nft.canManageRules).toBe(true);
    expect(nft.active).toBe(true);
    expect(nft.rules).toHaveLength(2);
    expect(nft.rules[1]).toMatchObject({
      number: 6,
      to: "8080/tcp",
      from: "192.168.10.0/24",
      action: "ALLOW",
      comment: "LAN Web",
    });
  });
});
