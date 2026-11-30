// Relayer service: checks a signed owner action, then pays gas to submit exactly those bytes to the factory.
// Exits (withdraw, revoke) have their own lane that is always drained first: no region check, no queue cap, no fee
// ceiling, no runway refusal. Exits have their own request budget (ratelimit.ts), far larger than the opens' one, so
// a flood of opens never uses it up. Every vault has its own daily relayed-exit allowance (one revoke plus one withdraw
// per listed token) and stopping a live agent is always relayed, so nobody else's traffic can use up an owner's exit
// (r3-relayer-01). All allowance-paid gas shares one global daily ceiling with an ops alert, and dust or moves into
// another vault are never paid for (ER-2). Whatever the relayer declines to pay for, the owner submits the same signature
// from any address (app/scripts/exit/README.md); nothing here can stop that.
import { Hono } from "hono";
import { cors } from "../cors";
import {
  createPublicClient, createWalletClient, decodeErrorResult, decodeFunctionResult, defineChain, encodeFunctionData, getAddress, http, keccak256,
  type Address, type Hex, type LocalAccount, type PublicClient,
} from "viem";
import { regionMiddleware, type RegionConfig } from "../region/index";
import { encodeCall, FACTORY_ABI, isExit, parseRequest, recoverSigner, requestId, type AnyArgs, type Kind } from "./calls";
import { NonceManager, REPLACE_AFTER_MS, bumpFee } from "./nonce";
import { Buckets, clientIp, clientNet48, clientPrefix, DEFAULT_LIMITS, opaque, type Limits } from "./ratelimit";
import { makeLogger, type Logger } from "./log";
import { hype, promNum, runwayFrom, topUpWei, RUNWAY_TARGET_DAYS, type Mined } from "./runway";

export type State = "queued" | "sent" | "mined" | "failed";
export type Lane = "exit" | "open";
export type Code = "bad_sig" | "expired" | "nonce_used" | "sim_revert" | "bad_args" | "busy" | "not_relayed" | "too_costly" | "rpc_down" | "no_value" | "dust"; // dust: an own-only withdraw (under 1/100 of a token, or into another vault)

export interface Item {
  id: Hex; kind: Kind; lane: Lane; data: Hex; gas: bigint;
  args: AnyArgs; owner: Address; ownerNonce: bigint; deferred: boolean;
  state: State; nonce?: number; hashes: Hex[]; txHash?: Hex; block?: bigint; code?: string;
  fees?: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }; sentAt?: number;
  raw?: Hex; ambiguous?: boolean; attempts?: number; // r1-relayer-04: the signed bytes, kept for rebroadcast
  regas?: boolean; // P-F-01: one retry with a fresh estimate after "intrinsic gas too low" was used
  inFlight?: boolean; // r2-relayer-02: picked and inside send(); out of its lane but not lost
  chk: Check; // what the relayer found when it last checked the action (value, agent, gas)
  paid?: { by: Pay; entry?: { gas: number } }; // who pays its gas; set once it is simulated and charged
}

/** r3-relayer-01: who pays. A live agent's revoke is always relayed; a vault's own daily allowance (one revoke plus
 *  one withdraw per listed token) comes next; the shared pool pays only for exits beyond it and for opens. */
export type Pay = "agent" | "allowance" | "pool";
export interface Check {
  gas: bigint; // the real estimate x1.2 once simulated; the kind's cap before
  moves?: { vault: Address; token: Address; amount: bigint }; // a withdraw's value, counted against later ones
  vault?: Address; slot?: string; // the vault and its daily allowance slot this exit uses
  ownOnly?: boolean; // dust or vault-to-vault: never paid by the relayer (allowance or pool); the owner self-submits
  liveAgent?: boolean; // a revoke that stops a live agent
  belowMin?: boolean; // R2: a withdraw under the allowance minimum; only the pool may pay for it
  established?: boolean; // R2: the vault held at least the minimum of this token before today (00:00 UTC)
}

export interface RelayerConfig {
  corsOrigins?: readonly string[]; // todo 29 gap 6: exact web origins allowed from a browser
  rpcUrl: string;
  chainId: number;
  factory: Address;
  account?: LocalAccount; // undefined: no signer mounted (requests still checked and queued)
  maxFeeWei: bigint; // opens wait above this; exits never do
  region: RegionConfig; // applies to open and bind only
  openQueueMax?: number; // cap on the OPEN lane only
  guideUrl?: string; // self-submit guide (todo 18)
  alert?: (text: string) => unknown; // ops alert hook (runway low)
  gasCaps?: Partial<Record<Kind, bigint>>; // most EXECUTION gas the relayer pays per kind (r1-relayer-02, r2-relayer-L03)
  l1FallbackGas?: bigint; // extra room for exits when the chain's L1 data share cannot be read (default L1_FALLBACK_GAS)
  limits?: Partial<Limits>; // request budgets (r1-relayer-01/03); exits get their own, larger ones
  log?: Logger;
  valueTokens?: Address[]; // R2: an open is relayed only if the new vault's address already holds one of these (listed)
  now?: () => number; // ms clock, injectable for tests
  pollMs?: number;
  autoStart?: boolean;
}

const GATED: ReadonlySet<Kind> = new Set<Kind>(["open", "bind", "venueAccount"]);
// Most gas the relayer pays for one action (estimate x1.2). A listed token's transfer is far below the withdraw cap; a
// token that burns gas is refused and left to the owner, who can always send the same signature themselves.
// r2-relayer-L03: the caps bound the action's own execution gas. On an Arbitrum Orbit chain (Elysium) the gas
// estimate also carries the chain's L1 data charge, which moves with L1 prices and is no measure of what the call runs;
// it is read from the chain (NodeInterface) and left out of the cap check. The relayer's spending stays bounded by the
// full estimate: that is the transaction's gas limit and what the hourly/daily pools and the allowance ceiling charge.
export const GAS_CAPS: Record<Kind, bigint> = { open: 1_500_000n, withdraw: 300_000n, revoke: 150_000n, bind: 200_000n, venueAccount: 200_000n };
/** When the chain's L1 share cannot be read, an EXIT may use this much on top of its cap (opens get nothing extra), so a
 *  failed read never refuses an exit for the L1 data charge alone. */
export const L1_FALLBACK_GAS = 1_000_000n;
export const NODE_INTERFACE: Address = "0x00000000000000000000000000000000000000C8";
const NODE_INTERFACE_ABI = [
  { type: "function", name: "gasEstimateL1Component", stateMutability: "payable", inputs: [{ name: "to", type: "address" }, { name: "contractCreation", type: "bool" }, { name: "data", type: "bytes" }],
    outputs: [{ name: "gasEstimateForL1", type: "uint64" }, { name: "baseFee", type: "uint256" }, { name: "l1BaseFeeEstimate", type: "uint256" }] },
] as const;
const REGISTRY_ABI = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "tuple", components: [
    // AgentTypes.Asset on Elysium: either 1 token = 1 USD (USDC) or a price source prices it
    { name: "listed", type: "bool" }, { name: "fixedUsd", type: "bool" }, { name: "decimals", type: "uint8" }, { name: "source", type: "address" }] }] },
] as const;
const NONCE_LOOKBACK = 4n; // bounded: each step is one signature recovery on the event loop (r1-relayer-03)
const ZERO = "0x0000000000000000000000000000000000000000";
const ERC20_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
] as const;
const MAX_UINT = 2n ** 256n - 1n;
const VAULT_OF_ABI = [
  { type: "function", name: "vaultOf", stateMutability: "view", inputs: [{ type: "address" }, { type: "bytes32" }], outputs: [{ type: "address" }] },
] as const;
const HOUR_MS = 3_600_000, DAY_MS = 86_400_000;
const VAULT_ABI = [
  { type: "function", name: "policy", stateMutability: "view", inputs: [], outputs: [
    { name: "agent", type: "address" }, { name: "agentUntil", type: "uint64" }, { name: "dayCapUsd6", type: "uint64" },
    { name: "maxTradeUsd6", type: "uint64" }, { name: "maxSlippageBps", type: "uint16" }] },
  { type: "function", name: "hyperCoreBinding", stateMutability: "view", inputs: [], outputs: [
    { name: "account", type: "address" }, { name: "registrar", type: "address" }] },
  { type: "function", name: "venueAccount", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bytes32" }] },
] as const;
export const RESIGN_MESSAGE = "sign again; your earlier action did not go through";
export const DEFAULT_GUIDE = "app/scripts/exit/README.md"; // the public self-submit guide that ships in the repo (todo 18)

export function createRelayer(cfg: RelayerConfig) {
  const now = cfg.now ?? Date.now;
  const log = cfg.log ?? makeLogger();
  const guide = cfg.guideUrl ?? DEFAULT_GUIDE;
  const chain = defineChain({ id: cfg.chainId, name: `chain-${cfg.chainId}`, nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [cfg.rpcUrl] } } });
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl), pollingInterval: 50 }) as PublicClient;
  const wallet = cfg.account ? createWalletClient({ chain, transport: http(cfg.rpcUrl), account: cfg.account }) : undefined;
  const nm = new NonceManager(async () => (cfg.account ? pub.getTransactionCount({ address: cfg.account.address, blockTag: "pending" }) : 0));
  const items = new Map<string, Item>();
  const lanes: Record<Lane, Item[]> = { exit: [], open: [] };
  const mined: Mined[] = [];
  let lastMinedTs = 0;
  let wasLow = false;
  let pumping: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const gate = regionMiddleware("open", cfg.region);
  const caps: Record<Kind, bigint> = { ...GAS_CAPS, ...(cfg.gasCaps ?? {}) };
  const l1Fallback = cfg.l1FallbackGas ?? L1_FALLBACK_GAS;
  /** The L1 data part of a gas estimate, from the chain's NodeInterface. 0n on a chain without one (the call returns no
   *  data, as on a plain EVM node); undefined when it cannot be read (RPC trouble, unexpected answer). */
  async function l1Gas(data: Hex, from?: Address): Promise<bigint | undefined> {
    try {
      const r = await pub.call({ account: from, to: NODE_INTERFACE, data: encodeFunctionData({ abi: NODE_INTERFACE_ABI, functionName: "gasEstimateL1Component", args: [cfg.factory, false, data] }) });
      if (!r.data || r.data === "0x") return 0n;
      return decodeFunctionResult({ abi: NODE_INTERFACE_ABI, functionName: "gasEstimateL1Component", data: r.data })[0];
    } catch { return undefined; }
  }
  let registry: Address | undefined;
  /** Relayed withdraws only for tokens the registry lists (r1-relayer-02); any other token stays withdrawable by the
   *  owner directly, the relayer just does not pay for running its code. */
  async function listed(token: Address): Promise<{ listed: boolean; decimals: number }> {
    registry ??= (await pub.readContract({ address: cfg.factory, abi: FACTORY_ABI, functionName: "registry" })) as Address;
    const a = (await pub.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "asset", args: [token] })) as { listed: boolean; decimals: number };
    return { listed: !!a.listed, decimals: Number(a.decimals) };
  }
  const lim: Limits = { ...DEFAULT_LIMITS, ...(cfg.limits ?? {}) };
  const buckets = {
    exitIp: new Buckets(lim.exitPerIp, now), exitVault: new Buckets(lim.exitPerVault, now),
    exit48: new Buckets(lim.exitPer48, now), exitUnknown: new Buckets(lim.exitUnknown, now, 1),
    openIp: new Buckets(lim.openPerIp, now), openOwner: new Buckets(lim.openPerOwner, now),
  };

  // r3-relayer-01: the shared relayed-gas pool, per hour and per day, pays only for exits beyond a vault's own
  // allowance and for opens (which may use half of it). Charged with the real estimate once an action is simulated.
  const spentLog: { at: number; gas: number }[] = [];
  let overAlerted = false;
  function spent(): { hour: number; day: number } {
    const t = now();
    while (spentLog.length && spentLog[0].at <= t - DAY_MS) spentLog.shift();
    let hour = 0, day = 0;
    for (const e of spentLog) { day += e.gas; if (e.at > t - HOUR_MS) hour += e.gas; }
    return { hour, day };
  }
  function budgetFits(gas: bigint, exit: boolean): boolean {
    const share = exit ? 1 : 0.5;
    const s = spent(), g = Number(gas);
    return s.hour + g <= lim.gasPerHour * share && s.day + g <= lim.gasPerDay * share;
  }
  // Each vault's daily allowance: the slots ("revoke", "w:<token>") it used this UTC day. One entry per vault that
  // exists on chain, so its size grows only with vaults someone paid to create.
  // ER-2: all allowance-paid gas, every vault together, is booked against one global ceiling per UTC day (reset with
  // the allowances). Past it an exit falls to the shared pool, else gets the self-submit hint; ops get one alert a day.
  let allowDay = -1;
  const used = new Map<string, Set<string>>();
  let allowLog: { gas: number; fresh: boolean }[] = [];
  let ceilingAlerted = false;
  function rollDay() {
    const d = Math.floor(now() / DAY_MS);
    if (d !== allowDay) { allowDay = d; used.clear(); allowLog = []; ceilingAlerted = false; held.clear(); }
  }
  function allowSpent(fresh = false): number { rollDay(); let g = 0; for (const e of allowLog) if (!fresh || e.fresh) g += e.gas; return g; }
  /** R2: the least a withdraw (or an open's deposit) must move to count as value: allowanceMinPermille / 1000 of one
   *  whole token, decimals from the registry. Under it the allowance does not pay (the pool still may). */
  const minValue = (decimals: number) => (BigInt(lim.allowanceMinPermille) * 10n ** BigInt(decimals) + 999n) / 1000n;
  // R2: fair share of the ceiling. A vault that held value before today (balance at the last block before 00:00 UTC)
  // may use all of it; vaults that did not (created or funded today) share only allowanceFreshPct of it, so a crowd of
  // fresh vaults recycling to themselves cannot crowd out long-funded ones. Cached per UTC day; an RPC that cannot
  // read past state makes every vault count as fresh (the pool and the self-submit hint still apply).
  const held = new Map<string, boolean>();
  let dayBlock: { day: number; n?: bigint } | undefined;
  async function dayStartBlock(): Promise<bigint | undefined> {
    rollDay();
    const day = allowDay;
    if (dayBlock?.day === day) return dayBlock.n;
    const start = BigInt(day) * 86_400n;
    const ts = async (n: bigint) => (await pub.getBlock({ blockNumber: n })).timestamp;
    let n: bigint | undefined;
    if ((await ts(0n)) < start) {
      let lo = 0n, hi = await pub.getBlockNumber();
      if ((await ts(hi)) < start) lo = hi;
      else while (hi - lo > 1n) { const m = (lo + hi) / 2n; if ((await ts(m)) < start) lo = m; else hi = m; }
      n = lo;
    }
    dayBlock = { day, n };
    return n;
  }
  async function heldBeforeToday(vault: Address, token: Address, min: bigint): Promise<boolean> {
    rollDay();
    const k = `${vault}:${token}`.toLowerCase();
    const hit = held.get(k);
    if (hit !== undefined) return hit;
    let v = false;
    try {
      const n = await dayStartBlock();
      if (n !== undefined) v = ((await pub.readContract({ address: token, abi: ERC20_ABI, functionName: "balanceOf", args: [vault], blockNumber: n })) as bigint) >= min;
    } catch { v = false; }
    if (held.size >= 100_000) held.clear();
    held.set(k, v);
    return v;
  }
  function slotFree(vault: Address, slot: string): boolean {
    rollDay();
    return !used.get(vault.toLowerCase())?.has(slot);
  }
  /** Why the last `pay` found nobody to pay: dust/vault-to-vault, the allowance ceiling, or the shared pool. */
  let noPay: "ownOnly" | "ceiling" | "pool" = "pool";
  /** Who would pay for this action now; with `take` the payment is booked. undefined: nobody (exits: self-submit). */
  function pay(kind: Kind, c: Check, take: boolean): Item["paid"] | undefined {
    if (c.liveAgent) return { by: "agent" };
    // ER-2: dust and moves into another vault never use the allowance or the pool (sybil recycling pays nothing).
    if (c.ownOnly) { noPay = "ownOnly"; return undefined; }
    const vault = c.moves?.vault ?? c.vault;
    let ceiling = false;
    if (c.slot && vault && !c.belowMin && slotFree(vault, c.slot)) {
      const entry = { gas: Number(c.gas), fresh: !c.established };
      const freshCap = (lim.allowanceGasPerDay * lim.allowanceFreshPct) / 100;
      if (allowSpent() + entry.gas <= lim.allowanceGasPerDay && (c.established || allowSpent(true) + entry.gas <= freshCap)) {
        if (take) { const k = vault.toLowerCase(); used.set(k, (used.get(k) ?? new Set()).add(c.slot)); allowLog.push(entry); }
        return { by: "allowance", entry };
      }
      ceiling = true;
    }
    if (!budgetFits(c.gas, isExit(kind))) { noPay = ceiling ? "ceiling" : "pool"; return undefined; }
    const entry = { at: now(), gas: Number(c.gas) };
    if (take) spentLog.push(entry);
    return { by: "pool", entry };
  }
  /** One ops alert per cause: the allowance ceiling once per UTC day, the pool once until it pays again. */
  async function alertNoPay() {
    if (noPay === "ceiling" && !ceilingAlerted) {
      ceilingAlerted = true;
      try { await cfg.alert?.(`relayer allowance ceiling reached on chain ${cfg.chainId}: ${allowSpent()} of ${lim.allowanceGasPerDay} gas today (vaults new today may use ${lim.allowanceFreshPct}% of it); exits past it use the shared pool, then answer self-submit, until 00:00 UTC (runbook relayer.md)`); } catch {}
    } else if (noPay === "pool" && !overAlerted) {
      overAlerted = true;
      try { await cfg.alert?.(`relayer gas pool used up on chain ${cfg.chainId}: exits past a vault's daily allowance answer self-submit until it refills (runbook relayer.md)`); } catch {}
    }
  }
  /** An action that was charged but never broadcast gives its charge back. */
  function refund(it: Item) {
    const p = it.paid;
    it.paid = undefined;
    if (!p || it.hashes.length) return;
    if (p.entry) p.entry.gas = 0;
    const vault = it.chk.moves?.vault ?? it.chk.vault;
    if (p.by === "allowance" && it.chk.slot && vault) used.get(vault.toLowerCase())?.delete(it.chk.slot);
  }

  const read = (functionName: "nonces" | "ownerOf", a: Address) =>
    pub.readContract({ address: cfg.factory, abi: FACTORY_ABI, functionName, args: [a] }) as Promise<any>;

  // r2-relayer-03: the reads before the signature check are cached, so junk signatures cost no RPC calls. A vault's
  // owner never changes (cached for good, bounded); the block time and an owner's nonce for a short real-time TTL,
  // and an owner's nonce is dropped as soon as one of their items lands or is re-read.
  const clock = () => performance.now();
  let blockTs: { ts: bigint; at: number } | undefined;
  async function chainTime(): Promise<bigint> {
    if (blockTs && clock() - blockTs.at < 1000) return blockTs.ts;
    const ts = (await pub.getBlock()).timestamp;
    blockTs = { ts, at: clock() };
    return ts;
  }
  const owners = new Map<string, Address>();
  async function ownerOfVault(vault: Address): Promise<Address> {
    const k = vault.toLowerCase();
    const c = owners.get(k);
    if (c) return c;
    const o = (await read("ownerOf", vault)) as Address;
    if (!/^0x0{40}$/i.test(o)) {
      if (owners.size >= 100_000) owners.delete(owners.keys().next().value as string);
      owners.set(k, o);
    }
    return o;
  }
  const nonceCache = new Map<string, { n: bigint; at: number }>();
  async function ownerNonce(owner: Address, maxAgeMs = 1000): Promise<{ n: bigint; age: number }> {
    const k = owner.toLowerCase();
    const c = nonceCache.get(k);
    if (c && clock() - c.at < maxAgeMs) return { n: c.n, age: clock() - c.at };
    const n = (await read("nonces", owner)) as bigint;
    if (nonceCache.size >= 100_000) nonceCache.delete(nonceCache.keys().next().value as string);
    nonceCache.set(k, { n, at: clock() });
    return { n, age: 0 };
  }
  const forgetNonce = (owner: Address) => nonceCache.delete(owner.toLowerCase());

  async function balance(): Promise<bigint> {
    return cfg.account ? pub.getBalance({ address: cfg.account.address }) : 0n;
  }

  async function runway() {
    const bal = await balance().catch(() => 0n);
    const r = runwayFrom(bal, mined, now());
    if (r.low && !wasLow) {
      const add = topUpWei(bal, mined, now());
      try { await cfg.alert?.(`relayer runway low: ${promNum(r.days)} days left on chain ${cfg.chainId} (${hype(bal)} HYPE); top up the hot wallet with about ${hype(add)} HYPE for ${RUNWAY_TARGET_DAYS} days (runbook relayer.md)`); } catch {}
    }
    wasLow = r.low;
    return r;
  }

  const pendingFor = (owner: Address) =>
    [...items.values()].filter((i) => i.owner.toLowerCase() === owner.toLowerCase() && (i.state === "queued" || i.state === "sent")).length;

  function revertName(e: any): string {
    let x = e;
    for (let d = 0; x && d < 6; d++, x = x.cause) {
      const data = x.data?.data ?? x.data;
      if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
        try { return decodeErrorResult({ abi: FACTORY_ABI, data: data as Hex }).errorName; } catch { return "revert"; }
      }
    }
    return "revert";
  }

  /** R2: signer, deadline, nonce, simulation. Returns an item ready to queue or the refusal code. */
  async function precheck(kind: Kind, args: AnyArgs, sig: Hex, data: Hex, id: Hex, afterSig: (owner: Address) => boolean): Promise<Item | { code: Code; detail: string }> {
    const ts = await chainTime();
    if ((args as any).deadline <= ts) return { code: "expired", detail: "deadline has passed" };
    let owner: Address;
    if (kind === "open") owner = getAddress((args as any).owner);
    else {
      owner = await ownerOfVault((args as any).vault);
      if (/^0x0{40}$/i.test(owner)) return { code: "bad_args", detail: "not a vault of this factory" };
    }
    // Per-owner cap on actions in flight, before any signature work: bounds both the queue one owner can build and
    // the recoveries below. Exits get the larger cap.
    const pending = pendingFor(owner);
    if (pending >= (isExit(kind) ? lim.exitPendingPerOwner : lim.openPendingPerOwner))
      return { code: "busy", detail: "this owner already has actions on the way; send again once they land" };
    const ahead = BigInt(pending);
    const match = async (n: bigint) => {
      for (let j = 0n; j <= ahead; j++) {
        const s = await recoverSigner(kind, args, sig, cfg.chainId, cfg.factory, n + j).catch(() => undefined);
        if (s && s.toLowerCase() === owner.toLowerCase()) return j;
      }
      return -1n;
    };
    let { n, age } = await ownerNonce(owner);
    let k = await match(n);
    // A cached nonce may be behind (the owner sent something on chain): re-read once, at most every 200 ms per owner.
    if (k < 0n && age >= 200) { n = (await ownerNonce(owner, 0)).n; k = await match(n); }
    if (k < 0n) {
      for (let j = 1n; j <= NONCE_LOOKBACK && j <= n; j++) {
        const s = await recoverSigner(kind, args, sig, cfg.chainId, cfg.factory, n - j).catch(() => undefined);
        if (s && s.toLowerCase() === owner.toLowerCase()) return { code: "nonce_used", detail: "this signature's nonce is already used" };
      }
      return { code: "bad_sig", detail: "signature does not match these fields and the owner" };
    }
    // The per-vault / per-owner budget, charged once the owner's signature matched (nobody else's junk spends it) and
    // before any further read, so a valid request replayed over budget costs no simulation.
    if (!afterSig(owner)) return { code: "busy", detail: "too many requests for this vault; try again shortly" };
    const deferred = k > 0n; // queued behind this owner's earlier pending action; cannot be simulated until it lands
    const chk = await assess(kind, args, data, id, !deferred);
    if ("code" in chk) return chk;
    return { id, kind, lane: isExit(kind) ? "exit" : "open", data, args, gas: chk.gas, owner, ownerNonce: n + k, deferred, state: "queued", hashes: [], chk };
  }

  /** R2: the vault holds at least the allowance minimum of one listed value token. */
  async function holdsValue(vault: Address): Promise<boolean> {
    for (const tk of cfg.valueTokens ?? []) {
      const asset = await listed(tk);
      if (!asset.listed) continue;
      const bal = (await pub.readContract({ address: tk, abi: ERC20_ABI, functionName: "balanceOf", args: [vault] })) as bigint;
      if (bal >= minValue(asset.decimals)) return true;
    }
    return false;
  }

  /** What the relayer checks before it pays: at request time, and again at send time for a deferred action. `full`
   *  (only once the action is first in line on chain): the agent read and the simulation, which set the real gas. */
  async function assess(kind: Kind, args: AnyArgs, data: Hex, self: Hex, full: boolean): Promise<Check | { code: Code; detail: string }> {
    const a = args as any;
    const c: Check = { gas: caps[kind] };
    // No-op exits change nothing on chain: the relayer does not pay for them (r1-relayer-01). Checked only after the
    // signature matched, so a mutated field still reads bad_sig.
    if (kind === "withdraw" && a.amount === 0n) return { code: "bad_args", detail: "amount is 0; nothing to withdraw" };
    if (kind === "withdraw") {
      const asset = await listed(a.token);
      if (!asset.listed) return { code: "not_relayed", detail: "the relayer pays only for withdrawals of listed tokens; send this signature yourself" };
      // r2-relayer-01: the relayer pays only for a withdraw that moves value now. MAX on an empty vault, an amount
      // above what the vault will hold once earlier withdraws land, or a transfer back to the vault move nothing.
      const vault = getAddress(a.vault), token = getAddress(a.token), to = getAddress(a.to);
      if (to === vault) return { code: "no_value", detail: "this sends the tokens back to the vault itself; nothing moves" };
      let avail = (await pub.readContract({ address: token, abi: ERC20_ABI, functionName: "balanceOf", args: [vault] })) as bigint;
      for (const p of items.values()) {
        const m = p.chk.moves;
        if (p.id === self || !m || (p.state !== "queued" && p.state !== "sent") || m.vault !== vault || m.token !== token) continue;
        avail = m.amount === MAX_UINT || m.amount >= avail ? 0n : avail - m.amount;
      }
      if (avail === 0n) return { code: "no_value", detail: "the vault holds none of this token once earlier withdraws land; nothing to move" };
      if (a.amount !== MAX_UINT && a.amount > avail) return { code: "no_value", detail: "amount is above what the vault holds; nothing would move" };
      c.moves = { vault, token, amount: a.amount };
      c.slot = `w:${token.toLowerCase()}`;
      // ER-2: dust (under 1/100 of a whole token) or a move into another vault of this factory is never paid for, by
      // the allowance or the pool, so recycling a few wei between vaults costs the relayer nothing.
      const moved = a.amount === MAX_UINT ? avail : a.amount;
      c.ownOnly = moved * 100n < 10n ** BigInt(asset.decimals) || !/^0x0{40}$/i.test(await ownerOfVault(to));
      // R2: the allowance pays only for a withdraw of real value, and serves long-funded vaults first (see pay).
      const min = minValue(asset.decimals);
      c.belowMin = moved < min;
      if (!c.ownOnly && !c.belowMin && slotFree(vault, c.slot)) c.established = await heldBeforeToday(vault, token, min);
    }
    if (kind === "open") {
      // R2: opens are relayed only for a vault address that already holds value (at least the allowance minimum of a
      // listed value token), so fresh vaults for recycling cost their maker a deposit and their own gas first.
      const vault = (await pub.readContract({ address: cfg.factory, abi: VAULT_OF_ABI, functionName: "vaultOf", args: [getAddress(a.owner), a.salt] })) as Address;
      if (!(await holdsValue(vault))) return { code: "not_relayed", detail: `the relayer opens only vaults that already hold value: deposit to ${vault} first (the address is fixed by owner and salt), or send this signature yourself` };
    }
    if (kind === "bind") {
      // P-F-02 (KEEP-3): a relayed bind must change something and the vault must hold value (the R2 rule for opens),
      // so an empty vault cannot have the relayer pay for binds over and over. The owner can always send it directly.
      // The no-op check runs only when the bind is first in line (`full`): an earlier queued bind of the same owner may
      // still change the stored pair, and a deferred bind is assessed again at send time.
      const vault = getAddress(a.vault);
      if (full) {
        const [acc, reg] = (await pub.readContract({ address: vault, abi: VAULT_ABI, functionName: "hyperCoreBinding" })) as readonly [Address, Address];
        if (acc.toLowerCase() === String(a.hlAccount).toLowerCase() && reg.toLowerCase() === String(a.registrar).toLowerCase())
          return { code: "no_value", detail: "the vault already has this binding; nothing would change" };
      }
      if (!(await holdsValue(vault))) return { code: "not_relayed", detail: `the relayer binds only vaults that hold value: deposit to ${vault} first, or send this signature yourself` };
    }
    if (kind === "venueAccount") {
      // B:80 relayed like bind: it must change something and the vault must hold value (the R2 rule), so an empty
      // vault cannot have the relayer pay for venue-account writes over and over. The owner can always send it.
      const vault = getAddress(a.vault);
      if (full) {
        const cur = (await pub.readContract({ address: vault, abi: VAULT_ABI, functionName: "venueAccount", args: [getAddress(a.venue)] })) as Hex;
        if (cur.toLowerCase() === String(a.account).toLowerCase()) return { code: "no_value", detail: "the vault already has this venue account; nothing would change" };
      }
      if (!(await holdsValue(vault))) return { code: "not_relayed", detail: `the relayer sets venue accounts only for vaults that hold value: deposit to ${vault} first, or send this signature yourself` };
    }
    if (kind === "revoke") {
      c.vault = getAddress(a.vault); c.slot = "revoke";
      if (full) {
        const p = (await pub.readContract({ address: c.vault, abi: VAULT_ABI, functionName: "policy" })) as readonly unknown[];
        if (String(p[0]).toLowerCase() === ZERO) return { code: "bad_args", detail: "this vault has no agent to revoke" };
        c.liveAgent = BigInt(p[1] as bigint) > (await chainTime()); // stopping a live agent is always relayed
      }
    }
    if (full) {
      const g = await estimate(kind, data);
      if ("code" in g) return g;
      c.gas = g.gas;
    }
    return c;
  }

  /** Simulates the call and sets its gas limit: the estimate (execution plus the chain's L1 data charge) x1.2. The cap
   *  bounds execution only (r2-relayer-L03); split unknown: exits get the L1 fallback room, opens none. Throws on RPC
   *  trouble (not a verdict). Used at request time and again right before a send (P-F-01). */
  async function estimate(kind: Kind, data: Hex): Promise<{ gas: bigint } | { code: Code; detail: string }> {
    const from = cfg.account?.address;
    let total: bigint;
    try {
      await pub.call({ account: from, to: cfg.factory, data });
      total = await pub.estimateGas({ account: from, to: cfg.factory, data });
    } catch (e) {
      if (!isRevert(e)) throw e; // RPC trouble, not a verdict: the handler answers rpc_down (retry or self-submit)
      return { code: "sim_revert", detail: revertName(e) };
    }
    const l1 = await l1Gas(data, from);
    const exec = l1 === undefined ? total : total > l1 ? total - l1 : 0n;
    const room = l1 === undefined && isExit(kind) ? l1Fallback : 0n;
    if ((exec * 12n) / 10n > caps[kind] + room) return { code: "too_costly", detail: "this action needs more gas than the relayer pays; send this signature yourself" };
    return { gas: (total * 12n) / 10n };
  }

  // r2-relayer-01: the exit lane is served round-robin per owner. The next exit is the earliest one of the owner who
  // was served longest ago (never served counts as oldest), so one owner's backlog never sits in front of another's.
  // Within one owner the lane order (their nonce order) is kept.
  const served = new Map<string, number>();
  let serveSeq = 0;
  function markServed(owner: Address) {
    served.set(owner.toLowerCase(), ++serveSeq);
    if (served.size > 50_000) { // bounded: forget the owners served longest ago
      const cut = serveSeq - 25_000;
      for (const [k, v] of served) if (v < cut) served.delete(k);
    }
  }
  const earlier = (it: Item) => [...items.values()].filter((p) => p.owner === it.owner && p.ownerNonce < it.ownerNonce && p.id !== it.id);
  // r3-relayer-01: an action stays in its lane while an earlier action of its owner is on its way (a deferred one is
  // checked, simulated and charged only after that) or while another signature for the same nonce is sent (only one
  // can land; this one is simulated again after it, so the relayer never pays for the loser's revert).
  // `live`: each owner's queued and sent actions, built once per pick so a pick stays linear in the item count.
  function liveByOwner(): Map<Address, Item[]> {
    const m = new Map<Address, Item[]>();
    for (const p of items.values()) if (p.state === "queued" || p.state === "sent") { const l = m.get(p.owner); if (l) l.push(p); else m.set(p.owner, [p]); }
    return m;
  }
  const waiting = (it: Item, live: Map<Address, Item[]>) => (live.get(it.owner) ?? []).some((p) => p !== it &&
    (p.ownerNonce < it.ownerNonce || (p.ownerNonce === it.ownerNonce && p.state === "sent")));

  /** Next exit: exit lane first, always; an exit's earlier same-owner open-lane action is pulled forward. */
  function pickExit(): Item | undefined {
    let best: { lane: Lane; i: number } | undefined, bestAt = Infinity;
    const live = liveByOwner();
    const seen = new Set<string>();
    for (let i = 0; i < lanes.exit.length; i++) {
      const ex = lanes.exit[i], o = ex.owner.toLowerCase();
      if (seen.has(o)) continue;
      seen.add(o);
      const dep = lanes.open.findIndex((p) => p.owner === ex.owner && p.ownerNonce < ex.ownerNonce);
      const at = served.get(o) ?? -1;
      if (at >= bestAt || waiting(dep >= 0 ? lanes.open[dep] : ex, live)) continue;
      bestAt = at; best = dep >= 0 ? { lane: "open", i: dep } : { lane: "exit", i };
    }
    if (!best) return undefined;
    const it = lanes[best.lane].splice(best.i, 1)[0];
    markServed(it.owner);
    return it;
  }
  function pickOpen(): Item | undefined {
    const live = liveByOwner();
    const i = lanes.open.findIndex((o) => !waiting(o, live));
    return i >= 0 ? lanes.open.splice(i, 1)[0] : undefined;
  }

  /** Fails an action that was never broadcast; its charge is given back. */
  function failUnsent(it: Item, code: string): "ok" {
    it.state = "failed"; it.code = code;
    refund(it);
    log({ event: "failed", kind: it.kind, id: it.id, code });
    return "ok";
  }

  // r1-relayer-04: an RPC or transport error is never a verdict on the action. The item goes back to the head of its
  // lane and the pump backs off; only a decoded on-chain revert fails it. A broadcast is signed locally first, so its
  // hash is known before it leaves: whatever the node answers, an ambiguous send is tracked by that hash and its nonce
  // is never handed out again. A nonce-class answer re-reads the nonce from the chain.
  let backoffUntil = 0, rpcFails = 0;
  const MAX_ATTEMPTS = 40; // about 5 minutes of backoff; after that the item is failed "rpc_error" and a resubmit re-queues it

  function errText(e: any): string {
    const out: string[] = [];
    for (let x = e, d = 0; x && d < 8; d++, x = x.cause) out.push(String(x.details ?? ""), String(x.shortMessage ?? x.message ?? ""));
    return out.join(" | ");
  }
  function isTransport(e: any): boolean {
    for (let x = e, d = 0; x && d < 8; d++, x = x.cause) {
      if (["HttpRequestError", "TimeoutError", "SocketClosedError", "WebSocketRequestError", "UrlRequiredError"].includes(x.name)) return true;
    }
    return /fetch failed|ECONNREFUSED|ECONNRESET|socket|timed? ?out|network/i.test(errText(e));
  }
  function isRevert(e: any): boolean {
    if (isTransport(e)) return false;
    for (let x = e, d = 0; x && d < 8; d++, x = x.cause) {
      const data = x.data?.data ?? x.data;
      if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) return true;
    }
    return /revert/i.test(errText(e));
  }

  function retryLater(it: Item, why: string): "ok" | "stop" {
    it.attempts = (it.attempts ?? 0) + 1;
    rpcFails++;
    backoffUntil = now() + Math.min(10_000, 100 * 2 ** Math.min(rpcFails - 1, 7));
    if (it.attempts >= MAX_ATTEMPTS) {
      it.state = "failed"; it.code = "rpc_error";
      log({ event: "failed", kind: it.kind, id: it.id, code: "rpc_error" });
      return "ok";
    }
    requeue(it);
    log({ event: "retry", kind: it.kind, id: it.id, code: why });
    return "stop";
  }

  /** Puts an item back at the head (or tail) of its lane, never twice. */
  function requeue(it: Item, head = true) {
    if (lanes[it.lane].includes(it)) return;
    if (head) lanes[it.lane].unshift(it); else lanes[it.lane].push(it);
  }

  async function send(it: Item): Promise<"ok" | "stop"> {
    // r2-relayer-02: only a queued item is ever sent; one already sent, mined or failed is never broadcast again.
    if (it.state !== "queued") return "ok";
    if (!wallet || !cfg.account) { requeue(it); return "stop"; }
    const acct = cfg.account;
    if (it.deferred) {
      // r3-relayer-01: picked only once every earlier action of its owner landed or failed. If one failed, or the
      // chain nonce is not this one's, the signature can never land: do not burn gas on it; ask to re-sign.
      const preds = earlier(it);
      if (preds.some((p) => p.state === "failed")) return failUnsent(it, "resign_needed");
      if (preds.some((p) => p.state === "queued" || p.state === "sent")) { requeue(it, false); return "stop"; }
      let n: bigint;
      try { n = (await ownerNonce(it.owner, 0)).n; } catch { return retryLater(it, "rpc"); }
      if (n !== it.ownerNonce) return failUnsent(it, "resign_needed");
      // Now first in line on chain: checked again (value, agent), simulated and charged its real gas like a fresh
      // request. Whatever the relayer will not pay for, the owner can still send (the status says self-submit).
      let c: Check | { code: Code; detail: string };
      try { c = await assess(it.kind, it.args, it.data, it.id, true); } catch { return retryLater(it, "rpc"); }
      if ("code" in c) return failUnsent(it, c.code);
      const paid = pay(it.kind, c, true);
      // DR-1: an own-only step (dust, or a move into another vault) fails with its own code, never "busy", so the web
      // exit keeps relaying every other vault's withdrawal.
      if (!paid) { if (noPay === "ownOnly") return failUnsent(it, "dust"); if (isExit(it.kind)) await alertNoPay(); return failUnsent(it, "busy"); }
      Object.assign(it, { chk: c, gas: c.gas, paid, deferred: false });
    } else {
      // P-F-01: simulated and re-estimated right before the send. The L1 data share can rise while an item waits (an
      // AnyTrust chain falls back to full calldata when its committee fails), and a gas limit fixed at request time
      // would then be refused by the node for good. A higher limit is charged to the same payer; never lowered.
      let g: Awaited<ReturnType<typeof estimate>>;
      try { g = await estimate(it.kind, it.data); } catch { return retryLater(it, "rpc"); }
      if ("code" in g) return failUnsent(it, g.code);
      if (g.gas > it.gas) {
        if (it.paid?.entry) it.paid.entry.gas += Number(g.gas - it.gas);
        it.gas = g.gas; it.chk.gas = g.gas;
      }
    }
    let fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }, nonce: number, raw: Hex;
    try {
      const f = await pub.estimateFeesPerGas();
      fees = { maxFeePerGas: f.maxFeePerGas!, maxPriorityFeePerGas: f.maxPriorityFeePerGas! };
      nonce = await nm.take(it.id);
    } catch { return retryLater(it, "rpc"); }
    try {
      raw = await acct.signTransaction!({ chainId: cfg.chainId, type: "eip1559", to: cfg.factory, data: it.data, gas: it.gas, nonce, ...fees });
    } catch { nm.release(nonce, it.id); return retryLater(it, "sign"); }
    const hash = keccak256(raw);
    const markSent = (ambiguous: boolean) => {
      Object.assign(it, { state: "sent", nonce, fees, sentAt: now(), txHash: hash, raw, ambiguous });
      if (!it.hashes.includes(hash)) it.hashes.push(hash);
      rpcFails = 0;
      log({ event: "sent", kind: it.kind, id: it.id, txHash: hash });
      return "ok" as const;
    };
    try {
      await pub.sendRawTransaction({ serializedTransaction: raw });
      return markSent(false);
    } catch (e: any) {
      const msg = errText(e);
      const known = await pub.getTransaction({ hash }).then(() => true, () => false);
      if (known || /already known|known transaction|already imported/i.test(msg)) return markSent(false);
      if (/insufficient funds|exceeds balance/i.test(msg)) {
        nm.release(nonce, it.id); nm.invalidate();
        requeue(it);
        log({ event: "no_funds", kind: it.kind, id: it.id, code: "no_funds" });
        return "stop";
      }
      if (/nonce too low|nonce.*(already|used)|replacement.*underpriced|already.*nonce/i.test(msg)) {
        // our counter is behind the chain (another sender, or an earlier send landed): re-read it, send again
        nm.invalidate();
        return retryLater(it, "nonce");
      }
      // A transport failure may have reached the node: keep the nonce, track the hash, rebroadcast the same bytes.
      if (isTransport(e)) return markSent(true);
      // The node answered with an error and does not know the hash: these bytes were not taken. Re-read the nonce.
      nm.release(nonce, it.id); nm.invalidate();
      if (/limit|rate|busy|try again|temporar|unavailable|internal|timeout|overload/i.test(msg)) return retryLater(it, "rpc");
      // P-F-01: the L1 share moved between the estimate and the send: estimate again and retry, once.
      if (/intrinsic gas too low/i.test(msg) && !it.regas) { it.regas = true; return retryLater(it, "gas"); }
      return failUnsent(it, "send_error"); // refused for good (e.g. intrinsic gas): never retried blindly
    }
  }

  async function feeOk(): Promise<boolean> {
    try { return (await pub.estimateFeesPerGas()).maxFeePerGas! <= cfg.maxFeeWei; } catch { return false; }
  }

  async function pumpOnce(): Promise<void> {
    for (;;) {
      if (now() < backoffUntil) return;
      const it = pickExit() ?? (lanes.open.length && (await feeOk()) ? pickOpen() : undefined);
      if (!it) return;
      it.inFlight = true;
      let r: "ok" | "stop";
      try { r = await send(it); } finally { it.inFlight = false; }
      if (r === "stop") return;
    }
  }

  /** Serialised: one sender at a time, so nonces stay sequential. */
  function pump(): Promise<void> {
    const p = (pumping ?? Promise.resolve()).then(pumpOnce, pumpOnce);
    pumping = p.catch(() => {});
    return p;
  }

  /** True only when the node positively answers "no receipt" for every hash of the item (an RPC error is not a no). */
  async function nothingMined(it: Item): Promise<boolean> {
    for (const h of it.hashes) {
      const r = await pub.getTransactionReceipt({ hash: h }).then(() => "mined", (e: any) => (e?.name === "TransactionReceiptNotFoundError" ? "none" : "unknown"));
      if (r !== "none") return false;
    }
    return true;
  }

  async function track(): Promise<void> {
    for (const it of items.values()) {
      if (it.state !== "sent") continue;
      let done = false;
      for (const h of it.hashes) {
        const r = await pub.getTransactionReceipt({ hash: h }).catch(() => undefined);
        if (!r) continue;
        it.state = r.status === "success" ? "mined" : "failed";
        if (r.status !== "success") it.code = "reverted";
        it.txHash = h; it.block = r.blockNumber;
        forgetNonce(it.owner);
        mined.push({ ts: now(), costWei: r.gasUsed * r.effectiveGasPrice });
        if (mined.length > 1000) mined.splice(0, mined.length - 1000);
        lastMinedTs = Math.floor(now() / 1000);
        log({ event: it.state, kind: it.kind, id: it.id, txHash: h });
        done = true;
        break;
      }
      if (done || !wallet || !cfg.account || it.sentAt === undefined) continue;
      if (it.ambiguous && it.raw) {
        // The first broadcast may not have reached the node: send the same bytes again until the node knows them.
        if (await pub.getTransaction({ hash: it.txHash! }).then(() => true, () => false)) { it.ambiguous = false; continue; }
        try { await pub.sendRawTransaction({ serializedTransaction: it.raw }); it.ambiguous = false; }
        catch (e) {
          if (/already known|known transaction|already imported/i.test(errText(e))) it.ambiguous = false;
          else if (/nonce too low|nonce.*(already|used)/i.test(errText(e)) && (await nothingMined(it))) {
            // Its nonce went to another of our txs and none of its own hashes mined: it never landed. Send it again.
            Object.assign(it, { state: "queued", ambiguous: false, raw: undefined, nonce: undefined, sentAt: undefined });
            nm.invalidate();
            requeue(it);
            log({ event: "retry", kind: it.kind, id: it.id, code: "nonce" });
          }
        }
        continue;
      }
      if (now() - it.sentAt >= REPLACE_AFTER_MS) {
        const f = { maxFeePerGas: bumpFee(it.fees!.maxFeePerGas), maxPriorityFeePerGas: bumpFee(it.fees!.maxPriorityFeePerGas) };
        // P-F-I2: opens and binds are never bumped past the fee ceiling they were sent under (they wait, tracked as they
        // are); exits keep their own rule and are bumped whatever the fee.
        if (!isExit(it.kind) && f.maxFeePerGas > cfg.maxFeeWei) { it.sentAt = now(); continue; }
        try {
          nm.bind(it.nonce!, it.id); // same call only
          const raw = await cfg.account.signTransaction!({ chainId: cfg.chainId, type: "eip1559", to: cfg.factory, data: it.data, gas: it.gas, nonce: it.nonce!, ...f });
          const h = keccak256(raw);
          it.hashes.push(h); it.fees = f; it.sentAt = now(); it.txHash = h; it.raw = raw; // tracked before it leaves
          log({ event: "replaced", kind: it.kind, id: it.id, txHash: h });
          await pub.sendRawTransaction({ serializedTransaction: raw });
        } catch {
          it.sentAt = now(); // node refused (mined meanwhile, or underpriced); look again next round
        }
      }
    }
  }

  async function tick(): Promise<void> {
    await track();
    await pump();
    await runway();
  }

  async function metrics(): Promise<string> {
    const bal = await balance().catch(() => 0n);
    const r = await runway();
    return [
      "# HELP relayer_balance_wei Hot wallet balance in wei (HYPE, 18 decimals).", "# TYPE relayer_balance_wei gauge", `relayer_balance_wei ${bal}`,
      "# HELP relayer_balance_hype Hot wallet balance in HYPE.", "# TYPE relayer_balance_hype gauge", `relayer_balance_hype ${hype(bal)}`,
      "# HELP relayer_topup_hype HYPE that brings the runway to 30 days at the recent pace.", "# TYPE relayer_topup_hype gauge", `relayer_topup_hype ${hype(topUpWei(bal, mined, now()))}`,
      "# HELP relayer_runway_days Balance / (median cost of last 50 mined txs x txs per day over 7 days).", "# TYPE relayer_runway_days gauge", `relayer_runway_days ${promNum(r.days)}`,
      "# HELP relayer_runway_low 1 when runway is under 7 days.", "# TYPE relayer_runway_low gauge", `relayer_runway_low ${r.low ? 1 : 0}`,
      "# HELP relayer_queue_depth Items waiting to be sent, per lane.", "# TYPE relayer_queue_depth gauge",
      `relayer_queue_depth{lane="exit"} ${lanes.exit.length}`, `relayer_queue_depth{lane="open"} ${lanes.open.length}`,
      "# HELP relayer_gas_budget_used Relayed gas charged against the global budget, per window.", "# TYPE relayer_gas_budget_used gauge",
      `relayer_gas_budget_used{window="hour"} ${spent().hour}`, `relayer_gas_budget_used{window="day"} ${spent().day}`,
      "# HELP relayer_allowance_gas_used Gas paid from per-vault exit allowances this UTC day, all vaults together (ER-2).", "# TYPE relayer_allowance_gas_used gauge",
      `relayer_allowance_gas_used{window="day"} ${allowSpent()}`,
      "# HELP relayer_allowance_gas_ceiling Global daily ceiling on allowance-paid gas.", "# TYPE relayer_allowance_gas_ceiling gauge",
      `relayer_allowance_gas_ceiling ${lim.allowanceGasPerDay}`,
      "# HELP relayer_last_mined_ts Unix time of the last mined relay.", "# TYPE relayer_last_mined_ts gauge", `relayer_last_mined_ts ${lastMinedTs}`,
      "",
    ].join("\n");
  }

  const app = new Hono();
  app.use("*", cors(cfg.corsOrigins ?? [])); // first: preflights never reach the relay routes
  // Only the JSON body is read. No header (X-Forwarded-For included) is read or stored by the relay routes; the
  // region gate reads its own country source for open and bind and keeps nothing.
  app.post("/v1/relay", async (c) => {
    // Size bound before anything is parsed (r1-relayer-03). main.ts also caps the body at the server.
    const len = Number(c.req.header("content-length") ?? "0");
    if (len > lim.bodyMaxBytes) return c.json({ code: "bad_args", detail: "body too large" }, 413);
    let body: unknown;
    try {
      const text = await c.req.text();
      if (text.length > lim.bodyMaxBytes) return c.json({ code: "bad_args", detail: "body too large" }, 413);
      body = JSON.parse(text);
    } catch { return c.json({ code: "bad_args", detail: "body is not JSON" }, 400); }
    const p = parseRequest(body);
    if (!p.ok) { log({ event: "refused", code: "bad_args" }); return c.json({ code: "bad_args", detail: p.detail }, 400); }
    const { kind, args, sig } = p.value;
    const data = encodeCall(kind, args, sig);
    const id = requestId(cfg.chainId, cfg.factory, data);
    const seen = items.get(id);
    if (seen) {
      // r1-relayer-04: an item failed only by RPC trouble, or queued but in no lane, is put back in line.
      // r2-relayer-02: an item inside send() is out of its lane but in flight, not lost: leave it alone.
      const lost = seen.state === "queued" && !seen.inFlight && !lanes[seen.lane].includes(seen);
      if (lost || (seen.state === "failed" && seen.code === "rpc_error" && !seen.inFlight)) {
        Object.assign(seen, { state: "queued", code: undefined, attempts: 0 });
        requeue(seen, false);
        if (cfg.autoStart !== false) void pump().catch(() => {});
      }
      return c.json({ id, state: seen.state, ...(seen.txHash ? { txHash: seen.txHash } : {}) }, 202);
    }

    // Request budgets, before any RPC read or signature recovery (r1-relayer-01/03). Exits and opens draw from
    // separate buckets; an exit that is over budget gets the self-submit hint, since the same signature works on chain.
    const exit = isExit(kind);
    const ip = clientIp(c.req.raw, peerIp(c), cfg.region.trustedProxies);
    // r2-relayer-03: exits are keyed by IPv4 address or IPv6 /64, and every /64 of a /48 also draws from that /48's
    // bucket. A client whose address is unknown draws from one strict shared bucket of its own: never unlimited, and
    // never one that a known client's exit uses.
    const net48 = ip === undefined ? undefined : clientNet48(ip);
    const okIp = exit
      ? (ip === undefined
        ? buckets.exitUnknown.take("unknown")
        : buckets.exitIp.take(opaque(clientPrefix(ip))) && (net48 === undefined || buckets.exit48.take(opaque(net48))))
      : buckets.openIp.take(opaque(ip === undefined ? "unknown" : clientPrefix(ip)));
    if (!okIp) {
      log({ event: "refused", kind, code: "rate" });
      return c.json({ code: "busy", detail: "too many requests; try again shortly", ...(exit ? { hint: "self-submit", guide } : {}) }, 429, { "Retry-After": "10" });
    }

    if (GATED.has(kind)) {
      let passed = false;
      const res = await gate(c as any, async () => { passed = true; });
      if (!passed) { log({ event: "refused", kind, code: "region" }); return (res as Response) ?? c.json({ allowed: false }, 403); }
      if (cfg.openQueueMax !== undefined && lanes.open.length >= cfg.openQueueMax) {
        log({ event: "refused", kind, code: "busy" });
        return c.json({ code: "busy", detail: "open queue is full; try again shortly" }, 503);
      }
    }
    let r: Item | { code: Code; detail: string };
    const afterSig = (owner: Address) => (exit ? buckets.exitVault : buckets.openOwner).take(opaque((exit ? (args as any).vault : owner).toLowerCase()));
    try { r = await precheck(kind, args, sig, data, id, afterSig); }
    catch { return c.json({ code: "rpc_down", detail: "chain unreachable; you can submit the same signature yourself", hint: "self-submit", guide }, 503); }
    if ("detail" in r) {
      log({ event: "refused", kind, id, code: r.code });
      if (r.code === "busy") return c.json({ code: r.code, detail: r.detail, ...(exit ? { hint: "self-submit", guide } : {}) }, 429);
      if (r.code === "not_relayed" || r.code === "too_costly" || r.code === "no_value") return c.json({ code: r.code, detail: r.detail, ...(exit ? { hint: "self-submit", guide } : {}) }, 400);
      return c.json({ code: r.code, detail: r.detail }, 400);
    }

    const days = (await runway()).days;
    if (!isExit(kind) && days === 0) {
      log({ event: "refused", kind, id, code: "runway_empty" });
      return c.json({ code: "runway_empty", detail: "relayer has no gas; opens resume after a top-up" }, 503);
    }
    if (items.has(id)) { const s = items.get(id)!; return c.json({ id, state: s.state }, 202); } // raced duplicate
    // r3-relayer-01: a checked action is charged now; a deferred one only once it is first in line (its payer is
    // checked here with the kind's gas cap, so an action nobody would pay for is answered at once).
    const paid = pay(kind, r.chk, !r.deferred);
    if (!paid) {
      log({ event: "refused", kind, id, code: "gas_budget" });
      if (!exit) return c.json({ code: "busy", detail: "the relayer is not taking new accounts right now; try again later" }, 503);
      // DR-1: a step-level answer (400 "dust"), not "busy": the relayer is working, only this one step is not paid for.
      if (noPay === "ownOnly") return c.json({ code: "dust", detail: "the relayer does not pay for dust or for moves into another vault; send this signature yourself", hint: "self-submit", guide }, 400);
      await alertNoPay();
      return c.json({ code: "busy", detail: "the relayer's paid exits for today are used up; send this signature yourself", hint: "self-submit", guide }, 429, { "Retry-After": "600" });
    }
    if (exit && paid.by === "pool") overAlerted = false;
    if (!r.deferred) r.paid = paid;
    items.set(id, r);
    lanes[r.lane].push(r);
    log({ event: "queued", kind, id });
    if (cfg.autoStart !== false) void pump().catch(() => {});
    const exitHint = isExit(kind) && (days === 0 || !cfg.account) ? { hint: "self-submit", guide } : {};
    return c.json({ id, state: "queued", ...exitHint }, 202);
  });

  app.get("/v1/relay/:id", (c) => {
    const it = items.get(c.req.param("id").toLowerCase() as Hex) ?? items.get(c.req.param("id") as Hex);
    if (!it) return c.json({ code: "not_found" }, 404);
    return c.json({ state: it.state, ...(it.txHash ? { txHash: it.txHash } : {}), ...(it.block !== undefined ? { block: Number(it.block) } : {}), ...(it.code ? { code: it.code } : {}), ...(it.code === "resign_needed" ? { message: RESIGN_MESSAGE } : {}),
      // an exit the relayer dropped before sending: the owner can send the same signature themselves
      ...(isExit(it.kind) && it.state === "failed" && !it.hashes.length && it.code !== "resign_needed" ? { hint: "self-submit", guide } : {}) });
  });

  function peerIp(c: any): string | undefined {
    try { return c.env?.requestIP?.(c.req.raw)?.address ?? c.env?.ip?.address; } catch { return undefined; }
  }

  app.get("/metrics", async (c) => c.text(await metrics(), 200, { "Content-Type": "text/plain; version=0.0.4" }));
  app.get("/v1/health", (c) => c.json({ ok: true, chainId: cfg.chainId, signer: !!cfg.account }));

  function start() {
    if (!timer) timer = setInterval(() => { void tick().catch(() => {}); }, cfg.pollMs ?? 1000);
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = undefined;
  }
  if (cfg.autoStart !== false) start();

  return { app, pump, tick, track, metrics, runway, start, stop, items, lanes, nonces: nm, pub };
}
export type Relayer = ReturnType<typeof createRelayer>;
