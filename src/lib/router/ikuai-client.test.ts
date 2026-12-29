import { describe, expect, it } from "vite-plus/test";

import {
  dhcpStaticBody,
  IkuaiApiError,
  sanitizeNil,
  staticRouteBody,
  staticRouteDeletePath,
  unwrapEnvelope,
} from "./ikuai-client";

describe("sanitizeNil", () => {
  it("rewrites bare nil value tokens to null but keeps nil inside strings", () => {
    expect(sanitizeNil('{"a":nil}')).toBe('{"a":null}');
    expect(sanitizeNil('{"a":[nil,"nil word"]}')).toBe('{"a":[null,"nil word"]}');
    expect(JSON.parse(sanitizeNil('{"x":nil,"y":null}'))).toEqual({ x: null, y: null });
  });
});

describe("unwrapEnvelope", () => {
  it("returns data on success and prefers data over results", () => {
    expect(unwrapEnvelope(200, { code: 0, data: { items: [] } })).toEqual({ items: [] });
    expect(unwrapEnvelope(200, { code: 20000, results: { items: [1] } })).toEqual({ items: [1] });
  });

  it("synthesizes rowid when both data and results are null", () => {
    const out = unwrapEnvelope<{ message: string; rowid: unknown }>(200, {
      code: 0,
      message: "ok",
      data: null,
      results: null,
      rowid: 42,
    });
    expect(out.rowid).toBe(42);
  });

  it("throws IkuaiApiError with a Chinese hint for token error 3007", () => {
    let err: unknown;
    try {
      unwrapEnvelope(200, { code: 3007, message: "invalid token" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(IkuaiApiError);
    expect((err as IkuaiApiError).code).toBe(3007);
    expect((err as IkuaiApiError).hint).toContain("Token");
  });

  it("throws for HTTP status >= 400 even when code is absent", () => {
    expect(() => unwrapEnvelope(500, {})).toThrow();
  });
});

describe("ikuai request body mapping", () => {
  it("maps static route body: integers stay numbers, enabled becomes yes/no, ip_type defaults", () => {
    const body = staticRouteBody({
      name: "to-lab",
      dstAddr: "10.0.0.0/24",
      gateway: "192.168.9.254",
      interface: "wan1",
      priority: 5,
      enabled: true,
    });
    expect(body.tagname).toBe("to-lab");
    expect(body.dst_addr).toBe("10.0.0.0/24");
    expect(body.gateway).toBe("192.168.9.254");
    expect(body.prio).toBe(5);
    expect(body.enabled).toBe("yes");
    expect(body.ip_type).toBe("4");
    expect(body.netmask).toBeUndefined();
  });

  it("maps dhcp static body using mac (not mac_addr) and omits blank optional fields", () => {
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

  it("static route delete uses the static-rules path quirk", () => {
    expect(staticRouteDeletePath("7")).toBe("/routing/static-rules/7");
    expect(staticRouteDeletePath(8)).toBe("/routing/static-rules/8");
  });
});
