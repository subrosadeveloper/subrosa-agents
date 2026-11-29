// Offline signer for the exit scripts. Runs on the user's machine only and makes no network call.
// stdin line 1: the wallet's signature of DERIVE_MESSAGE (never an argument, never stored).
// stdin line 2: one JSON request. stdout: one JSON answer holding public values only (addresses, signatures of
// typed data, signed raw transactions). Master keys exist only inside this process, for the length of one request.
// Derivation and typed data come from the sdk itself, so this cannot drift from what the website signs.
import { rootFromSignature, deriveMaster, DERIVE_MESSAGE } from "../../../sdk/src/derive";
import { withdrawTypedData, revokeTypedData } from "../../../sdk/src/vault";
import { hyperCoreToEvmTypedData, withdraw3TypedData } from "../../../sdk/src/venues/hyperliquid";
import { sendAssetTypedData, usdClassTransferTypedData } from "../../../web/src/wiring/exit-hl";
import { brand } from "../../../sdk/src/brands/active";
import { privateKeyToAccount } from "../../../sdk/node_modules/viem/accounts/index";

type Hex = `0x${string}`;
/** A 65-byte signature as r, s and v (27 or 28), the shape Hyperliquid's /exchange takes. */
function splitSig(sig: Hex): { r: Hex; s: Hex; v: Hex } {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error("signature must be 65 bytes");
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: `0x${v.toString(16)}` };
}
const fail = (code: string): never => { process.stdout.write(JSON.stringify({ error: code }) + "\n"); process.exit(2); };
const isAddr = (s: unknown): s is Hex => typeof s === "string" && /^0x[0-9a-fA-F]{40}$/.test(s);
const big = (v: unknown, what: string): bigint => {
  if (typeof v !== "string" || !/^\d{1,78}$/.test(v)) fail(`bad_${what}`);
  return BigInt(v as string);
};
const idx = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 0xffffffff) fail("bad_index");
  return v as number;
};

async function main() {
  const input = await new Response(Bun.stdin.stream()).text();
  const nl = input.indexOf("\n");
  if (nl < 0) fail("no_request");
  const sig = input.slice(0, nl).trim();
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) fail("bad_derive_signature");
  let req: any;
  try { req = JSON.parse(input.slice(nl + 1)); } catch { fail("bad_json"); }
  const root = rootFromSignature(sig as Hex);
  const account = (i: number, expect?: unknown) => {
    const m = deriveMaster(root, idx(i));
    const a = privateKeyToAccount(m.privateKey as Hex);
    if (expect !== undefined && (!isAddr(expect) || expect.toLowerCase() !== a.address.toLowerCase())) fail("master_mismatch");
    return a;
  };
  const out = (o: unknown) => process.stdout.write(JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");

  switch (req?.op) {
    case "message": return out({ message: DERIVE_MESSAGE(brand.name) });
    case "addr": {
      if (!Array.isArray(req.indexes) || req.indexes.length === 0 || req.indexes.length > 64) fail("bad_indexes");
      return out({ addresses: req.indexes.map((i: unknown) => account(idx(i)).address) });
    }
    case "withdraw": case "revoke": {
      const p = req.params ?? {};
      if (!isAddr(p.factory) || !isAddr(p.vault)) fail("bad_address");
      const chainId = idx(p.chainId);
      const a = account(req.index, req.expect);
      const td = req.op === "withdraw"
        ? (() => { if (!isAddr(p.token) || !isAddr(p.to)) fail("bad_address");
            return withdrawTypedData(p.factory, chainId, p.vault, p.token, p.to, big(p.amount, "amount"), big(p.nonce, "nonce"), big(p.deadline, "deadline")); })()
        : revokeTypedData(p.factory, chainId, p.vault, big(p.nonce, "nonce"), big(p.deadline, "deadline"));
      return out({ signer: a.address, signature: await a.signTypedData(td as any) });
    }
    case "hl": {
      const p = req.params ?? {};
      if (!isAddr(p.destination) || typeof p.amount !== "string") fail("bad_args");
      const { action, typedData } = withdraw3TypedData({ destination: p.destination, amountUsd: p.amount, time: Number(big(p.time, "time")), mainnet: p.mainnet === true });
      const a = account(req.index, req.expect);
      const s = splitSig(await a.signTypedData(typedData as any));
      return out({ signer: a.address, body: { action, nonce: action.time, signature: { r: s.r, s: s.s, v: parseInt(s.v, 16) } } });
    }
    case "hlsend": {
      // ER-1: move USDC between the master's own Hyperliquid dexes (xyz -> main) before withdraw3. Signed by the
      // master; the destination is always the master itself (there is no destination field to pass in).
      const p = req.params ?? {};
      if (typeof p.sourceDex !== "string" || typeof p.destinationDex !== "string" || typeof p.amount !== "string") fail("bad_args");
      const a = account(req.index, req.expect);
      let built: ReturnType<typeof sendAssetTypedData>;
      try { built = sendAssetTypedData({ master: a.address, sourceDex: p.sourceDex, destinationDex: p.destinationDex, amountUsd: p.amount, time: Number(big(p.time, "time")), mainnet: p.mainnet === true }); }
      catch { return fail("bad_args"); }
      const s = splitSig(await a.signTypedData(built.typedData as any));
      return out({ signer: a.address, body: { action: built.action, nonce: built.action.nonce, signature: { r: s.r, s: s.s, v: parseInt(s.v, 16) } } });
    }
    case "hlevm": {
      // Row 79 (Backend B:220): HyperCore -> the master's own HyperEVM address. A sendAsset of USDC to the USDC system
      // address, credited on HyperEVM to the sender (the master). No destination field: it can only pay the master.
      const p = req.params ?? {};
      if (typeof p.sourceDex !== "string" || typeof p.amount !== "string") fail("bad_args");
      const a = account(req.index, req.expect);
      let built: ReturnType<typeof hyperCoreToEvmTypedData>;
      try { built = hyperCoreToEvmTypedData({ sourceDex: p.sourceDex, amountUsd: p.amount, nonce: Number(big(p.time, "time")), mainnet: p.mainnet === true }); }
      catch { return fail("bad_args"); }
      const s = splitSig(await a.signTypedData(built.typedData as any));
      return out({ signer: a.address, body: { action: built.action, nonce: built.action.nonce, signature: { r: s.r, s: s.s, v: parseInt(s.v, 16) } } });
    }
    case "hlclass": {
      // P-I-01: move USDC from the master's own HyperCore spot balance to its own perp balance (toPerp is fixed true;
      // there is no destination: it never leaves the account). Signed by the master, never an agent key.
      const p = req.params ?? {};
      if (typeof p.amount !== "string") fail("bad_args");
      const a = account(req.index, req.expect);
      let built: ReturnType<typeof usdClassTransferTypedData>;
      try { built = usdClassTransferTypedData({ amountUsd: p.amount, time: Number(big(p.time, "time")), mainnet: p.mainnet === true }); }
      catch { return fail("bad_args"); }
      const s = splitSig(await a.signTypedData(built.typedData as any));
      return out({ signer: a.address, body: { action: built.action, nonce: built.action.nonce, signature: { r: s.r, s: s.s, v: parseInt(s.v, 16) } } });
    }
    case "tx": {
      // A plain legacy (EIP-155) transaction from the master itself: used for direct withdraw/revoke and the
      // final sweep of the master's own balance. Only the caller's fields, nothing added.
      const t = req.tx ?? {};
      if (!isAddr(t.to) || typeof t.data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(t.data)) fail("bad_tx");
      const a = account(req.index, req.expect);
      const raw = await a.signTransaction({ type: "legacy", chainId: idx(t.chainId), to: t.to, data: t.data as Hex, value: big(t.value ?? "0", "value"),
        nonce: Number(big(t.nonce, "nonce")), gas: big(t.gas, "gas"), gasPrice: big(t.gasPrice, "gasPrice") });
      return out({ signer: a.address, raw });
    }
    default: fail("bad_op");
  }
}
main().catch(() => fail("internal"));
