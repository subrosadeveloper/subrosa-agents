// R3: a fresh Ed25519 key per (master, sub-account); the seed is only handed to the sealer, never returned, logged or
// serialised. The adapter holds only a sign function.
import { describe, expect, test } from "bun:test";
import { inspect } from "node:util";
import { createPublicKey, verify } from "node:crypto";
import { ArcusAdapter, newArcusKey, arcusKeyFromSeed } from "../../../src/venues/arcus";
import { OWNER, mockFetch } from "./helpers";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

describe("R3 key never exported", () => {
  test("seed reaches only the sealer; adapter, config and signer serialise without it", async () => {
    let sealed: Uint8Array | null = null;
    const logs: string[] = [];
    const orig = console.log; console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
    try {
      const key = newArcusKey((s) => { sealed = s; });
      expect(sealed).not.toBeNull(); expect(sealed!.length).toBe(32);
      const { f } = mockFetch();
      const a = new ArcusAdapter({ net: "testnet", owner: OWNER, accountIndex: 3, key, fetch: f, now: () => 1_794_000_000_000 });
      await a.place({ market: "SPX", side: "buy", usd: 50, leverage: 1, reduceOnly: false, tif: "Gtc", clientId: "0x000000000000000000000000000000bb", limitPx: 700 });
      const dumps = [JSON.stringify(a), JSON.stringify(key), JSON.stringify({ a, key }), inspect(a, { depth: 9, showHidden: true }),
        inspect(key, { depth: 9, showHidden: true }), JSON.stringify(a.posted), logs.join("\n"), Object.keys(key).join(",")];
      for (const d of dumps) for (const needle of [hex(sealed!), b64(sealed!)]) expect(d.includes(needle)).toBe(false);
      // The sealed seed rebuilds the same key (09 unseals it inside the enclave).
      const again = arcusKeyFromSeed(sealed!);
      expect(again.publicKeyHex).toBe(key.publicKeyHex);
      const msg = new TextEncoder().encode("x");
      const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(key.publicKeyHex, "hex")]);
      expect(verify(null, msg, createPublicKey({ key: spki, format: "der", type: "spki" }), again.sign(msg))).toBe(true);
    } finally { console.log = orig; }
  });
  test("two calls give two different keys (fresh per master and sub-account)", () => {
    const a = newArcusKey(() => {}); const b = newArcusKey(() => {});
    expect(a.publicKeyHex).not.toBe(b.publicKeyHex);
    expect(a.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);
  });
  test("the signer object exposes only publicKeyHex and sign", () => {
    const k = newArcusKey(() => {});
    expect(Object.keys(k).sort()).toEqual(["publicKeyHex", "sign", "toJSON"]);
    expect(JSON.parse(JSON.stringify(k))).toEqual({ publicKeyHex: k.publicKeyHex });
  });
});
