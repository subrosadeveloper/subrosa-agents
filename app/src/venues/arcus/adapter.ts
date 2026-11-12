// Arcus adapter. Trades with an Ed25519 key scoped to ONE sub-account (0-9). Holds only the key's `sign` function.
// Every signed request carries the scoped accountIndex (R5); a 403 is reported as scope_mismatch and never retried.
// No withdraw, transfer or key method exists here, and signRequest refuses those paths (R6).
// Reduce-only orders are never blocked here (R7): the open gate and OFFLINE status apply only to opening orders.
import type { PlaceResult, VenueAdapter, VenueFill, VenueOrder, VenuePosition } from "../types";
import { ARCUS_API, GOOD_TIL_US, assertAccountIndex, marketSymbol, type ArcusNet } from "./config";
import { arcusFetch, mapArcusError, type ArcusResponse } from "./http";
import { canonicalJson, cancelPayload, placePayload, signRequest, type ArcusKeySigner } from "./signing";
import { formatUnits, parseDec, priceToTicks, usdToQuantums, type ArcusMarket } from "./sizing";

export const MARKET_SLIPPAGE = 0.05; // IOC orders without limitPx cross the mark by 5% (Arcus allows 10%)
/** A reduce-only order within this fraction of the held size closes the whole position (exactly the held size). */
export const FULL_CLOSE_TOLERANCE = 0.02;
/** RC12: an order refreshes the market snapshot once it is this old, and never executes on one older than the max. */
export const MARKETS_TTL_MS = 5_000;
export const MARKETS_MAX_AGE_MS = 30_000;
const TIF = { Gtc: ["GTT", 0], Ioc: ["IOC", 2], Alo: ["ALO", 3] } as const;

export interface ArcusAdapterOpts {
  net: ArcusNet; owner: `0x${string}`; accountIndex: number; key: ArcusKeySigner;
  fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>;
  /** Opening-order gate (calendar, kill switch). Never consulted for reduce-only orders. */
  gate?: () => boolean | Promise<boolean>;
}

export class ArcusAdapter implements VenueAdapter {
  readonly id = "arcus" as const;
  readonly net: ArcusNet;
  readonly owner: `0x${string}`;
  readonly accountIndex: number;
  private api: string;
  private markets: Map<string, ArcusMarket> | null = null;
  private marketsAt = -Infinity;
  private lastNs = 0n;
  private orderIds = new Map<string, string>();
  /** Every signed request (path + body) this adapter sent, for the scope and path scans. */
  readonly posted: Array<{ path: string; body: string }> = [];

  constructor(private opts: ArcusAdapterOpts) {
    assertAccountIndex(opts.accountIndex); // R1: before any signing or request
    if (!/^0x[0-9a-fA-F]{40}$/.test(opts.owner)) throw new Error("owner must be an address");
    if (!opts.key || typeof opts.key.sign !== "function" || !/^[0-9a-f]{64}$/.test(opts.key.publicKeyHex)) throw new Error("key must be an ed25519 signer");
    this.net = opts.net; this.owner = opts.owner; this.accountIndex = opts.accountIndex; this.api = ARCUS_API[opts.net];
  }

  toJSON() { return { id: this.id, net: this.net, owner: this.owner, accountIndex: this.accountIndex, publicKeyHex: this.opts.key.publicKeyHex }; }

  private nowNs(): bigint {
    const ns = BigInt(Math.floor((this.opts.now ?? Date.now)())) * 1_000_000n;
    this.lastNs = ns > this.lastNs ? ns : this.lastNs + 1n;
    return this.lastNs;
  }

  private get(path: string, q: Record<string, string | number> = {}): Promise<ArcusResponse> {
    const qs = new URLSearchParams({ address: this.owner, accountIndex: String(this.accountIndex), ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])) });
    return arcusFetch(`${this.api}${path}?${qs}`, { method: "GET", headers: { "X-API-Key": this.opts.key.publicKeyHex } }, { fetch: this.opts.fetch, sleep: this.opts.sleep });
  }

  private post(path: string, body: Record<string, unknown>, ct: bigint, typed?: string): Promise<ArcusResponse> {
    const bodyStr = canonicalJson(body);
    const headers = signRequest(this.opts.key, "POST", path, bodyStr, ct, typed);
    this.posted.push({ path, body: bodyStr });
    return arcusFetch(`${this.api}${path}?address=${this.owner}`, { method: "POST", headers, body: bodyStr }, { fetch: this.opts.fetch, sleep: this.opts.sleep });
  }

  async loadMarkets(force = false): Promise<Map<string, ArcusMarket>> {
    if (this.markets && !force) return this.markets;
    const r = await arcusFetch(`${this.api}/v1/markets`, { method: "GET" }, { fetch: this.opts.fetch, sleep: this.opts.sleep });
    if (r.status !== 200 || !Array.isArray(r.json?.markets)) throw new Error(`arcus markets ${r.status}`);
    this.markets = new Map((r.json.markets as ArcusMarket[]).map((m) => [m.marketDisplayName.toUpperCase(), m]));
    this.marketsAt = this.nowMs();
    return this.markets;
  }

  private nowMs(): number { return (this.opts.now ?? Date.now)(); }

  /** Listing for ids only (cancel): any cached snapshot will do, so a cancel never waits on a refresh. */
  async market(sym: string): Promise<ArcusMarket> {
    const m = (await this.loadMarkets()).get(marketSymbol(sym));
    if (!m) throw new Error(`arcus market ${sym} not listed`);
    return m;
  }

  /** Snapshot for pricing and status: refreshed past MARKETS_TTL_MS; `stale` when only an older one is left. */
  private async freshMarket(sym: string): Promise<{ m: ArcusMarket; stale: boolean }> {
    if (this.nowMs() - this.marketsAt >= MARKETS_TTL_MS) await this.loadMarkets(true).catch(() => undefined);
    const m = (await this.loadMarkets()).get(marketSymbol(sym));
    if (!m) throw new Error(`arcus market ${sym} not listed`);
    return { m, stale: this.nowMs() - this.marketsAt > MARKETS_MAX_AGE_MS };
  }

  async place(o: VenueOrder): Promise<PlaceResult> {
    const { m, stale } = await this.freshMarket(o.market);
    // a stale snapshot never prices or gates an order; a caller-given limit only needs the (static) ids and ticks,
    // and only a reduce-only order may use it then (status unknown = no new risk)
    if (stale && (o.limitPx === undefined || !o.reduceOnly)) return { ok: false, code: "stale_market", raw: { ageMs: this.nowMs() - this.marketsAt } };
    if (!o.reduceOnly) {
      if (m.status !== "ONLINE") return { ok: false, code: "venue_closed", raw: { status: m.status } };
      if (this.opts.gate && !(await this.opts.gate())) return { ok: false, code: "gate_closed", raw: null };
    }
    const ref = Number(m.oraclePrice ?? m.markPrice); // the price Arcus's 10% band checks against
    const px = o.limitPx ?? (o.side === "buy" ? ref * (1 + MARKET_SLIPPAGE) : ref * (1 - MARKET_SLIPPAGE));
    if (!(px > 0)) return { ok: false, code: "no_price", raw: null };
    const p = priceToTicks(m, px, o.side);
    const price = formatUnits(p, m.tickSize);
    // RC6: quantity from the reference price; the slipped price is only the IOC limit.
    let q = usdToQuantums(o.usd, o.limitPx ?? ref, m.stepSize);
    if (o.reduceOnly) {
      // Arcus rejects a reduce-only order that would open or increase a position: a full close asks for exactly the
      // held size and never more. A failed read never blocks the close (the order goes out as sized).
      const held = await this.heldQuantums(m, o.side === "sell" ? "LONG" : "SHORT").catch(() => null);
      if (held !== null && held > 0n && q * 100n >= held * BigInt(Math.round((1 - FULL_CLOSE_TOLERANCE) * 100))) q = held;
    }
    if (q === 0n) return { ok: false, code: "size_zero", raw: null };
    if (!o.reduceOnly && m.minOrderNotional && o.usd < Number(m.minOrderNotional)) return { ok: false, code: "below_min_notional", raw: null };
    const [tifName, tifNum] = TIF[o.tif];
    const ct = this.nowNs();
    const gUs = ct / 1000n + GOOD_TIL_US;
    const typed = placePayload({ ad: this.owner, ai: this.accountIndex, c: o.clientId, ct, g: gUs * 1000n, m: m.marketId, p, q,
      r: o.reduceOnly ? 1 : 0, s: o.side === "buy" ? 0 : 1, t: tifNum });
    const body = { address: this.owner, accountIndex: this.accountIndex, marketId: m.marketId, orderSide: o.side === "buy" ? "BUY" : "SELL",
      orderType: "LIMIT", quantity: formatUnits(q, m.stepSize), price, timeInForce: tifName, goodTilTime: gUs.toString(),
      clientId: o.clientId, reduceOnly: o.reduceOnly, timestamp: ct };
    const r = await this.post("/v1/placeOrder", body, ct, typed);
    if ((r.status === 200 || r.status === 202) && r.json?.orderId) {
      if (r.json.status === "REJECTED") return { ok: false, code: mapArcusError(r), raw: r.json };
      this.orderIds.set(o.clientId, String(r.json.orderId));
      return { ok: true, orderId: String(r.json.orderId) };
    }
    return { ok: false, code: mapArcusError(r), raw: r.json ?? r.text };
  }

  /** Held size of one market on one side, in step quantums (0 when flat or on the other side). */
  private async heldQuantums(m: ArcusMarket, side: "LONG" | "SHORT"): Promise<bigint> {
    const r = await this.get("/v1/positions");
    if (r.status === 404) return 0n;
    if (r.status !== 200) throw new Error(`arcus positions ${mapArcusError(r)}`);
    const p = listOf(readablePositions(r.json)).find((x) => String(x?.marketDisplayName).toUpperCase() === m.marketDisplayName.toUpperCase());
    if (!p || (p.side === "SHORT" ? "SHORT" : "LONG") !== side) return 0n;
    const size = parseDec(String(p.size).replace(/^-/, "")), step = parseDec(m.stepSize);
    const scale = Math.max(size.s, step.s);
    return (size.n * 10n ** BigInt(scale - size.s)) / (step.n * 10n ** BigInt(scale - step.s));
  }

  async cancel(market: string, clientId: string): Promise<{ ok: boolean; code?: string }> {
    const m = await this.market(market);
    const ct = this.nowNs();
    const typed = cancelPayload({ ad: this.owner, ai: this.accountIndex, c: clientId, ct, m: m.marketId });
    const r = await this.post("/v1/cancelOrder", { address: this.owner, accountIndex: this.accountIndex, marketId: m.marketId, kind: "clientId", clientId, timestamp: ct }, ct, typed);
    return r.status === 200 || r.status === 202 ? { ok: true } : { ok: false, code: mapArcusError(r) };
  }

  async cancelAll(): Promise<number> {
    const ct = this.nowNs();
    const r = await this.post("/v1/cancelAllOrders", { address: this.owner, accountIndex: this.accountIndex }, ct);
    if (r.status !== 200 && r.status !== 202) throw new Error(`arcus cancelAll ${mapArcusError(r)}`);
    const n = r.json?.canceledCount ?? r.json?.count ?? (Array.isArray(r.json?.canceled) ? r.json.canceled.length : 0);
    return Number(n) || 0;
  }

  async positions(): Promise<VenuePosition[]> {
    const r = await this.get("/v1/positions");
    if (r.status === 404) return [];
    if (r.status !== 200) throw new Error(`arcus positions ${mapArcusError(r)}`);
    readablePositions(r.json);
    return mapPositions(r.json);
  }

  async fills(sinceMs: number): Promise<VenueFill[]> {
    const r = await this.get("/v1/fills", { from: Math.floor(sinceMs) * 1000 });
    if (r.status === 404) return [];
    if (r.status !== 200) throw new Error(`arcus fills ${mapArcusError(r)}`);
    return mapFills(r.json).filter((f) => f.atMs >= sinceMs);
  }

  async equityUsd(): Promise<number> {
    const r = await this.get("/v1/account");
    if (r.status === 404) return 0; // "this account has no activity yet"
    if (r.status !== 200) throw new Error(`arcus account ${mapArcusError(r)}`);
    const eq = r.json?.equity;
    if (eq === undefined || eq === null || eq === "" || !Number.isFinite(Number(eq))) throw new Error("arcus account unreadable"); // EV-2
    return Number(eq);
  }
}

/** EV-2: a 200 /v1/positions body without a `positions` array or object (required by the API) is unknown, not flat. */
export function readablePositions(j: any): unknown {
  const p = j?.positions;
  if (p === null || typeof p !== "object") throw new Error("arcus positions unreadable");
  return p;
}

/** Arcus returns some collections as arrays and some as objects keyed by market (positions: {} when empty). */
function listOf(x: unknown): any[] { return Array.isArray(x) ? x : x && typeof x === "object" ? Object.values(x) : []; }

export function mapPositions(j: any): VenuePosition[] {
  return listOf(j?.positions).filter((p) => Number(p.size) !== 0).map((p) => {
    const sign = p.side === "SHORT" ? -1 : 1;
    const notional = Math.abs(Number(p.positionValueNotional ?? Number(p.size) * Number(p.markPx)));
    const liq = p.liquidationPrice ?? p.liquidationPx;
    return { market: String(p.marketDisplayName), sizeUsd: sign * notional, entryPx: Number(p.averageEntryPrice),
      liqPx: liq == null ? null : Number(liq), marginUsd: Number(p.marginUsed ?? 0) };
  });
}

export function mapFills(j: any): VenueFill[] {
  return listOf(j?.fills).map((f) => ({
    market: String(f.marketDisplayName), side: f.side === "SELL" ? "sell" as const : "buy" as const,
    usd: Number(f.size) * Number(f.price), px: Number(f.price), atMs: Math.floor(Number(f.createdAt) / 1000), fee: Number(f.fee ?? 0),
    ...(f.clientId ? { clientId: String(f.clientId) } : {}),
  }));
}
