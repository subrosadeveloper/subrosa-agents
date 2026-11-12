// Private statements. Each epoch the enclave builds one statement per account, encrypts it to that account's
// own X25519 key, and posts ONE Merkle root on Robinhood Chain (ReceiptBoard). A holder decrypts theirs and
// proves inclusion; outsiders see a root and a count, nothing else. Matches ReceiptBoard.sol byte for byte.
import { encodeAbiParameters, keccak256, concat, type Hex } from "viem";
import { createCipheriv, createDecipheriv, createPublicKey, createPrivateKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from "node:crypto";

export interface Statement {
  epoch: number;
  account: string; //              label known only to the holder
  navUsd: number;
  pnlUsd: number;
  positions: { venue: string; market: string; notionalUsd: number }[];
  fills: { venue: string; market: string; side: "buy" | "sell"; usd: number; px: number; atMs: number }[];
}

export interface Sealed { epk: string; iv: string; ct: string; tag: string } // base64

const b64 = (b: Buffer) => b.toString("base64");
const ub64 = (s: string) => Buffer.from(s, "base64");

export function newRecipientKey() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: b64(publicKey.export({ type: "spki", format: "der" })),
    privateKey: b64(privateKey.export({ type: "pkcs8", format: "der" })),
  };
}

const pub = (s: string): KeyObject => createPublicKey({ key: ub64(s), format: "der", type: "spki" });
const priv = (s: string): KeyObject => createPrivateKey({ key: ub64(s), format: "der", type: "pkcs8" });
const INFO = Buffer.from("agent-statement/v1");

function kdf(shared: Buffer, epk: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", shared, epk, INFO, 32));
}

/** ECIES: ephemeral X25519 + HKDF-SHA256 + AES-256-GCM. A fresh ephemeral key per statement. */
export function seal(s: Statement, recipientPublicKey: string): Sealed {
  const e = generateKeyPairSync("x25519");
  const epk = e.publicKey.export({ type: "spki", format: "der" });
  const key = kdf(diffieHellman({ privateKey: e.privateKey, publicKey: pub(recipientPublicKey) }), epk);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(JSON.stringify(s), "utf8"), c.final()]);
  return { epk: b64(epk), iv: b64(iv), ct: b64(ct), tag: b64(c.getAuthTag()) };
}

export function open(x: Sealed, recipientPrivateKey: string): Statement {
  const epk = ub64(x.epk);
  const key = kdf(diffieHellman({ privateKey: priv(recipientPrivateKey), publicKey: createPublicKey({ key: epk, format: "der", type: "spki" }) }), epk);
  const tag = ub64(x.tag);
  // a GCM tag shorter than 16 bytes makes forgery far cheaper: accept only the full tag
  if (tag.length !== 16) throw new Error("statement tag must be 16 bytes");
  const d = createDecipheriv("aes-256-gcm", key, ub64(x.iv), { authTagLength: 16 });
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(ub64(x.ct)), d.final()]).toString("utf8"));
}

/** Canonical bytes of a sealed statement (what payloadHash commits to). */
export const sealedBytes = (x: Sealed): Hex => `0x${Buffer.from(`${x.epk}.${x.iv}.${x.ct}.${x.tag}`, "utf8").toString("hex")}`;
export const payloadHash = (x: Sealed): Hex => keccak256(sealedBytes(x));
/** accountTag = keccak256(secret). The secret never leaves the holder and the enclave. */
export const accountTag = (secret: Hex): Hex => keccak256(secret);

export function leaf(bookId: Hex, epoch: number | bigint, tag: Hex, ph: Hex): Hex {
  const inner = keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }, { type: "bytes32" }], [bookId, BigInt(epoch), tag, ph]));
  return keccak256(inner);
}

const pair = (a: Hex, b: Hex): Hex => {
  const [x, y] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  return keccak256(concat([x, y]));
};

export interface Tree { root: Hex; layers: Hex[][] }

/** Sorted-pair tree; an odd node is carried up unchanged. Leaves are kept in the given (shuffled) order. */
export function buildTree(leaves: Hex[]): Tree {
  if (!leaves.length) throw new Error("empty");
  const layers: Hex[][] = [leaves.slice()];
  while (layers[layers.length - 1].length > 1) {
    const cur = layers[layers.length - 1], nxt: Hex[] = [];
    for (let i = 0; i < cur.length; i += 2) nxt.push(i + 1 < cur.length ? pair(cur[i], cur[i + 1]) : cur[i]);
    layers.push(nxt);
  }
  return { root: layers[layers.length - 1][0], layers };
}

export function proof(t: Tree, index: number): Hex[] {
  const p: Hex[] = [];
  for (let l = 0; l < t.layers.length - 1; l++) {
    const layer = t.layers[l], sib = index ^ 1;
    if (sib < layer.length) p.push(layer[sib]);
    index >>= 1;
  }
  return p;
}

export function verify(root: Hex, lf: Hex, p: Hex[]): boolean {
  return p.reduce((h, s) => pair(h, s), lf) === root;
}

/** One epoch: seal each statement to its holder, shuffle leaf order (no positional linkage), build the tree. */
export function buildEpoch(bookId: Hex, epoch: number, entries: { secret: Hex; recipientPublicKey: string; statement: Statement }[], shuffleSeed: () => number) {
  const sealed = entries.map((e) => {
    const s = seal(e.statement, e.recipientPublicKey);
    const tag = accountTag(e.secret), ph = payloadHash(s);
    return { tag, sealed: s, payloadHash: ph, leaf: leaf(bookId, epoch, tag, ph) };
  });
  for (let i = sealed.length - 1; i > 0; i--) { const j = Math.floor(shuffleSeed() * (i + 1)); [sealed[i], sealed[j]] = [sealed[j], sealed[i]]; }
  const tree = buildTree(sealed.map((x) => x.leaf));
  const dataHash = keccak256(concat(sealed.map((x) => sealedBytes(x.sealed))));
  return { root: tree.root, dataHash, count: sealed.length, items: sealed.map((x, i) => ({ ...x, proof: proof(tree, i) })) };
}
