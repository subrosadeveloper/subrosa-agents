// A fake Hyperliquid info API (candleSnapshot) and a fake 4663 RPC (eth_call at "latest" only) for the market tests.
// It counts calls so a test can prove "no fetch", and refuses any eth_call that names a historical block.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeFunctionData, encodeFunctionResult } from "viem";
import { MC_ABI, MULTICALL3, SEL, type Candle, type MarketObs } from "../../src/prices/market";

export interface Chain {
  candles: Record<string, Candle[]>; // coin -> candles
  mult: Record<string, { ui: bigint; next: bigint; eff: number }>; // token (lowercase) -> getters; eff in seconds
  decimals: Record<string, number>; // token -> decimals
  bal: Record<string, bigint>; // `${token}|${holder}` lowercase
  fail?: Set<string>; // `${token}|${selector}` or `${token}|${holder}` that answer an RPC error
  failAll?: boolean; // every eth_call answers an RPC error
}

const w = (x: bigint) => "0x" + x.toString(16).padStart(64, "0");

/** One call's answer, or null for an RPC error / revert. */
function answer(c: Chain, to: string, data: string): string | null {
  const sel = data.slice(0, 10);
  if (c.fail?.has(`${to}|${sel}`)) return null;
  const m = c.mult[to];
  if (sel === SEL.uiMultiplier && m) return w(m.ui);
  if (sel === SEL.newUIMultiplier && m) return w(m.next);
  if (sel === SEL.effectiveAt && m) return w(BigInt(m.eff));
  if (sel === SEL.decimals && c.decimals[to] !== undefined) return w(BigInt(c.decimals[to]));
  if (sel === SEL.balanceOf) {
    const holder = "0x" + data.slice(10 + 24).toLowerCase();
    if (c.fail?.has(`${to}|${holder}`)) return null;
    return w(c.bal[`${to}|${holder}`] ?? 0n);
  }
  return null;
}

export function fakeFetch(c: Chain): { fetch: typeof fetch; calls: () => number; blocks: string[] } {
  let n = 0;
  const blocks: string[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    n++;
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (String(url).includes("hyperliquid")) {
      if (body.type !== "candleSnapshot") return new Response("bad", { status: 400 });
      const rows = (c.candles[body.req.coin] ?? []).filter((x) => x.t <= body.req.endTime && x.T >= body.req.startTime);
      return Response.json(rows.map((x) => ({ t: x.t, T: x.T, s: body.req.coin, i: "1d", h: String(x.h), o: "1", c: "1", l: "1", v: "1", n: 1 })));
    }
    blocks.push(String(body.params?.[1]));
    const to = String(body.params[0].to).toLowerCase(), data = String(body.params[0].data);
    const ok = (r: string) => Response.json({ jsonrpc: "2.0", id: body.id, result: r });
    const err = () => Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "execution reverted" } });
    if (c.failAll) return err();
    if (to === MULTICALL3.toLowerCase() && data.slice(0, 10) === "0x82ad56cb") {
      const { args } = decodeFunctionData({ abi: MC_ABI, data: data as `0x${string}` });
      const res = (args[0] as readonly { target: string; callData: string }[]).map((x) => {
        const r = answer(c, x.target.toLowerCase(), x.callData);
        return { success: r !== null, returnData: (r ?? "0x") as `0x${string}` };
      });
      return ok(encodeFunctionResult({ abi: MC_ABI, functionName: "aggregate3", result: res }));
    }
    const r = answer(c, to, data);
    return r === null ? err() : ok(r);
  }) as typeof fetch;
  return { fetch: f, calls: () => n, blocks };
}

/** The live recording (board 79 smoke): observations as they were accepted, and when. */
export const MARKET_FIX = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/prices/market-data-mainnet.json"), "utf8")) as
  { atMs: number; holder: string; data: { atMs: number; obs: MarketObs[] }[] };

export const DAYMS = 86_400_000;
/** Daily candles ending at the UTC day of `nowMs`, highs from `highs` (oldest first). */
export function daily(nowMs: number, highs: number[]): Candle[] {
  const today = Math.floor(nowMs / DAYMS) * DAYMS;
  return highs.map((h, i) => { const t = today - (highs.length - 1 - i) * DAYMS; return { t, T: t + DAYMS - 1, h }; });
}
