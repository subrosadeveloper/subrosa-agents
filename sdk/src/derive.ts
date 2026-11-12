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

/** Per-master request key (todo 25): the enclave stores it at the owner's signed agent approval and then checks an
 *  HMAC-SHA256 under it on every request for that master before any signature recovery. Domain-separated from the
 *  master key and the receipt secret; it only decides cost and order, the owner signature is still required. */
export function requestKey(root: Hex, index: number): Hex {
  return keccak256(concat([toHex("request-mac/v1"), root, toHex(index, { size: 4 })]));
}
