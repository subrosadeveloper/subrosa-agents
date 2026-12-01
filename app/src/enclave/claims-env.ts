// The subscription claim reader from the environment (D79: Plus is read from the on-chain plan payment). The enclave's
// plan gate and the statements weekly gate build it the same way: the master's sealed tag (sub/<master>, this
// container's sealer) and the router's Paid events with their payers. Keys (all three or none):
//   SUBSCRIPTION_RPC_URL     Elysium RPC (free public endpoint)
//   SUBSCRIPTION_ROUTER      SubscriptionRouter address
//   SUBSCRIPTION_USDC        the USDC the router takes (the payer is the `from` of its Transfer)
//   SUBSCRIPTION_FROM_BLOCK  optional: the router's deploy block (0 when unset)
// None set = no reader: the enclave opens with no plan gate (custom mandates refused) and the weekly check is false.
// Any chain read failure throws inside the reader, and both gates turn a throw into a refusal (fail closed).
import { createPublicClient, getAddress, http, isAddress, type Address } from "viem";
import { chainClaimReader, routerPayments, sealedTagBook, type ClaimReader, type TagBook } from "./subscription";

export class ClaimsConfigError extends Error {}

type SealerLike = Parameters<typeof sealedTagBook>[0];

export function claimReaderFromEnv(env: Record<string, string | undefined>, sealer: SealerLike): { read: ClaimReader; tags: TagBook } | null {
  const v = (k: string) => (env[k] === undefined || env[k] === "" ? undefined : env[k]);
  const rpc = v("SUBSCRIPTION_RPC_URL"), router = v("SUBSCRIPTION_ROUTER"), usdc = v("SUBSCRIPTION_USDC"), from = v("SUBSCRIPTION_FROM_BLOCK");
  const set = [rpc, router, usdc].filter((x) => x !== undefined).length;
  if (set === 0) {
    if (from !== undefined) throw new ClaimsConfigError("SUBSCRIPTION_FROM_BLOCK without SUBSCRIPTION_RPC_URL, SUBSCRIPTION_ROUTER and SUBSCRIPTION_USDC");
    return null;
  }
  if (set !== 3) throw new ClaimsConfigError("SUBSCRIPTION_RPC_URL, SUBSCRIPTION_ROUTER and SUBSCRIPTION_USDC go together");
  if (!/^https?:\/\//.test(rpc!)) throw new ClaimsConfigError("SUBSCRIPTION_RPC_URL must be an http(s) URL");
  if (!isAddress(router!) || !isAddress(usdc!)) throw new ClaimsConfigError("SUBSCRIPTION_ROUTER and SUBSCRIPTION_USDC must be addresses");
  if (from !== undefined && !/^[0-9]{1,15}$/.test(from)) throw new ClaimsConfigError("SUBSCRIPTION_FROM_BLOCK must be a block number");
  const pub = createPublicClient({ transport: http(rpc, { timeout: 10_000, retryCount: 1 }) });
  const tags = sealedTagBook(sealer);
  return { tags, read: chainClaimReader(tags, routerPayments(pub, getAddress(router!) as Address, getAddress(usdc!) as Address, BigInt(from ?? "0"))) };
}
