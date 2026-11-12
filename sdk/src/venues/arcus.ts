// Arcus (Robinhood Chain RWA perps, Pyth-priced). The owner wallet registers an Ed25519 key with an expiry
// (validUntil, epoch ms) via EIP-712; the key can be scoped to ONE sub-account (0-9) or all (255). Subrosa always
// scopes to one and never uses 255. Orders to another index return 403. Revocation is signed by the wallet and needs
// no API key, so a lost key can still be killed.
// Withdraw (verified in docs 2026-11-11, POST /v1/withdraw): an API key can withdraw only with the opt-in `withdraw`
// permission, grantable only through Arcus's operator provisioning flow; keys from the public createApiKey are always
// trade-only and get 403. Withdrawals go to the owner's own address only (no `to` field). The user's exit is the
// wallet-signed EIP-712 Withdraw below, which needs no API key.
import { arcusOpen } from "../calendar";

export const ARCUS = { allSubaccounts: 255, maxSubaccount: 9, hoursEt: "04:00-20:00", maxKeyDays: 30, minKeyDays: 1 } as const;
export type ArcusChainId = 4663 | 46630;
const DAY_MS = 86_400_000;

export interface ArcusKeyScope { subaccount: number; validUntilSec: number }

export function arcusScope(subaccount: number, days: number, nowSec = Math.floor(Date.now() / 1000), maxDays = 30): ArcusKeyScope {
  assertSubaccount(subaccount);
  if (!(days > 0) || days > maxDays) throw new Error(`expiry must be within ${maxDays} days`);
  return { subaccount, validUntilSec: nowSec + Math.floor(days * 86400) };
}

export function assertSubaccount(i: number): void {
  if (!Number.isInteger(i) || i < 0 || i > ARCUS.maxSubaccount) throw new Error("scope to one sub-account (0-9); never 255");
}

function assertChain(c: number): void { if (c !== 4663 && c !== 46630) throw new Error("chainId must be 4663 or 46630"); }

/**
 * EIP-712 typed data for POST /v1/createApiKey. Always the accountIndex-bearing type with a nonce
 * (CreateApiKey(string apiWalletName,string apiWalletPublicKey,uint256 validUntil,string nonce,uint8 accountIndex)), so
 * the signed scope is explicit and the registration cannot be replayed. validUntil must be inside [now+1d, now+30d]
 * when `nowMs` is given (Arcus itself allows up to 180 d; Subrosa caps at 30).
 */
export function createApiKeyTypedData(a: { chainId: ArcusChainId; apiWalletName: string; apiWalletPublicKey: string;
  validUntilMs: number; accountIndex: number; nonce: string; nowMs?: number }) {
  assertChain(a.chainId);
  assertSubaccount(a.accountIndex);
  if (!/^[0-9a-f]{64}$/.test(a.apiWalletPublicKey)) throw new Error("apiWalletPublicKey must be 64 lowercase hex chars, no 0x");
  if (!Number.isSafeInteger(a.validUntilMs) || a.validUntilMs <= 0) throw new Error("validUntil (epoch ms) is required");
  if (a.nowMs !== undefined && (a.validUntilMs < a.nowMs + ARCUS.minKeyDays * DAY_MS || a.validUntilMs > a.nowMs + ARCUS.maxKeyDays * DAY_MS))
    throw new Error("validUntil must be within [now + 1 day, now + 30 days]");
  if (!a.apiWalletName || a.apiWalletName.length > 64) throw new Error("apiWalletName required");
  if (!/^[0-9]{1,64}$/.test(a.nonce)) throw new Error("nonce must be a base-10 ns timestamp");
  return {
    domain: { name: "Arcus API Key", version: "1", chainId: a.chainId },
    types: { CreateApiKey: [
      { name: "apiWalletName", type: "string" }, { name: "apiWalletPublicKey", type: "string" },
      { name: "validUntil", type: "uint256" }, { name: "nonce", type: "string" }, { name: "accountIndex", type: "uint8" }] },
    primaryType: "CreateApiKey" as const,
    message: { apiWalletName: a.apiWalletName, apiWalletPublicKey: a.apiWalletPublicKey, validUntil: BigInt(a.validUntilMs),
      nonce: a.nonce, accountIndex: a.accountIndex },
  };
}

/**
 * EIP-712 typed data for the wallet-signed POST /v1/withdraw (USDG, withdraw-to-self). Master-signed only: this is the
 * user's exit and needs no API key. `bridgeVault` is the chain's BridgeVault (testnet rotates on reset: read it from
 * the docs page each time, never hardcode it). `amount` is integer quote quantums.
 */
export function arcusWithdrawTypedData(a: { chainId: ArcusChainId; bridgeVault: `0x${string}`; ethereumAddress: `0x${string}`;
  accountIndex: number; amount: bigint; nonce: string }) {
  assertChain(a.chainId);
  assertSubaccount(a.accountIndex);
  if (!/^0x[0-9a-fA-F]{40}$/.test(a.bridgeVault) || !/^0x[0-9a-fA-F]{40}$/.test(a.ethereumAddress)) throw new Error("bad address");
  if (a.amount <= 0n) throw new Error("amount must be positive");
  if (!a.nonce) throw new Error("nonce required");
  return {
    domain: { name: "Arcus Withdraw", version: "1", chainId: a.chainId, verifyingContract: a.bridgeVault },
    types: { Withdraw: [
      { name: "ethereumAddress", type: "address" }, { name: "accountIndex", type: "uint8" },
      { name: "amount", type: "uint256" }, { name: "nonce", type: "string" }] },
    primaryType: "Withdraw" as const,
    message: { ethereumAddress: a.ethereumAddress, accountIndex: a.accountIndex, amount: a.amount, nonce: a.nonce },
  };
}

/** Split a 65-byte EIP-712 signature into the {r, s, v} body field Arcus expects (v is 0x1b / 0x1c). */
export function splitSig(sig: `0x${string}`): { r: `0x${string}`; s: `0x${string}`; v: `0x${string}` } {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error("signature must be 65 bytes");
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: `0x${v.toString(16)}` };
}

export { arcusOpen };
