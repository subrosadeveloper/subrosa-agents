// Hyperliquid HIP-3 adapter (trade.xyz on mainnet; testnet `xyz` as a stand-in per D26).
// Trades with an enclave-held agent Signer; reads with the MASTER address (agents cannot query), always with `dex`.
// It can only emit HL_AGENT_ACTIONS types (signL1Action enforces it) and never a builder field.
// Reduce-only orders are never blocked here: the gate hook, read failures and the $10 minimum do not apply to them.
import type { PlaceResult, Signer, VenueAdapter, VenueFill, VenueOrder, VenuePosition } from "../types";
import { hlAssetId, hlConfig, type HlNet } from "./config";
import { postJson } from "./http";
import { NonceSource } from "./nonce";
import { floatToWire, roundPx, usdToSize } from "./sizing";
import { signL1Action } from "./signing";

export const MARKET_SLIPPAGE = 0.05; // IOC orders without limitPx cross the mid by 5% (Python SDK default)
export const MIN_OPEN_NOTIONAL_USD = 10;
/** A reduce-only order within this fraction of the held size closes the whole position (exactly |szi|). */
export const FULL_CLOSE_TOLERANCE = 0.02;

interface MarketInfo { name: string; asset: number; szDecimals: number; maxLeverage: number }

export interface HyperliquidAdapterOpts {
  net: HlNet; dex: string; master: `0x${string}`; agent: Signer;
  fetch?: typeof fetch; nonce?: () => number; sleep?: (ms: number) => Promise<void>;
  /** Opening-order gate (calendar, kill switch). Never consulted for reduce-only orders. */
  gate?: () => boolean | Promise<boolean>;
}

export class HyperliquidAdapter implements VenueAdapter {
  readonly id = "hl-tradexyz" as const;
  readonly net: HlNet;
  readonly dex: string;
  readonly master: `0x${string}`;
  private api: string;
  private agent: Signer;
  private nextNonce: () => number;
  private markets: Map<string, MarketInfo> | null = null;
  private lastMid = new Map<string, number>();
  private leverageSet = new Map<string, number>();
  /** Every action body this adapter posted (for the no-builder / agent-actions scans). */
  readonly posted: unknown[] = [];

  constructor(private opts: HyperliquidAdapterOpts) {
    const c = hlConfig(opts.net, opts.dex);
    this.net = opts.net; this.dex = c.dex; this.api = c.api; this.master = opts.master; this.agent = opts.agent;
    if (opts.agent.address.toLowerCase() === opts.master.toLowerCase()) throw new Error("agent must differ from master");
    this.nextNonce = opts.nonce ?? new NonceSource().next;
  }

  info(body: Record<string, unknown>): Promise<any> {
    return postJson(`${this.api}/info`, body, { fetch: this.opts.fetch, sleep: this.opts.sleep });
  }

  private async exchange(action: Record<string, unknown>): Promise<any> {
    const nonce = this.nextNonce();
    const signature = await signL1Action(this.agent, action, nonce, this.net); // throws for non-agent types
    this.posted.push(action);
    return postJson(`${this.api}/exchange`, { action, nonce, signature, vaultAddress: null }, { fetch: this.opts.fetch, sleep: this.opts.sleep });
  }

  marketName(market: string): string {
    const name = market.includes(":") || this.dex === "" ? market : `${this.dex}:${market}`;
    if (this.dex !== "" && !name.startsWith(`${this.dex}:`)) throw new Error(`market ${market} is not on dex ${this.dex}`);
    return name;
  }

  /** Resolves asset ids from THIS network's perpDexs + meta (R12: ids are never carried across networks). */
  async loadMarkets(): Promise<Map<string, MarketInfo>> {
    if (this.markets) return this.markets;
    let dexIndex = 0;
    if (this.dex !== "") {
      const dexes = (await this.info({ type: "perpDexs" })) as Array<{ name: string } | null>;
      dexIndex = dexes.findIndex((d) => d?.name === this.dex);
      if (dexIndex <= 0) throw new Error(`dex ${this.dex} not found on ${this.net}`);
    }
    const meta = (await this.info(this.dex === "" ? { type: "meta" } : { type: "meta", dex: this.dex })) as { universe: Array<{ name: string; szDecimals: number; maxLeverage: number }> };
    const m = new Map<string, MarketInfo>();
    meta.universe.forEach((u, i) => m.set(u.name, { name: u.name, asset: hlAssetId(dexIndex, i), szDecimals: u.szDecimals, maxLeverage: u.maxLeverage }));
    this.markets = m;
    return m;
  }

  private async market(market: string): Promise<MarketInfo> {
    const name = this.marketName(market);
    const info = (await this.loadMarkets()).get(name);
    if (!info) throw new Error(`unknown market ${name}`);
    return info;
  }

  private async mid(name: string): Promise<number> {
    try {
      const mids = (await this.info(this.dex === "" ? { type: "allMids" } : { type: "allMids", dex: this.dex })) as Record<string, string>;
      const px = Number(mids[name]);
      if (px > 0) { this.lastMid.set(name, px); return px; }
    } catch { /* fall through to cache */ }
    const cached = this.lastMid.get(name);
    if (cached) return cached;
    throw new Error(`no mid for ${name}`);
  }

  /** Builds the wire order. Exposed for the sizing tests. */
  async buildOrder(o: VenueOrder): Promise<{ ok: true; action: Record<string, unknown>; info: MarketInfo } | { ok: false; code: string; raw: unknown }> {
    if (!/^0x[0-9a-fA-F]{32}$/.test(o.clientId)) return { ok: false, code: "bad_client_id", raw: o.clientId };
    const info = await this.market(o.market);
    const isBuy = o.side === "buy";
    // RC6: size from the reference price (the mid); the slipped price is only the IOC limit.
    let ref: number, px: number;
    if (o.limitPx !== undefined) { ref = o.limitPx; px = o.limitPx; }
    else {
      try { ref = await this.mid(info.name); px = isBuy ? ref * (1 + MARKET_SLIPPAGE) : ref * (1 - MARKET_SLIPPAGE); }
      catch (e) { return { ok: false, code: "no_price", raw: String(e) }; }
    }
    px = roundPx(px, info.szDecimals);
    let sz = usdToSize(o.usd, ref, info.szDecimals);
    if (o.reduceOnly) {
      // a full close asks for exactly the held size; never more than held. A failed read never blocks the close.
      const held = await this.heldSzi(info.name).catch(() => null);
      if (held !== null && held !== 0 && (held < 0) === isBuy) {
        const abs = Number(Math.abs(held).toFixed(info.szDecimals));
        if (sz >= abs * (1 - FULL_CLOSE_TOLERANCE)) sz = abs;
      }
    }
    if (sz === 0) {
      if (!o.reduceOnly) return { ok: false, code: "size_zero", raw: { usd: o.usd, px: ref, szDecimals: info.szDecimals } };
      sz = 1 / 10 ** info.szDecimals; // reduce-only is never blocked: one lot; the venue caps it at the position
    }
    if (!o.reduceOnly && sz * ref < MIN_OPEN_NOTIONAL_USD) return { ok: false, code: "below_min_notional", raw: { usd: sz * ref } };
    const wire: Record<string, unknown> = { a: info.asset, b: isBuy, p: floatToWire(px, Math.max(0, 6 - info.szDecimals)), s: floatToWire(sz, info.szDecimals), r: o.reduceOnly, t: { limit: { tif: o.tif } }, c: o.clientId.toLowerCase() };
    return { ok: true, action: { type: "order", orders: [wire], grouping: "na" }, info };
  }

  async place(o: VenueOrder): Promise<PlaceResult> {
    if (!o.reduceOnly && this.opts.gate) {
      let open = false;
      try { open = await this.opts.gate(); } catch { open = false; }
      if (!open) return { ok: false, code: "gated", raw: null };
    }
    let built;
    try { built = await this.buildOrder(o); } catch (e) { return { ok: false, code: "build_failed", raw: String(e) }; }
    if (!built.ok) return built;
    if (!o.reduceOnly) {
      const lev = Math.max(1, Math.min(Math.floor(o.leverage), built.info.maxLeverage));
      if (this.leverageSet.get(built.info.name) !== lev) {
        const r = await this.exchange({ type: "updateLeverage", asset: built.info.asset, isCross: false, leverage: lev }).catch((e) => ({ status: "err", response: String(e) }));
        if (r?.status !== "ok") return { ok: false, code: "leverage", raw: r };
        this.leverageSet.set(built.info.name, lev);
      }
    }
    let res: any;
    try { res = await this.exchange(built.action); } catch (e) { return { ok: false, code: "http", raw: String(e) }; }
    return parseOrderResponse(res);
  }

  async cancel(market: string, clientId: string): Promise<{ ok: boolean; code?: string }> {
    const info = await this.market(market);
    const res = await this.exchange({ type: "cancelByCloid", cancels: [{ asset: info.asset, cloid: clientId.toLowerCase() }] });
    const st = res?.response?.data?.statuses?.[0];
    if (res?.status === "ok" && st === "success") return { ok: true };
    return { ok: false, code: typeof st?.error === "string" ? st.error : String(res?.response ?? "unknown") };
  }

  async cancelAll(): Promise<number> {
    const markets = await this.loadMarkets();
    const open = (await this.info({ type: "openOrders", user: this.master, dex: this.dex })) as Array<{ coin: string; oid: number }>;
    const cancels = open.filter((x) => markets.has(x.coin)).map((x) => ({ a: markets.get(x.coin)!.asset, o: x.oid }));
    if (cancels.length === 0) return 0;
    const res = await this.exchange({ type: "cancel", cancels });
    const sts: unknown[] = res?.response?.data?.statuses ?? [];
    return sts.filter((s) => s === "success").length;
  }

  /** Signed position size (szi) of one market, 0 when flat. */
  private async heldSzi(name: string): Promise<number> {
    const st = await this.info({ type: "clearinghouseState", user: this.master, dex: this.dex });
    const p = (st?.assetPositions ?? []).map((x: any) => x?.position).find((x: any) => x?.coin === name);
    const szi = Number(p?.szi ?? 0);
    return Number.isFinite(szi) ? szi : 0;
  }

  async positions(): Promise<VenuePosition[]> {
    const st = await this.info({ type: "clearinghouseState", user: this.master, dex: this.dex });
    return mapPositions(st, this.dex);
  }

  async fills(sinceMs: number): Promise<VenueFill[]> {
    // userFillsByTime ignores `dex` (returns every dex); filter by the dex prefix.
    const raw = await this.info({ type: "userFillsByTime", user: this.master, startTime: Math.floor(sinceMs), aggregateByTime: false });
    return mapFills(raw, this.dex);
  }

  async equityUsd(): Promise<number> {
    const st = await this.info({ type: "clearinghouseState", user: this.master, dex: this.dex });
    return Number(st?.marginSummary?.accountValue ?? 0);
  }
}

export function parseOrderResponse(res: any): PlaceResult {
  if (res?.status !== "ok") return { ok: false, code: "rejected", raw: res };
  const st = res?.response?.data?.statuses?.[0];
  if (st?.resting?.oid !== undefined) return { ok: true, orderId: String(st.resting.oid) };
  if (st?.filled?.oid !== undefined) return { ok: true, orderId: String(st.filled.oid) };
  return { ok: false, code: typeof st?.error === "string" ? classify(st.error) : "unknown", raw: res };
}

function classify(msg: string): string {
  if (/margin/i.test(msg)) return "insufficient_margin";
  if (/could not immediately match/i.test(msg)) return "ioc_no_match";
  if (/reduce only/i.test(msg)) return "reduce_only_rejected";
  if (/tick|price/i.test(msg)) return "bad_price";
  return "venue_error";
}

export function mapPositions(st: any, dex: string): VenuePosition[] {
  const out: VenuePosition[] = [];
  for (const ap of st?.assetPositions ?? []) {
    const p = ap?.position;
    if (!p || (dex !== "" && !String(p.coin).startsWith(`${dex}:`))) continue;
    const szi = Number(p.szi);
    if (szi === 0) continue;
    out.push({
      market: p.coin,
      sizeUsd: Math.sign(szi) * Math.abs(Number(p.positionValue)),
      entryPx: Number(p.entryPx),
      liqPx: p.liquidationPx === null || p.liquidationPx === undefined ? null : Number(p.liquidationPx),
      marginUsd: Number(p.marginUsed),
    });
  }
  return out;
}

export function mapFills(raw: any, dex: string): VenueFill[] {
  const out: VenueFill[] = [];
  for (const f of Array.isArray(raw) ? raw : []) {
    if (dex !== "" && !String(f.coin).startsWith(`${dex}:`)) continue;
    const px = Number(f.px), sz = Number(f.sz);
    const fill: VenueFill = { market: f.coin, side: f.side === "B" ? "buy" : "sell", usd: px * sz, px, atMs: Number(f.time), fee: Number(f.fee) };
    if (typeof f.cloid === "string") fill.clientId = f.cloid;
    out.push(fill);
  }
  return out;
}
