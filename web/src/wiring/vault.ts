// Open a vault by signature: through the relayer (the user pays no gas; it opens only a vault address that already holds
// funds), or self-submitted from the connected wallet (the wallet pays the gas). Todo 29 gap 2.
import { encodeFunctionData, getAddress, pad, parseAbi, type Address, type Hex } from "viem";
import { bindHyperCoreTypedData, openTypedData, setVenueAccountTypedData, vaultAddress, type Policy } from "../../../sdk/src/vault";
import { ChainMismatch, contractsFor } from "./contracts";
import { callData, ownerNonce, publicClient } from "./factory";
import { relay, relayBind, track, type RelayResult } from "./relayer";
import { masterSigner, type Master } from "./session";
import { getWallet } from "./wallet";

export const SIG_TTL_S = 3600n;
/** Each account's first vault uses this salt, so its address is known (and can be funded) before it is opened. */
export const ACCOUNT_SALT = ("0x" + "00".repeat(31) + "01") as Hex;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

/** The opening policy: no agent yet (an agent is set later), the user's per-trade and daily limits in USD (6 places).
 *  The day cap is the daily limit (Backend §5: 10,000 per day), never the gross exposure figure. */
export function openPolicy(l: { perOrderUsd: number; dayUsd: number }, maxSlippageBps = 100): Policy {
  const usd6 = (n: number) => BigInt(Math.round(n * 100)) * 10_000n;
  return { agent: ZERO, agentUntil: 0n, dayCapUsd6: usd6(l.dayUsd), maxTradeUsd6: usd6(l.perOrderUsd), maxSlippageBps };
}

/** The counterfactual CREATE2 address of an owner's account vault on this chain (the factory's vaultOf). */
export function predictedVault(chainId: number, owner: Address, salt: Hex = ACCOUNT_SALT): Address {
  const c = contractsFor(chainId);
  return vaultAddress(c.factory, c.implementation, owner, salt);
}

export async function openVault(m: Master, salt: Hex, policy: Policy, o: { chainId?: number; nowS?: () => number; selfSubmit?: boolean } = {}): Promise<string> {
  const chainId = o.chainId ?? (await getWallet()?.chainId());
  if (chainId === undefined) throw new Error("connect a wallet before this");
  const c = contractsFor(chainId); // throws ChainMismatch: opens are blocked on an unsupported chain
  const nonce = await ownerNonce(chainId, m.address);
  const deadline = BigInt(Math.floor((o.nowS?.() ?? Date.now() / 1000))) + SIG_TTL_S;
  const td = openTypedData(c.factory, chainId, m.address, salt, policy, nonce, deadline);
  const sig = await masterSigner(m).signTypedData(td as never);
  const args = { owner: m.address, salt, deadline, policy };
  if (o.selfSubmit) {
    const w = getWallet();
    if (!w) throw new Error("connect a wallet before this");
    await w.sendTransaction({ to: c.factory, data: callData("open", args, sig) });
    return vaultAddress(c.factory, c.implementation, m.address, salt);
  }
  const r = await relay("open", args, sig);
  if (!r.ok) throw new Error(r.message ?? "The relayer did not accept this.");
  const done = r.state === "mined" ? r : await track(r.id!);
  if (!done.ok) throw new Error(done.message ?? "The account did not open.");
  return vaultAddress(c.factory, c.implementation, m.address, salt);
}
// ---- vault setup (Backend §3/§4 step (a), B:71/B:80): bind the HyperCore account, set where venue margin lands ----
// Both are owner-signed and relayed like the open; the wallet can send the same signature itself. Neither touches a
// withdrawal: revoke and withdraw stay open whatever these say.

/** The keeper that registers the vault's HyperCore link (bindHyperCoreAccount registrar). Empty: not in this build. */
export const keeperRegistrar = (): Address | null => addrOrNull(import.meta.env.VITE_KEEPER_REGISTRAR);
/** The listed venue gateway that deposits margin into HyperCore (AgentRegistry isVenue). Empty: not in this build. */
export const hyperCoreGateway = (): Address | null => addrOrNull(import.meta.env.VITE_HL_GATEWAY);
function addrOrNull(v: unknown): Address | null {
  try { return typeof v === "string" && v ? getAddress(v) : null; } catch { return null; }
}
export const NOT_CONFIGURED = "Not configured in this build.";

const SETUP_ABI = parseAbi([
  "function bindHyperCoreAccountBySig(address vault, address hlAccount, address registrar, uint256 deadline, bytes sig)",
  "function setVenueAccountBySig(address vault, address venue, bytes32 account, uint256 deadline, bytes sig)",
]);
const HL_ACCOUNT_ABI = parseAbi(["function hlAccount() view returns (address)"]);

/** True when the vault already names this master as its HyperCore account. */
export async function isBound(vault: Address, master: Address): Promise<boolean> {
  const hl = await publicClient().readContract({ address: vault, abi: HL_ACCOUNT_ABI, functionName: "hlAccount" });
  return hl.toLowerCase() === master.toLowerCase();
}

type SetupOpts = { chainId: number; selfSubmit?: boolean; nowS?: () => number };
async function sendSetup(m: Master, send: (sig: Hex, deadline: bigint) => Promise<RelayResult>, td: (nonce: bigint, deadline: bigint, factory: Address) => unknown, data: (sig: Hex, deadline: bigint) => Hex, o: SetupOpts): Promise<void> {
  const c = contractsFor(o.chainId); // throws ChainMismatch on an unsupported chain
  const nonce = await ownerNonce(o.chainId, m.address);
  const deadline = BigInt(Math.floor(o.nowS?.() ?? Date.now() / 1000)) + SIG_TTL_S;
  const sig = await masterSigner(m).signTypedData(td(nonce, deadline, c.factory) as never);
  if (o.selfSubmit) {
    const w = getWallet();
    if (!w) throw new Error("connect a wallet before this");
    await w.sendTransaction({ to: c.factory, data: data(sig, deadline) });
    return;
  }
  const r = await send(sig, deadline);
  if (!r.ok) throw new Error(r.message ?? "The relayer did not accept this.");
  const done = r.state === "mined" ? r : await track(r.id!);
  if (!done.ok) throw new Error(done.message ?? "That did not go through.");
}

/** Step (a): the vault names the master as its HyperCore account and the keeper as registrar. */
export async function bindHyperCore(m: Master, vault: Address, o: SetupOpts): Promise<void> {
  const registrar = keeperRegistrar();
  if (!registrar) throw new Error(NOT_CONFIGURED);
  await sendSetup(m, (sig, deadline) => relayBind({ vault, hlAccount: m.address, registrar, deadline }, sig),
    (nonce, deadline, factory) => bindHyperCoreTypedData(factory, o.chainId, vault, m.address, registrar, nonce, deadline),
    (sig, deadline) => encodeFunctionData({ abi: SETUP_ABI, functionName: "bindHyperCoreAccountBySig", args: [vault, m.address, registrar, deadline, sig] }), o);
}

/** Venue margin for the HyperCore gateway lands only in the master's own HyperCore account. */
export async function setVenueAccount(m: Master, vault: Address, o: SetupOpts): Promise<void> {
  const venue = hyperCoreGateway();
  if (!venue) throw new Error(NOT_CONFIGURED);
  const account = pad(m.address.toLowerCase() as Hex, { size: 32 });
  await sendSetup(m, (sig, deadline) => relay("venueAccount", { vault, venue, account, deadline }, sig),
    (nonce, deadline, factory) => setVenueAccountTypedData(factory, o.chainId, vault, venue, account, nonce, deadline),
    (sig, deadline) => encodeFunctionData({ abi: SETUP_ABI, functionName: "setVenueAccountBySig", args: [vault, venue, account, deadline, sig] }), o);
}
export { ChainMismatch };
export type { Address };
