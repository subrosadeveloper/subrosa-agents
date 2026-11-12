import { readFileSync } from "node:fs";
import { ArcusAdapter, arcusKeyFromSeed, type ArcusKeySigner } from "../../../src/venues/arcus";

export const FIX = new URL("../../fixtures/arcus/", import.meta.url).pathname;
export const MARKETS = JSON.parse(readFileSync(`${FIX}markets.json`, "utf8")).markets;
export const OWNER = "0x1111111111111111111111111111111111111111" as const;
// RFC 8032 section 7.1 TEST 1 secret key: a public test vector that holds nothing.
export const RFC_SEED = Buffer.from("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "hex");
export const testKey = (): ArcusKeySigner => arcusKeyFromSeed(new Uint8Array(RFC_SEED));

export interface Call { url: string; method: string; headers: Record<string, string>; body?: string }

/** Mock Arcus: markets from the fixture; `route` answers everything else. Records every call. */
export function mockFetch(route: (c: Call) => { status: number; body: unknown } | undefined = () => undefined, markets = MARKETS) {
  const calls: Call[] = [];
  const f = (async (url: string, init: any) => {
    const c: Call = { url: String(url), method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body };
    calls.push(c);
    if (c.url.includes("/v1/markets")) return new Response(JSON.stringify({ markets }), { status: 200 });
    const r = route(c) ?? (c.method === "GET" ? { status: 200, body: { positions: {}, fills: [], equity: "0" } } : { status: 202, body: { orderId: "00aa", status: "PENDING" } });
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

export function adapter(f: typeof fetch, accountIndex = 1, extra: Partial<ConstructorParameters<typeof ArcusAdapter>[0]> = {}) {
  return new ArcusAdapter({ net: "testnet", owner: OWNER, accountIndex, key: testKey(), fetch: f, now: () => 1_794_000_000_000, sleep: async () => {}, ...extra });
}

export const order = (o: Partial<import("../../../src/venues/types").VenueOrder> = {}) => ({
  market: "SPX", side: "buy" as const, usd: 100, leverage: 1, reduceOnly: false, tif: "Gtc" as const,
  clientId: "0x000000000000000000000000000000aa" as `0x${string}`, limitPx: 700, ...o,
});
