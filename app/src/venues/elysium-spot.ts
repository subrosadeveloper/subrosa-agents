// Elysium spot through the user's own AgentVault (Overview 95, 133; Backend B:30, B:122, B:183): "children call
// AgentVault.swap against a listed adapter (e.g. a HyperSwap or Elysium-native AMM router) directly". This module
// builds that call for one exec child. It trusts nothing it is given: the adapter must be listed in the registry
// (listing is timelocked on chain) and both tokens must be listed assets with a price source; the vault itself values
// the input with the registry oracle (the HyperCore-price source where one is listed), enforces dayCap and maxTrade
// and sets the minimum output from the oracle and the owner's slippage. The agent key can call swap and nothing that
// moves funds out: withdraw stays owner-only and ungated.
// The live trading path still waits on a listed Elysium token with an on-chain price (registry queue + apply by the
// Safe): until one is listed every child is refused here with `not_listed`, and the vault would refuse it too.
import { encodeAbiParameters, encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import type { Policy } from "../../../sdk/src/vault";

/** The spec's default policy slippage for Elysium spot: 1% (B:122). The vault caps any owner choice at 20%. */
export const DEFAULT_SPOT_SLIPPAGE_BPS = 100;
export const MAX_SLIPPAGE_BPS = 2000;

/** The vault policy for Elysium spot: dayCap and maxTrade from the plan's limits, 1% slippage unless the owner set a
 *  tighter or looser one within the vault's 20% bound. */
export function spotPolicy(o: { agent: Address; agentUntil: bigint; dayCapUsd6: bigint; maxTradeUsd6: bigint; slippageBps?: number }): Policy {
  const s = o.slippageBps ?? DEFAULT_SPOT_SLIPPAGE_BPS;
  if (!Number.isInteger(s) || s < 0 || s > MAX_SLIPPAGE_BPS) throw new Error("slippage out of range");
  if (o.maxTradeUsd6 <= 0n || o.maxTradeUsd6 > o.dayCapUsd6) throw new Error("maxTrade must be above 0 and at most dayCap");
  return { agent: getAddress(o.agent), agentUntil: o.agentUntil, dayCapUsd6: o.dayCapUsd6, maxTradeUsd6: o.maxTradeUsd6, maxSlippageBps: s };
}

/** What the registry says, read on chain (isAdapter(a), asset(t).listed). */
export interface SpotRegistry { isAdapter(a: Address): Promise<boolean>; isListedAsset(t: Address): Promise<boolean> }

export interface SpotChild { vault: Address; adapter: Address; tokenIn: Address; tokenOut: Address; amountIn: bigint; data: Hex }
export type SpotCall = { ok: true; to: Address; data: Hex } | { ok: false; code: "not_listed" | "bad_child" };

const SWAP_ABI = [{ type: "function", name: "swap", stateMutability: "nonpayable", outputs: [{ name: "got", type: "uint256" }],
  inputs: [{ name: "adapter", type: "address" }, { name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "data", type: "bytes" }] }] as const;

/** One exec child -> the AgentVault.swap call the agent key sends, or a refusal. */
export async function spotSwapCall(c: SpotChild, reg: SpotRegistry): Promise<SpotCall> {
  if (c.amountIn <= 0n || c.tokenIn.toLowerCase() === c.tokenOut.toLowerCase() || !/^0x([0-9a-fA-F]{2})*$/.test(c.data)) return { ok: false, code: "bad_child" };
  const [a, i, o] = await Promise.all([reg.isAdapter(c.adapter), reg.isListedAsset(c.tokenIn), reg.isListedAsset(c.tokenOut)]).catch(() => [false, false, false]);
  if (!a || !i || !o) return { ok: false, code: "not_listed" };
  return { ok: true, to: getAddress(c.vault), data: encodeFunctionData({ abi: SWAP_ABI, functionName: "swap", args: [getAddress(c.adapter), getAddress(c.tokenIn), getAddress(c.tokenOut), c.amountIn, c.data] }) };
}

// ---- the registry reader and the runner's spot dispatch -------------------------------------------------------

const REGISTRY_ABI = [
  { type: "function", name: "isAdapter", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ name: "", type: "bool" }] },
  { type: "function", name: "asset", stateMutability: "view", inputs: [{ name: "token", type: "address" }],
    outputs: [{ name: "", type: "tuple", components: [{ name: "listed", type: "bool" }, { name: "fixedUsd", type: "bool" }, { name: "decimals", type: "uint8" }, { name: "source", type: "address" }] }] },
] as const;

/** The slice of a viem PublicClient the reader needs. */
export interface ReadClient { readContract(a: { address: Address; abi: typeof REGISTRY_ABI; functionName: "isAdapter" | "asset"; args: readonly [Address] }): Promise<unknown> }

/** SpotRegistry over AgentRegistry on chain: isAdapter(a) and asset(t).listed. A read error is an error (spotSwapCall
 *  turns it into not_listed): nothing is ever assumed listed. */
export function registryReader(client: ReadClient, registry: Address): SpotRegistry {
  const address = getAddress(registry);
  return {
    isAdapter: async (a) => (await client.readContract({ address, abi: REGISTRY_ABI, functionName: "isAdapter", args: [getAddress(a)] })) === true,
    isListedAsset: async (t) => {
      const r = (await client.readContract({ address, abi: REGISTRY_ABI, functionName: "asset", args: [getAddress(t)] })) as { listed?: unknown } | null;
      return r?.listed === true;
    },
  };
}

/** Sends one AgentVault.swap call with the master's vault-scoped agent key. It may send only to `call.to`; the
 *  dispatch below has already pinned that to the master's own vault and the swap selector. */
export interface SpotSender { send(masterId: string, call: { to: Address; data: Hex }): Promise<{ ok: true; tx: Hex } | { ok: false; code: string }> }

/** One due spot child from the runner: buy `usd` of `market` with the quote token. */
export interface SpotOrder { market: string; side: "buy" | "sell"; usd: number; reduceOnly: boolean; clientId: string }
export type SpotSendResult = { ok: true; tx: Hex } | { ok: false; code: string; maybeSent?: boolean };

/** What the runner asks of the spot venue. `ready` stands in for a live agent key: false = no vault for the master. */
export interface SpotVenue { ready(masterId: string): boolean; send(masterId: string, o: SpotOrder): Promise<SpotSendResult> }

export interface SpotDispatchOpts {
  registry: SpotRegistry; sender: SpotSender; adapter: Address;
  /** The master's own AgentVault, or undefined when it has none. */
  vaultOf(masterId: string): Address | undefined;
  /** Spot token per watchlist symbol; a symbol not here is refused. Listing is still checked on chain per child. */
  tokens: Record<string, Address>;
  /** The vault's quote token (a fixed 1 USD asset) and its decimals. */
  quote: { token: Address; decimals: number };
  /** The bytes the listed adapter reads (AgentVault.swap passes them through). UniswapV3Adapter needs
   *  abi.encode(uint256 fee): use v3FeeData(fee). Unset = empty, for an adapter that reads none. */
  adapterData?: Hex;
}

/** UniswapV3Adapter's data: abi.encode(uint256 fee), fee one of the tiers the adapter allows. */
export const V3_FEES = [100, 500, 3000, 10_000] as const;
export function v3FeeData(fee: number): Hex {
  if (!(V3_FEES as readonly number[]).includes(fee)) throw new Error("fee tier not allowed by UniswapV3Adapter");
  return encodeAbiParameters([{ type: "uint256" }], [BigInt(fee)]);
}

const SWAP_SELECTOR = "0x" + encodeFunctionData({ abi: SWAP_ABI, functionName: "swap", args: ["0x0000000000000000000000000000000000000001", "0x0000000000000000000000000000000000000001", "0x0000000000000000000000000000000000000002", 1n, "0x"] }).slice(2, 10);

/** The runner's spot venue: each child becomes spotSwapCall on the registry (listed adapter and tokens only), sent by
 *  the agent key to the master's own vault. Buys only: quiet-dip opens spot longs; selling stays with the owner, who
 *  can withdraw at any time (withdraw is owner-only and never passes through here). */
export class SpotDispatch implements SpotVenue {
  constructor(private o: SpotDispatchOpts) {
    if (!Number.isInteger(o.quote.decimals) || o.quote.decimals < 0 || o.quote.decimals > 36) throw new Error("bad quote decimals");
    if (o.adapterData !== undefined && !/^0x([0-9a-fA-F]{2}){0,256}$/.test(o.adapterData)) throw new Error("bad adapter data");
  }
  ready(masterId: string): boolean { return this.o.vaultOf(masterId) !== undefined; }
  async send(masterId: string, o: SpotOrder): Promise<SpotSendResult> {
    if (o.side !== "buy" || o.reduceOnly) return { ok: false, code: "spot_buy_only" };
    const vault = this.o.vaultOf(masterId);
    if (!vault) return { ok: false, code: "no_vault" };
    const tokenOut = this.o.tokens[o.market];
    if (!tokenOut) return { ok: false, code: "not_listed" };
    if (!Number.isFinite(o.usd) || o.usd <= 0) return { ok: false, code: "bad_child" };
    const amountIn = (BigInt(Math.round(o.usd * 100)) * 10n ** BigInt(this.o.quote.decimals)) / 100n;
    const call = await spotSwapCall({ vault, adapter: this.o.adapter, tokenIn: this.o.quote.token, tokenOut, amountIn, data: this.o.adapterData ?? "0x" }, this.o.registry);
    if (!call.ok) return call;
    if (call.to.toLowerCase() !== vault.toLowerCase() || !call.data.startsWith(SWAP_SELECTOR)) return { ok: false, code: "bad_child" };
    try { return await this.o.sender.send(masterId, { to: call.to, data: call.data }); }
    catch { return { ok: false, code: "send_failed", maybeSent: true }; }
  }
}
