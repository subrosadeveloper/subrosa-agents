// Holder verify CLI: `bun run verify-statement --epoch N --secret-file <path> --key-file <path> --rpc <url> [--bundle <file|url>]`
// Needs only the holder's wallet-derived secrets, the public bundle and a public RPC. (Alternatively --root-file and
// --index derive both secrets from the wallet root, as the web app does.) Prints: root on chain, leaf found, proof ok,
// dataHash ok, then the decrypted statement as JSON. The holder's secrets are read from files, never from argv or env.
import { readFileSync } from "node:fs";
import { createPublicClient, http, getAddress } from "viem";
import { accountTag, leaf, open, payloadHash, verify as verifyLocal } from "../../../sdk/src/receipts";
import { receiptSecret } from "../../../sdk/src/derive";
import { statementKeyPair } from "../../../sdk/src/statementkey";
import { loadDeployments } from "../../../sdk/src/deployments";
import { bundleDataHash } from "./build";
import { Board } from "./chain";
import type { EpochBundle, Hex } from "./types";

export interface VerifyArgs { epoch: number; secret: Hex; privateKey: string; rpc: string; bundle: string; board?: Hex; deploymentsDir?: string }
export interface VerifyResult { ok: boolean; lines: string[]; statement?: unknown }

const ZERO = `0x${"0".repeat(64)}`;

async function loadBundle(src: string): Promise<EpochBundle> {
  if (/^https?:\/\//.test(src)) {
    const r = await fetch(src);
    if (!r.ok) throw new Error(`bundle fetch failed: ${r.status}`);
    return (await r.json()) as EpochBundle;
  }
  return JSON.parse(readFileSync(src, "utf8"));
}

export async function verifyStatement(a: VerifyArgs): Promise<VerifyResult> {
  const lines: string[] = [];
  const fail = (l: string): VerifyResult => { lines.push(l); return { ok: false, lines }; };
  const client = createPublicClient({ transport: http(a.rpc) });
  const address = a.board ?? loadDeployments(await client.getChainId(), a.deploymentsDir).ReceiptBoard;
  if (!address) return fail("no ReceiptBoard deployment for this chain");
  const board = new Board(getAddress(address), client);
  const b = await loadBundle(a.bundle);
  const r = await board.root(b.bookId, a.epoch);
  if (r.root === ZERO) return fail(`no root: epoch ${a.epoch} is not on chain for book ${b.bookId}`);
  lines.push(`root on chain: ${r.root} (leaves ${r.leaves}, posted ${new Date(r.postedAt * 1000).toISOString()})`);
  if (b.epoch !== a.epoch || b.root !== r.root) return fail("bundle root does not match the root on chain");
  const tag = accountTag(a.secret);
  const item = b.items.find((x) => x.tag === tag);
  const dataOk = bundleDataHash(b.items) === r.dataHash;
  if (!item) return fail(dataOk ? "leaf not found: this secret has no statement in the epoch" : "dataHash mismatch");
  lines.push(`leaf found: tag ${tag}`);
  const ph = payloadHash(item.sealed); // recomputed from the sealed bytes, never taken from the bundle
  const local = verifyLocal(r.root, leaf(b.bookId, a.epoch, tag, ph), item.proof);
  const chain = await board.verify(b.bookId, a.epoch, tag, ph, item.proof);
  const proofOk = local && chain;
  lines.push(proofOk ? "proof ok (ReceiptBoard.verify on chain: true)" : `proof failed (local ${local}, on chain ${chain})`);
  lines.push(dataOk ? "dataHash ok" : "dataHash mismatch");
  if (!proofOk || !dataOk) return { ok: false, lines };
  let statement: unknown;
  try { statement = open(item.sealed, a.privateKey); } catch { return fail("cannot open: this key does not open the statement"); }
  lines.push(JSON.stringify(statement, null, 2));
  return { ok: true, lines, statement };
}

function args(argv: string[]): Record<string, string> {
  const o: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new Error(`unexpected argument ${argv[i]}`);
    o[argv[i].slice(2)] = argv[++i] ?? "";
  }
  return o;
}

export async function cli(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  let o: Record<string, string>;
  try { o = args(argv); } catch (e) { console.error((e as Error).message); return 64; }
  const epoch = Number(o.epoch);
  if (!Number.isInteger(epoch) || epoch < 1 || !o.rpc) { console.error("usage: verify-statement --epoch N --secret-file F --key-file F --rpc URL [--bundle FILE|URL] [--board 0x..]"); return 64; }
  let secret: Hex, privateKey: string;
  if (o["root-file"]) {
    const root = readFileSync(o["root-file"], "utf8").trim() as Hex, index = Number(o.index ?? 0);
    secret = receiptSecret(root, index); privateKey = statementKeyPair(root, index).privateKey;
  } else {
    if (!o["secret-file"] || !o["key-file"]) { console.error("need --secret-file and --key-file (or --root-file and --index)"); return 64; }
    secret = readFileSync(o["secret-file"], "utf8").trim() as Hex; privateKey = readFileSync(o["key-file"], "utf8").trim();
  }
  const bundle = o.bundle || (env.STATEMENTS_API_URL ? `${env.STATEMENTS_API_URL.replace(/\/$/, "")}/v1/epochs/${epoch}/bundle` : "");
  if (!bundle) { console.error("need --bundle (file or URL) or STATEMENTS_API_URL"); return 64; }
  try {
    const r = await verifyStatement({ epoch, secret, privateKey, rpc: o.rpc, bundle, board: o.board as Hex | undefined });
    for (const l of r.lines) console.log(l);
    return r.ok ? 0 : 1;
  } catch (e) { console.log(`error: ${(e as Error).message.split("\n")[0]}`); return 2; }
}

if (import.meta.main) cli(process.argv.slice(2)).then((c) => process.exit(c));
