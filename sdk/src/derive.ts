// Fresh owner accounts, derived in the USER's wallet. The user signs one fixed message once; every strategy
// master is derived from that signature locally, so the user (never the operator) holds every master key,
// the set can be re-derived on any device, and nothing on-chain relates one master to another.
import { keccak256, concat, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const N = 115792089237316195423570985008687907852837564279074904382605163141518161494337n; // secp256k1 group order (decimal)

export const DERIVE_MESSAGE = (brand: string) =>
  `${brand}: derive my private strategy accounts.\nSigning this creates no transaction and costs nothing.\nNever sign this on a site you do not trust.`;

/** Root secret from the wallet's signature of DERIVE_MESSAGE (deterministic wallets give the same signature). */
export function rootFromSignature(sig: Hex): Hex {
  return keccak256(concat([toHex("agent-root/v1"), sig]));
}

export function deriveMaster(root: Hex, index: number) {
  for (let ctr = 0; ; ctr++) {
    const k = BigInt(keccak256(concat([root, toHex(index, { size: 4 }), toHex(ctr, { size: 1 })])));
    if (k > 0n && k < N) {
      const pk = toHex(k, { size: 32 });
      return { index, privateKey: pk, address: privateKeyToAccount(pk).address };
    }
  }
}

/** Per-account receipt secret (accountTag preimage), derived from the same root so nothing extra is stored. */
export function receiptSecret(root: Hex, index: number): Hex {
  return keccak256(concat([toHex("receipt/v1"), root, toHex(index, { size: 4 })]));
}

/** The subscription secret (GATE2-M1): the device pays the SubscriptionRouter with tag = keccak256(secret)
 *  (subscriptionTagOf) and sends the secret, never the tag, to the enclave, which computes the tag itself. The tag
 *  is public on chain (Paid event, paidUntil); only the holder of the root knows the secret behind it, so naming a
 *  paid tag proves nothing and grants nothing. Domain-separated from every master, receipt secret and request key. */
export function subscriptionSecret(root: Hex): Hex {
  return keccak256(concat([toHex("subscription-secret/v1"), root]));
}

/** Per-master request key. The enclave stores it with the seat when a venue accepts the master's first agent
 *  approval (it travels once, in the body of /agents/active). From then on it alone authenticates the master's
 *  requests: HMAC-SHA256 under it over requestMacMessage, no signature. Domain-separated from the master key and
 *  the receipt secret. */
export function requestKey(root: Hex, index: number): Hex {
  return keccak256(concat([toHex("request-mac/v1"), root, toHex(index, { size: 4 })]));
}

/** The epoch a client names before the enclave has told it one (the enclave answers 401 stale_ts with the real one). */
export const REQUEST_EPOCH_UNKNOWN = "00.00000000.0";

/** What x-subrosa-mac is computed over. `bodyHash` is 0x + sha256 of the raw body ("" for a GET), `ts` the client
 *  time in ms (header x-subrosa-ts), `epoch` the enclave's last stated epoch (header x-subrosa-epoch). */
export function requestMacMessage(method: "GET" | "POST", path: string, bodyHash: Hex, ts: number, epoch: string): string {
  return `subrosa-req-v2\n${method}\n${path}\n${bodyHash}\n${ts}\n${epoch}`;
}

/** What a master with no seat signs (EIP-191) on its two agents calls, header x-subrosa-sig. Nothing else is signed. */
export function newcomerSignMessage(method: "POST", path: string, bodyHash: Hex, ts: number): string {
  return `${method}\n${path}\n${bodyHash}\n${ts}`;
}
