// Hyperliquid HIP-3 adapter (trade.xyz on mainnet; testnet `xyz` as a stand-in per D26).
// Trades with an enclave-held agent Signer; reads with the MASTER address (agents cannot query), always with `dex`.
// It can only emit HL_AGENT_ACTIONS types (signL1Action enforces it) and never a builder field.
// Reduce-only orders are never blocked here: the gate hook, read failures and the $10 minimum do not apply to them.
import type { HlVenue } from "../../../../sdk/src/policy";
import type { AgentSigner, PlaceResult, VenueAdapter, VenueFill, VenueOrder, VenuePosition } from "../types";
import { hlAssetId, hlConfig, type HlNet } from "./config";
import { BACKOFF_MAX_WAIT_MS, postJson } from "./http";
import { EXCHANGE_WEIGHT, PRIO_CLOSE, PRIO_ORDER, PRIO_READ, infoWeight, sharedHlBudget, type HlBudget, type Priority } from "./budget";
import { NonceSource } from "./nonce";
import { floatToWire, roundPx, usdToSize } from "./sizing";
import { signL1Action } from "./signing";

export const MARKET_SLIPPAGE = 0.05; // IOC orders without limitPx cross the mid by 5% (Python SDK default)
export const MIN_OPEN_NOTIONAL_USD = 10;
/** A reduce-only order within this fraction of the held size closes the whole position (exactly |szi|). */
export const FULL_CLOSE_TOLERANCE = 0.02;
/** Children whose signed bytes / outcome are remembered for dedupe (the runner retries within a minute). */
export const MAX_TRACKED_CHILDREN = 4096;

/** One child order's signed bytes, kept so a retry rebroadcasts them (same nonce: the venue executes them once). */
interface Attempt { body: { action: Record<string, unknown>; nonce: number; signature: unknown; vaultAddress: null } | null; ctrl: AbortController; result?: PlaceResult }

interface MarketInfo { name: string; asset: number; szDecimals: number; maxLeverage: number }

export interface HyperliquidAdapterOpts {
  net: HlNet; dex: string; master: `0x${string}`; agent: AgentSigner;
  fetch?: typeof fetch; nonce?: () => number; sleep?: (ms: number) => Promise<void>;
  /** Opening-order gate (calendar, kill switch). Never consulted for reduce-only orders. */
  gate?: () => boolean | Promise<boolean>;
  /** RC10: request budget. Default: the process-wide one for this API host when fetch is the real network;
   *  none when a test injects fetch without a budget. */
  budget?: HlBudget | null;
}

/** positions() and equityUsd() in one tick share one clearinghouseState read (RC10). */
export const CH_TTL_MS = 2000;

export class HyperliquidAdapter implements VenueAdapter {
  readonly id: HlVenue;
  readonly net: HlNet;
  readonly dex: string;
  readonly master: `0x${string}`;
  private api: string;
  private agent: AgentSigner;
  private nextNonce: () => number;
  private markets: Map<string, MarketInfo> | null = null;
  private lastMid = new Map<string, number>();
  private leverageSet = new Map<string, number>();
  private attempts = new Map<string, Attempt>();
  private budget: HlBudget | null;
  private ch: { at: number; p: Promise<any> } | null = null;
  /** Every action body this adapter posted (for the no-builder / agent-actions scans). */
  readonly posted: unknown[] = [];

  /** `id` is the HL venue this adapter serves (one agent and one dex each); trade.xyz when left out. */
  constructor(private opts: HyperliquidAdapterOpts, id: HlVenue = "hl-tradexyz") {
    this.id = id;
    const c = hlConfig(opts.net, opts.dex);
    this.net = opts.net; this.dex = c.dex; this.api = c.api; this.master = opts.master; this.agent = opts.agent;
    if (opts.agent.address.toLowerCase() === opts.master.toLowerCase()) throw new Error("agent must differ from master");
    this.nextNonce = opts.nonce ?? new NonceSource().next;
    this.budget = opts.budget !== undefined ? opts.budget : opts.fetch ? null : sharedHlBudget(c.api);
  }

  private http(weight: number, prio: Priority, signal?: AbortSignal) {
    const b = this.budget, key = this.master.toLowerCase();
    return { fetch: this.opts.fetch, sleep: this.opts.sleep, maxWaitMs: BACKOFF_MAX_WAIT_MS, signal,
      ...(b ? { acquire: () => b.acquire(weight, prio, key, signal), onRateLimited: (ms: number) => b.penalize(ms) } : {}) };
  }

  info(body: Record<string, unknown>, signal?: AbortSignal, prio: Priority = PRIO_READ): Promise<any> {
    return postJson(`${this.api}/info`, body, this.http(infoWeight(body.type), prio, signal));
  }

  /** One clearinghouseState per CH_TTL_MS, shared by positions(), equityUsd() and reduce-only sizing. */
  private clearinghouse(signal?: AbortSignal, prio: Priority = PRIO_READ): Promise<any> {
    const t = Date.now();
    if (this.ch && t - this.ch.at < CH_TTL_MS) return this.ch.p;
    const p = this.info({ type: "clearinghouseState", user: this.master, dex: this.dex }, signal, prio);
    const entry = { at: t, p };
    this.ch = entry;
    p.catch(() => { if (this.ch === entry) this.ch = null; }); // a failed read is never cached
    return p;
  }

  private async sign(action: Record<string, unknown>) {
    const nonce = this.nextNonce();
    const signature = await signL1Action(this.agent, action, nonce, this.net); // throws for non-agent types
    return { action, nonce, signature, vaultAddress: null };
  }

  private post(body: { action: Record<string, unknown> }, signal?: AbortSignal, prio: Priority = PRIO_ORDER): Promise<any> {
    this.posted.push(body.action);
    return postJson(`${this.api}/exchange`, body, this.http(EXCHANGE_WEIGHT, prio, signal));
  }

  private async exchange(action: Record<string, unknown>, signal?: AbortSignal, prio: Priority = PRIO_ORDER): Promise<any> {
    return this.post(await this.sign(action), signal, prio);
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

  private async mid(name: string, signal?: AbortSignal, prio: Priority = PRIO_ORDER): Promise<number> {
    try {
      const mids = (await this.info(this.dex === "" ? { type: "allMids" } : { type: "allMids", dex: this.dex }, signal, prio)) as Record<string, string>;
      const px = Number(mids[name]);
      if (px > 0) { this.lastMid.set(name, px); return px; }
    } catch { /* fall through to cache */ }
    const cached = this.lastMid.get(name);
    if (cached) return cached;
    throw new Error(`no mid for ${name}`);
  }

  /** Builds the wire order. Exposed for the sizing tests. */
  async buildOrder(o: VenueOrder, signal?: AbortSignal): Promise<{ ok: true; action: Record<string, unknown>; info: MarketInfo } | { ok: false; code: string; raw: unknown }> {
    if (!/^0x[0-9a-fA-F]{32}$/.test(o.clientId)) return { ok: false, code: "bad_client_id", raw: o.clientId };
    const info = await this.market(o.market);
    const isBuy = o.side === "buy";
    const prio = o.reduceOnly ? PRIO_CLOSE : PRIO_ORDER;
    // RC6: size from the reference price (the mid); the slipped price is only the IOC limit.
    let ref: number, px: number;
    if (o.limitPx !== undefined) { ref = o.limitPx; px = o.limitPx; }
    else {
      try { ref = await this.mid(info.name, signal, prio); px = isBuy ? ref * (1 + MARKET_SLIPPAGE) : ref * (1 - MARKET_SLIPPAGE); }
      catch (e) { return { ok: false, code: "no_price", raw: String(e) }; }
    }
    px = roundPx(px, info.szDecimals);
    let sz = usdToSize(o.usd, ref, info.szDecimals);
    if (o.reduceOnly) {
      // a full close asks for exactly the held size; never more than held. A failed read never blocks the close.
      const held = await this.heldSzi(info.name, signal).catch(() => null);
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

  /** RC9: one child (cloid) executes at most once. A new place() for a cloid aborts the previous attempt (it never
   *  posts again); after an ambiguous attempt (timeout, http error) the venue is asked about the cloid, a known order
   *  counts as sent, an unknown one is cancelled by cloid and the SAME signed bytes are rebroadcast (same nonce, so
   *  Hyperliquid executes them once). Only a definite venue refusal frees the cloid for a freshly signed retry. */
  async place(o: VenueOrder): Promise<PlaceResult> {
    if (!o.reduceOnly && this.opts.gate) {
      let open = false;
      try { open = await this.opts.gate(); } catch { open = false; }
      if (!open) return { ok: false, code: "gated", raw: null };
    }
    const key = o.clientId.toLowerCase();
    const prior = this.attempts.get(key);
    prior?.ctrl.abort();
    if (prior?.result) return prior.result;
    const at: Attempt = { body: prior?.body ?? null, ctrl: new AbortController() };
    this.attempts.delete(key);
    this.attempts.set(key, at);
    while (this.attempts.size > MAX_TRACKED_CHILDREN) this.attempts.delete(this.attempts.keys().next().value!); // oldest first
    const signal = at.ctrl.signal;
    if (at.body) {
      const known = await this.knownOrder(key, signal);
      if (known) return this.settle(key, at, known);
      if (signal.aborted) return { ok: false, code: "aborted", raw: null };
      await this.cancelByCloid(at.body.action, key, signal).catch(() => undefined);
    } else {
      let built;
      try { built = await this.buildOrder(o, signal); } catch (e) { return this.forget(key, at, { ok: false, code: "build_failed", raw: String(e) }); }
      if (!built.ok) return this.forget(key, at, built);
      if (!o.reduceOnly) {
        const lev = Math.max(1, Math.min(Math.floor(o.leverage), built.info.maxLeverage));
        if (this.leverageSet.get(built.info.name) !== lev) {
          const r = await this.exchange({ type: "updateLeverage", asset: built.info.asset, isCross: false, leverage: lev }, signal).catch((e) => ({ status: "err", response: String(e) }));
          if (r?.status !== "ok") return this.forget(key, at, { ok: false, code: "leverage", raw: r });
          this.leverageSet.set(built.info.name, lev);
        }
      }
      if (signal.aborted) return this.forget(key, at, { ok: false, code: "aborted", raw: null });
      try { at.body = await this.sign(built.action); } catch (e) { return this.forget(key, at, { ok: false, code: "sign_failed", raw: String(e) }); }
    }
    if (signal.aborted) return { ok: false, code: "aborted", raw: null };
    let res: any;
    try { res = await this.post(at.body, signal, o.reduceOnly ? PRIO_CLOSE : PRIO_ORDER); } catch (e) { return { ok: false, code: "http", raw: String(e) }; } // ambiguous: keep the bytes
    const out = parseOrderResponse(res);
    if (out.ok) return this.settle(key, at, out);
    if (/nonce/i.test(String(res?.response ?? ""))) {
      // our own earlier copy already used this nonce: whatever it did is the outcome
      const known = await this.knownOrder(key, signal);
      if (known) return this.settle(key, at, known);
      return { ok: false, code: "duplicate_nonce", raw: res };
    }
    return this.forget(key, at, out); // a definite refusal: nothing executed, a fresh retry is safe
  }

  private settle(key: string, at: Attempt, r: PlaceResult): PlaceResult {
    if (this.attempts.get(key) === at) at.result = r;
    return r;
  }

  private forget(key: string, at: Attempt, r: PlaceResult): PlaceResult {
    if (this.attempts.get(key) === at) this.attempts.delete(key);
    return r;
  }

  /** orderStatus by cloid; null when the venue does not know it (or cannot say). */
  private async knownOrder(cloid: string, signal?: AbortSignal): Promise<PlaceResult | null> {
    const st = await this.info({ type: "orderStatus", user: this.master, oid: cloid }, signal, PRIO_CLOSE).catch(() => null);
    if (st?.status !== "order") return null;
    const oid = st?.order?.order?.oid;
    const s = String(st?.order?.status ?? "");
    if (/rejected|canceled/i.test(s) && !/filled/i.test(s)) return { ok: false, code: `venue_${s}`, raw: st };
    return oid === undefined ? null : { ok: true, orderId: String(oid) };
  }

  private async cancelByCloid(orderAction: Record<string, unknown>, cloid: string, signal?: AbortSignal) {
    const asset = (orderAction.orders as Array<{ a: number }> | undefined)?.[0]?.a;
    if (asset === undefined) return;
    await this.exchange({ type: "cancelByCloid", cancels: [{ asset, cloid }] }, signal, PRIO_CLOSE);
  }

  async cancel(market: string, clientId: string): Promise<{ ok: boolean; code?: string }> {
    const info = await this.market(market);
    const res = await this.exchange({ type: "cancelByCloid", cancels: [{ asset: info.asset, cloid: clientId.toLowerCase() }] }, undefined, PRIO_CLOSE);
    const st = res?.response?.data?.statuses?.[0];
    if (res?.status === "ok" && st === "success") return { ok: true };
    return { ok: false, code: typeof st?.error === "string" ? st.error : String(res?.response ?? "unknown") };
  }

  async cancelAll(): Promise<number> {
    const markets = await this.loadMarkets();
    const open = (await this.info({ type: "openOrders", user: this.master, dex: this.dex }, undefined, PRIO_CLOSE)) as Array<{ coin: string; oid: number }>;
    const cancels = open.filter((x) => markets.has(x.coin)).map((x) => ({ a: markets.get(x.coin)!.asset, o: x.oid }));
    if (cancels.length === 0) return 0;
    const res = await this.exchange({ type: "cancel", cancels }, undefined, PRIO_CLOSE);
    const sts: unknown[] = res?.response?.data?.statuses ?? [];
    return sts.filter((s) => s === "success").length;
  }

  /** Signed position size (szi) of one market, 0 when flat. */
  private async heldSzi(name: string, signal?: AbortSignal): Promise<number> {
    const st = readableBook(await this.info({ type: "clearinghouseState", user: this.master, dex: this.dex }, signal, PRIO_CLOSE)); // fresh, at close priority
    const p = st.assetPositions.map((x: any) => x?.position).find((x: any) => x?.coin === name);
    const szi = Number(p?.szi ?? 0);
    return Number.isFinite(szi) ? szi : 0;
  }

  async positions(): Promise<VenuePosition[]> {
    const st = readableBook(await this.clearinghouse());
    return mapPositions(st, this.dex);
  }

  async fills(sinceMs: number): Promise<VenueFill[]> {
    // userFillsByTime ignores `dex` (returns every dex); filter by the dex prefix.
    const raw = await this.info({ type: "userFillsByTime", user: this.master, startTime: Math.floor(sinceMs), aggregateByTime: false });
    return mapFills(raw, this.dex);
  }

  async equityUsd(): Promise<number> {
    return Number(readableBook(await this.clearinghouse()).marginSummary.accountValue);
  }
}

/**
 * EV-2: a 200 clearinghouseState without an `assetPositions` array or a finite `marginSummary.accountValue` is an
 * unknown book, never a flat one. Throwing makes the caller treat it like any failed read (closes keep running).
 */
export function readableBook(st: any): { assetPositions: any[]; marginSummary: { accountValue: unknown } } {
  const av = st?.marginSummary?.accountValue;
  if (!st || typeof st !== "object" || !Array.isArray(st.assetPositions) || av === undefined || av === null || av === ""
    || !Number.isFinite(Number(av))) throw new Error("hl clearinghouseState unreadable");
  return st;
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
