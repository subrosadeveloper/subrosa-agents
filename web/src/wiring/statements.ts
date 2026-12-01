// R4: statements are decrypted in the browser with the key derived from the root (same derivation as sdk statementKeyPair,
// done here with WebCrypto and noble because the sdk module uses node:crypto). The proof is checked against the root
// read from ReceiptBoard on chain, never against the server's word.
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concat, concatHex, hexToBytes, encodeAbiParameters, keccak256, parseAbi, toHex, type Address, type Hex } from "viem";
import { contractsFor } from "./contracts";
import { publicClient } from "./factory";
import { service } from "./env";
import { masterSigner, receiptSecretFor, subscribeSession, currentMasters, withRoot, type Master } from "./session";
import { sha256Hex } from "./auth";
import { newcomerSignMessage } from "../../../sdk/src/derive";

export interface Sealed { epk: string; iv: string; ct: string; tag: string }
export interface Bundle { bookId: Hex; epoch: number; day: string; root: Hex; dataHash: Hex; count: number; items: { tag: Hex; sealed: Sealed; payloadHash: Hex; proof: Hex[] }[] }
export interface DecryptedStatement { statement: unknown; proofOk: boolean; reason?: string }

const b64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const utf8 = (s: string) => new TextEncoder().encode(s);
const BOARD_ABI = parseAbi(["function roots(bytes32, uint64) view returns (bytes32 root, bytes32 dataHash, uint64 postedAt, uint32 leaves)"]);

/** Same value as sdk statementScalar: keccak256("statement/v1" || root || uint32 index). */
export function statementScalar(root: Hex, index: number): Hex {
  return keccak256(concat([toHex("statement/v1"), root, toHex(index, { size: 4 })]));
}

export async function openSealed(x: Sealed, scalar: Hex): Promise<unknown> {
  const epk = b64(x.epk); // SPKI DER: the raw X25519 key is the last 32 bytes
  const shared = x25519.getSharedSecret(hexToBytes(scalar), epk.slice(-32));
  const key = hkdf(sha256, shared, epk, utf8("agent-statement/v1"), 32);
  const k = await crypto.subtle.importKey("raw", key as BufferSource, "AES-GCM", false, ["decrypt"]);
  const ct = b64(x.ct), tag = b64(x.tag), ctTag = new Uint8Array(ct.length + tag.length);
  ctTag.set(ct); ctTag.set(tag, ct.length);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(x.iv) as BufferSource }, k, ctTag as BufferSource);
  return JSON.parse(new TextDecoder().decode(plain));
}

// The Merkle rules mirror sdk receipts.ts (keccak leaf, sorted-pair parents); checked against the chain root.
const sealedBytes = (x: Sealed): Hex => toHex(utf8(`${x.epk}.${x.iv}.${x.ct}.${x.tag}`));
export const payloadHash = (x: Sealed): Hex => keccak256(sealedBytes(x));
export function leafOf(bookId: Hex, epoch: number, tag: Hex, ph: Hex): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }, { type: "bytes32" }], [bookId, BigInt(epoch), tag, ph])));
}
export function verifyProof(root: Hex, lf: Hex, proof: Hex[]): boolean {
  let h = lf;
  for (const p of proof) h = keccak256(BigInt(h) < BigInt(p) ? concatHex([h, p]) : concatHex([p, h]));
  return h === root;
}

/** "daily": the statements book (one epoch per day). "weekly": the Plus weekly performance attestation, its own book
 *  (one epoch per week), served under /v1/weekly the same way and checked against its own root on chain. */
export type StatementBook = "daily" | "weekly";
const bookPath = (book: StatementBook) => (book === "weekly" ? "/v1/weekly" : "/v1");

export async function fetchBundle(epoch: number, book: StatementBook = "daily"): Promise<Bundle> {
  const r = await fetch(`${service("statements")}${bookPath(book)}/epochs/${epoch}/bundle`, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!r.ok) throw new Error(book === "weekly" ? "The statements service has no weekly attestation for that week." : "The statements service has no bundle for that day.");
  return (await r.json()) as Bundle;
}

export async function chainRoot(chainId: number, bookId: Hex, epoch: number): Promise<Hex | null> {
  const [root] = (await publicClient().readContract({ address: contractsFor(chainId).board, abi: BOARD_ABI, functionName: "roots", args: [bookId, BigInt(epoch)] })) as [Hex, Hex, bigint, number];
  return /^0x0+$/.test(root) ? null : root;
}

/** Spec B§7 "the holder downloads the blob bundle": what "Download JSON" saves for one day. The statement (when the
 *  chain root vouches for it), the sealed entry exactly as the statements service served it, the bundle it came from
 *  (its URL, book, root, dataHash and count) and the Merkle proof, so the file can be checked again without this app. */
export interface StatementFile {
  epoch: number; day: string; bundleUrl: string | null; bookId: Hex; root: Hex; dataHash: Hex; count: number;
  tag: Hex; sealed: Sealed; payloadHash: Hex; proof: Hex[]; proofOk: boolean; statement: unknown;
}

export async function loadStatements(m: Master, epoch: number, o: { chainId: number; bundle?: Bundle; book?: StatementBook }): Promise<{ statement: unknown; proofOk: boolean; day: string; file: StatementFile }> {
  const book = o.book ?? "daily";
  const b = o.bundle ?? (await fetchBundle(epoch, book));
  const secret = receiptSecretFor(m);
  const tag = keccak256(secret);
  const item = b.items.find((i) => i.tag === tag);
  if (!item) throw new Error(book === "weekly" ? "This account has no weekly attestation that week (it is part of Plus)." : "This account has no statement on that day.");
  const root = await chainRoot(o.chainId, b.bookId, epoch);
  const ph = payloadHash(item.sealed); // recomputed from the sealed bytes, never taken from the bundle
  const proofOk = root !== null && b.root === root && verifyProof(root, leafOf(b.bookId, epoch, tag, ph), item.proof);
  let bundleUrl: string | null = null;
  try { bundleUrl = `${service("statements")}${bookPath(book)}/epochs/${epoch}/bundle`; } catch { /* no service URL in this build */ }
  const file = (statement: unknown): StatementFile => ({ epoch, day: b.day, bundleUrl, bookId: b.bookId, root: b.root, dataHash: b.dataHash, count: b.count, tag, sealed: item.sealed, payloadHash: ph, proof: item.proof, proofOk, statement });
  if (!proofOk) return { statement: null, proofOk: false, day: b.day, file: file(null) }; // never show a statement the chain root does not vouch for
  const scalar = withRoot((r) => statementScalar(r, m.index));
  const statement = await openSealed(item.sealed, scalar);
  return { statement, proofOk, day: b.day, file: file(statement) };
}
export type { Address };

// Launch item A (2026-12-01): the opt-in. POST /v1/holders on the statements service tells the reporter this account's
// tag (keccak256 of the receipt secret: the secret itself never leaves this browser) and its statement PUBLIC key,
// signed by the account's master (EIP-191, the enclave's newcomer scheme). One registration serves the daily book
// and the Plus weekly one. Sent at most once per account per unlocked session.
export const HOLDERS_PATH = "/v1/holders";
const SPKI_X25519 = "302a300506032b656e032100"; // DER prefix of an X25519 SubjectPublicKeyInfo (as sdk statementKeyPair)
/** Same value as sdk statementKeyPair(root, index).publicKey: base64 SPKI DER. */
export function statementPublicKeyFor(m: Master): string {
  const pub = withRoot((root) => x25519.getPublicKey(hexToBytes(statementScalar(root, m.index))));
  const der = new Uint8Array([...hexToBytes(`0x${SPKI_X25519}`), ...pub]);
  return btoa(String.fromCharCode(...der));
}
const registered = new Set<string>();
subscribeSession(() => { if (!currentMasters().length) registered.clear(); }); // lock forgets it
export const _resetRegisteredForTests = () => registered.clear();
export const isRegisteredForStatements = (m: Master): boolean => registered.has(m.address.toLowerCase());

export async function registerForStatements(m: Master, now: () => number = Date.now): Promise<void> {
  const id = m.address.toLowerCase();
  if (registered.has(id)) return;
  const raw = JSON.stringify({ master: m.address, tag: keccak256(receiptSecretFor(m)), statementPublicKey: statementPublicKeyFor(m), label: `Account ${m.index + 1}`, venues: ["hl-tradexyz"] });
  const ts = now();
  const sig = await masterSigner(m).signMessage({ message: newcomerSignMessage("POST", HOLDERS_PATH, sha256Hex(raw), ts) });
  const r = await fetch(`${service("statements")}${HOLDERS_PATH}`, { method: "POST", body: raw, credentials: "omit", referrerPolicy: "no-referrer",
    headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig.toLowerCase() } });
  if (r.ok) { registered.add(id); return; }
  const code = ((await r.json().catch(() => ({}))) as { error?: string }).error;
  if (code === "not_seated") throw new Error("This account has no agent yet. Approve an agent for this account, then try again.");
  if (code === "rate_limited") throw new Error("Too many tries. Wait a minute and try again.");
  if (code === "stale_ts") throw new Error("This device's clock is off. Fix the time and try again.");
  throw new Error("The statements service did not accept the request. Try again later.");
}
