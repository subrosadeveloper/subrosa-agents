// DstackSealer against a local mock of the dstack guest agent on a unix socket (wire format of @phala/dstack-sdk
// 0.5.8: POST /GetKey, /Info). Keys are deterministic per path, sealed blobs round-trip and fail on tampering.
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DstackClient, DstackSealer, MemorySealer } from "../../src/enclave/sealer";
import { testDir } from "./helpers";

function mockAgent(dir: string, appSecret: string) {
  const sock = join(dir, "dstack.sock");
  const calls: string[] = [];
  const server = Bun.serve({
    unix: sock,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      calls.push(path);
      const body = await req.json().catch(() => ({}));
      if (path === "/GetKey") return Response.json({ key: createHmac("sha256", appSecret).update(body.path).digest("hex"), signature_chain: [] });
      if (path === "/Info") return Response.json({ app_id: "app1", compose_hash: "ab".repeat(32), tcb_info: "{}" });
      return new Response("no", { status: 404 });
    },
  });
  return { sock, calls, stop: () => server.stop(true) };
}

describe("DstackSealer over the guest socket", () => {
  test("GetKey per path, Info compose hash, seal/unseal round trip", async () => {
    const dir = testDir("dstack");
    const a = mockAgent(dir, "measurement-A");
    try {
      const c = new DstackClient(a.sock);
      expect((await c.info()).composeHash).toBe("ab".repeat(32));
      const s = new DstackSealer(join(dir, "data"), c);
      const k1 = await s.deriveKey("reporter/v1"), k2 = await s.deriveKey("reporter/v1"), k3 = await s.deriveKey("seal/v1");
      expect(Buffer.from(k1).equals(Buffer.from(k2))).toBe(true);
      expect(Buffer.from(k1).equals(Buffer.from(k3))).toBe(false);
      await s.seal("vault/index", new TextEncoder().encode("hello"));
      expect(new TextDecoder().decode(await s.unseal("vault/index"))).toBe("hello");
      expect(a.calls).toContain("/GetKey");
      // a different app measurement cannot open the blob
      const f = readdirSync(join(dir, "data", "sealed"))[0];
      const b = mockAgent(testDir("dstack"), "measurement-B");
      try {
        const other = new DstackSealer(join(dir, "data"), new DstackClient(b.sock));
        await expect(other.unseal("vault/index")).rejects.toThrow(/authentication/);
      } finally { b.stop(); }
      // a flipped byte fails authentication
      const p = join(dir, "data", "sealed", f);
      const raw = readFileSync(p); raw[20] ^= 1; writeFileSync(p, raw);
      await expect(s.unseal("vault/index")).rejects.toThrow(/authentication/);
    } finally { a.stop(); }
  });

  test("bad names are refused; an unreachable agent is an error, not a fallback", async () => {
    const m = new MemorySealer();
    await expect(m.seal("../x", new Uint8Array(1))).rejects.toThrow(/bad sealed name/);
    const s = new DstackSealer(testDir("dstack"), new DstackClient(join(testDir("dstack"), "none.sock")));
    await expect(s.deriveKey("seal/v1")).rejects.toThrow();
  });
});
