// Open a vault by signature through the relayer (the user pays no gas), and set the venue account.
import type { Address, Hex } from "viem";
import { openTypedData, vaultAddress, type Policy } from "../../../sdk/src/vault";
import { ChainMismatch, contractsFor } from "./contracts";
import { ownerNonce } from "./factory";
import { relay, track } from "./relayer";
import { masterSigner, type Master } from "./session";
import { getWallet } from "./wallet";

export const SIG_TTL_S = 3600n;

export async function openVault(m: Master, salt: Hex, policy: Policy, o: { chainId?: number; nowS?: () => number } = {}): Promise<string> {
  const chainId = o.chainId ?? (await getWallet()?.chainId());
  if (chainId === undefined) throw new Error("connect a wallet before this");
  const c = contractsFor(chainId); // throws ChainMismatch: opens are blocked on an unsupported chain
  const nonce = await ownerNonce(chainId, m.address);
  const deadline = BigInt(Math.floor((o.nowS?.() ?? Date.now() / 1000))) + SIG_TTL_S;
  const td = openTypedData(c.factory, chainId, m.address, salt, policy, nonce, deadline);
  const sig = await masterSigner(m).signTypedData(td as never);
  const args = { owner: m.address, salt, deadline, policy };
  const r = await relay("open", args, sig);
  if (!r.ok) throw new Error(r.message ?? "The relayer did not accept this.");
  const done = r.state === "mined" ? r : await track(r.id!);
  if (!done.ok) throw new Error(done.message ?? "The account did not open.");
  return vaultAddress(c.factory, c.implementation, m.address, salt);
}
export { ChainMismatch };
export type { Address };
