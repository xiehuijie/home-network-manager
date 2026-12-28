import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { parseJsonBody } from "../api/handler";
import { isHostDeployLocked, withHostDeployLock } from "./host-lock";

describe("withHostDeployLock", () => {
  it("serializes concurrent tasks on the same hostId while allowing different hosts in parallel", async () => {
    const order: string[] = [];

    const t1 = withHostDeployLock("host-a", async () => {
      expect(isHostDeployLocked("host-a")).toBe(true);
      order.push("a1-start");
      await new Promise((r) => setTimeout(r, 25));
      order.push("a1-end");
      return 1;
    });

    const t2 = withHostDeployLock("host-a", async () => {
      order.push("a2-start");
      await new Promise((r) => setTimeout(r, 5));
      order.push("a2-end");
      return 2;
    });

    const t3 = withHostDeployLock("host-b", async () => {
      order.push("b1-start");
      await new Promise((r) => setTimeout(r, 5));
      order.push("b1-end");
      return 3;
    });

    const results = await Promise.all([t1, t2, t3]);
    expect(results).toEqual([1, 2, 3]);
    expect(order.indexOf("a1-end")).toBeLessThan(order.indexOf("a2-start"));
    expect(order.indexOf("b1-end")).toBeLessThan(order.indexOf("a1-end"));
    expect(isHostDeployLocked("host-a")).toBe(false);
  });
});

describe("parseJsonBody (zod)", () => {
  const schema = z.object({
    name: z.string().min(1, "名称不能为空"),
    port: z.number().int().min(1).max(65535),
  });

  it("parses valid JSON matching schema", async () => {
    const req = new Request("http://localhost/test", {
      method: "POST",
      body: JSON.stringify({ name: "demo", port: 8080 }),
    });
    const res = await parseJsonBody(req, schema);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual({ name: "demo", port: 8080 });
    }
  });

  it("returns 400 response for invalid JSON or schema violation", async () => {
    const badJsonReq = new Request("http://localhost/test", { method: "POST", body: "{bad" });
    const badJsonRes = await parseJsonBody(badJsonReq, schema);
    expect(badJsonRes.ok).toBe(false);
    if (!badJsonRes.ok) {
      expect(badJsonRes.response.status).toBe(400);
    }

    const badSchemaReq = new Request("http://localhost/test", {
      method: "POST",
      body: JSON.stringify({ name: "", port: 99999 }),
    });
    const badSchemaRes = await parseJsonBody(badSchemaReq, schema);
    expect(badSchemaRes.ok).toBe(false);
    if (!badSchemaRes.ok) {
      const payload = (await badSchemaRes.response.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toContain("名称不能为空");
    }
  });
});
