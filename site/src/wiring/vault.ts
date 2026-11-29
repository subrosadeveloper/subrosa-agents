// Open a vault by signature: through the relayer (the user pays no gas; it opens only a vault address that already holds
// funds), or self-submitted from the connected wallet (the wallet pays the gas). Todo 29 gap 2.
import type { Address, Hex } from "viem";
import { openTypedData, vaultAddress, type Policy } from "../../../sdk/src/vault";
import { ChainMismatch, contractsFor } from "./contracts";
import { callData, ownerNonce } from "./factory";
import { relay, track } from "./relayer";
import { masterSigner, type Master } from "./session";
import { getWallet } from "./wallet";

export const SIG_TTL_S = 3600n;
/** Each account's first vault uses this salt, so its address is known (and can be funded) before it is opened. */
export const ACCOUNT_SALT = ("0x" + "00".repeat(31) + "01") as Hex;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

/** The opening policy: no agent yet (an agent is set later), the user's per-order and gross limits in USD (6 places). */
export function openPolicy(l: { perOrderUsd: number; grossUsd: number }, maxSlippageBps = 100): Policy {
  const usd6 = (n: number) => BigInt(Math.round(n * 100)) * 10_000n;
  return { agent: ZERO, agentUntil: 0n, dayCapUsd6: usd6(l.grossUsd), maxTradeUsd6: usd6(l.perOrderUsd), maxSlippageBps };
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
export { ChainMismatch };
export type { Address };
