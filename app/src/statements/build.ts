// Seal one statement per holder, shuffle leaf order with crypto.randomInt (R2), build the sorted-pair tree that
// ReceiptBoard.verify() walks (R1), and hash the sealed bytes in bundle order (R6). An empty day posts one padding
// leaf so the epoch sequence never stalls (R5).
import { randomInt } from "node:crypto";
import { concat, keccak256, toHex } from "viem";
import { accountTag, buildTree, leaf, payloadHash, proof, seal, sealedBytes, type Statement } from "../../../sdk/src/receipts";
import type { EpochBundle, EpochItem, Hex, StatementV1 } from "./types";

export const emptyLeaf = (epoch: number): Hex => keccak256(concat([toHex("subrosa-empty"), toHex(BigInt(epoch), { size: 8 })]));

/** dataHash = keccak256 of the concatenated canonical sealed bytes, in bundle order (as sdk buildEpoch). */
export const bundleDataHash = (items: Pick<EpochItem, "sealed">[]): Hex => keccak256(items.length ? concat(items.map((i) => sealedBytes(i.sealed))) : "0x");

/** Fisher-Yates driven by crypto.randomInt only: no seed, nothing derived from account order or creation time. */
export function shuffle<T>(a: T[], rand: (max: number) => number = randomInt): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** `tag` (the account tag) or `secret` (its keccak preimage, Backend §7): exactly one. */
export interface SealInput { secret?: Hex; tag?: Hex; recipientPublicKey: string; statement: StatementV1 }

export function sealBundle(bookId: Hex, epoch: number, day: string, entries: SealInput[]): EpochBundle {
  if (!Number.isInteger(epoch) || epoch < 1) throw new Error("epoch must be >= 1");
  if (!entries.length) return { bookId, epoch, day, root: emptyLeaf(epoch), dataHash: bundleDataHash([]), count: 0, items: [] };
  const seen = new Set<string>();
  const rows = entries.map((e) => {
    if (e.statement.epoch !== epoch) throw new Error("statement epoch does not match");
    if ((e.tag === undefined) === (e.secret === undefined)) throw new Error("exactly one of tag or secret");
    const tag = e.tag ? (e.tag.toLowerCase() as Hex) : accountTag(e.secret!);
    if (seen.has(tag)) throw new Error("duplicate account tag");
    seen.add(tag);
    // seal() only JSON-serialises its input; the v1 statement is the richer shape the holder decrypts
    const sealed = seal(e.statement as unknown as Statement, e.recipientPublicKey);
    const ph = payloadHash(sealed);
    return { tag, sealed, payloadHash: ph, leaf: leaf(bookId, epoch, tag, ph) };
  });
  shuffle(rows);
  const tree = buildTree(rows.map((r) => r.leaf));
  const items: EpochItem[] = rows.map((r, i) => ({ tag: r.tag, sealed: r.sealed, payloadHash: r.payloadHash, proof: proof(tree, i) }));
  return { bookId, epoch, day, root: tree.root, dataHash: bundleDataHash(items), count: items.length, items };
}
