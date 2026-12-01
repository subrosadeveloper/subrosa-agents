// The subscription claim reader from the environment (D79: Plus is read from the on-chain plan payment). The enclave's
// plan gate and the statements weekly gate build it the same way: the master's sealed tag (sub/<master>, this
// container's sealer) and the router's Paid events with their payers. Keys (all three or none):
//   SUBSCRIPTION_RPC_URL     Elysium RPC (free public endpoint)
//   SUBSCRIPTION_ROUTER      SubscriptionRouter address
//   SUBSCRIPTION_USDC        the USDC the router takes (the payer is the `from` of its Transfer)
//   SUBSCRIPTION_FROM_BLOCK  optional: the router's deploy block (0 when unset)
//   SUBSCRIPTION_TAGS_DIR    D81: the `subtags` volume (absolute path). The trading enclave (role "trading") seals each
//                            tag and then writes it there; the reporter (role "reporter") reads tags only from there,
//                            read-only, and needs it whenever the three keys are set (its own sealed volume never holds
//                            a tag). Unset in the enclave = sealed only (dev).
// None set = no reader: the enclave opens with no plan gate (custom mandates refused) and the weekly check is false.
// Any chain read failure throws inside the reader, and both gates turn a throw into a refusal (fail closed).
import { createPublicClient, getAddress, http, isAddress, type Address } from "viem";
import { chainClaimReader, routerPayments, sealedTagBook, type ClaimReader, type TagBook } from "./subscription";
import { fileTagBook, fileTagReader, mirroredTagBook } from "./subtags";

export class ClaimsConfigError extends Error {}

type SealerLike = Parameters<typeof sealedTagBook>[0];

export type ClaimsRole = "trading" | "reporter";

export function claimReaderFromEnv(env: Record<string, string | undefined>, sealer: SealerLike, role: ClaimsRole = "trading"): { read: ClaimReader; tags: TagBook } | null {
  const v = (k: string) => (env[k] === undefined || env[k] === "" ? undefined : env[k]);
  const rpc = v("SUBSCRIPTION_RPC_URL"), router = v("SUBSCRIPTION_ROUTER"), usdc = v("SUBSCRIPTION_USDC"), from = v("SUBSCRIPTION_FROM_BLOCK");
  const dir = v("SUBSCRIPTION_TAGS_DIR");
  const set = [rpc, router, usdc].filter((x) => x !== undefined).length;
  if (dir !== undefined && !dir.startsWith("/")) throw new ClaimsConfigError("SUBSCRIPTION_TAGS_DIR must be an absolute path");
  if (set === 0) {
    if (from !== undefined) throw new ClaimsConfigError("SUBSCRIPTION_FROM_BLOCK without SUBSCRIPTION_RPC_URL, SUBSCRIPTION_ROUTER and SUBSCRIPTION_USDC");
    return null;
  }
  if (set !== 3) throw new ClaimsConfigError("SUBSCRIPTION_RPC_URL, SUBSCRIPTION_ROUTER and SUBSCRIPTION_USDC go together");
  if (!/^https?:\/\//.test(rpc!)) throw new ClaimsConfigError("SUBSCRIPTION_RPC_URL must be an http(s) URL");
  if (!isAddress(router!) || !isAddress(usdc!)) throw new ClaimsConfigError("SUBSCRIPTION_ROUTER and SUBSCRIPTION_USDC must be addresses");
  if (from !== undefined && !/^[0-9]{1,15}$/.test(from)) throw new ClaimsConfigError("SUBSCRIPTION_FROM_BLOCK must be a block number");
  const pub = createPublicClient({ transport: http(rpc, { timeout: 10_000, retryCount: 1 }) });
  if (role === "reporter" && dir === undefined) throw new ClaimsConfigError("the reporter reads tags from SUBSCRIPTION_TAGS_DIR (the subtags volume): set it with SUBSCRIPTION_*");
  // the reporter never reads its own sealer for tags and never writes one; the enclave seals first, then mirrors
  const tags = role === "reporter" ? fileTagReader(dir!) : dir !== undefined ? mirroredTagBook(sealedTagBook(sealer), fileTagBook(dir)) : sealedTagBook(sealer);
  return { tags, read: chainClaimReader(tags, routerPayments(pub, getAddress(router!) as Address, getAddress(usdc!) as Address, BigInt(from ?? "0"))) };
}
