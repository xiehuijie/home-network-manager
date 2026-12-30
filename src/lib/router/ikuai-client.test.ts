import { describe, expect, it } from "vite-plus/test";

import { dhcpStaticBody, loginBody, md5Hex, sanitizeNil, staticRouteBody } from "./ikuai-client";

describe("sanitizeNil", () => {
  it("rewrites bare nil value tokens to null but keeps nil inside strings", () => {
    expect(sanitizeNil('{"a":nil}')).toBe('{"a":null}');
    expect(sanitizeNil('{"a":[nil,"nil word"]}')).toBe('{"a":[null,"nil word"]}');
    expect(JSON.parse(sanitizeNil('{"x":nil,"y":null}'))).toEqual({ x: null, y: null });
  });
});

describe("md5Hex / loginBody (iKuai classic login)", () => {
  it("md5 123 equals the canonical lowercase 32-char digest", () => {
    expect(md5Hex("123")).toBe("202cb962ac59075b964b07152d234b70");
  });

  it("builds passwd as single md5 and pass as base64 of salt_11+md5", () => {
    const body = loginBody("admin", "123");
    expect(body.username).toBe("admin");
    expect(body.passwd).toBe("202cb962ac59075b964b07152d234b70");
    const expectedPass = Buffer.from(`salt_11${String(body.passwd)}`, "utf8").toString("base64");
    expect(body.pass).toBe(expectedPass);
    expect(body.remember_password).toBe("");
  });
});

describe("ikuai request body mapping", () => {
  it("maps static route body to iKuai static_rt add fields (dst_addr/dst_mask/metric)", () => {
    const body = staticRouteBody({
      name: "to-lab",
      dstAddr: "10.0.0.0",
      gateway: "192.168.9.254",
      netmask: "255.255.255.0",
      interface: "wan1",
      priority: 5,
      enabled: true,
    });
    expect(body.dst_addr).toBe("10.0.0.0");
    expect(body.dst_mask).toBe("255.255.255.0");
    expect(body.gateway).toBe("192.168.9.254");
    expect(body.interface).toBe("wan1");
    expect(body.metric).toBe(5);
    expect(body.tagname).toBe("to-lab");
  });

  it("omits netmask when absent and defaults metric to 1", () => {
    const body = staticRouteBody({
      name: "",
      dstAddr: "10.0.0.0",
      gateway: "192.168.9.254",
      interface: "wan1",
      enabled: true,
    });
    expect(body.dst_mask).toBeUndefined();
    expect(body.metric).toBe(1);
    expect(body.tagname).toBeUndefined();
  });

  it("maps dhcp static body using ip_addr + mac and yes/no enabled", () => {
    const body = dhcpStaticBody({
      name: "printer",
      ipAddr: "192.168.9.50",
      mac: "AA:BB:CC:DD:EE:FF",
      interface: "lan1",
      enabled: false,
    });
    expect(body.ip_addr).toBe("192.168.9.50");
    expect(body.mac).toBe("AA:BB:CC:DD:EE:FF");
    expect(body.mac_addr).toBeUndefined();
    expect(body.enabled).toBe("no");
    expect(body.gateway).toBeUndefined();
  });
});
