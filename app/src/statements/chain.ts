// ReceiptBoard reads and the reporter's post. Only a signer type-tagged "reporter" (todo 09 vault, path reporter/v1)
// can post; the tx is built here with a fixed target and selector, so the reporter key signs nothing else.
import { createPublicClient, encodeFunctionData, http, parseAbi, type PublicClient } from "viem";
import type { ReporterSigner } from "../enclave/vault";
import type { EpochBundle, Hex } from "./types";

export const RECEIPT_BOARD_ABI = parseAbi([
  "function books(bytes32) view returns (address admin, address reporter, bytes32 attestation, uint64 lastEpoch, uint64 rotationDelay)",
  "function pendingRotation(bytes32) view returns (address reporter, bytes32 attestation, uint64 eta)",
  "function roots(bytes32, uint64) view returns (bytes32 root, bytes32 dataHash, uint64 postedAt, uint32 leaves)",
  "function post(bytes32 id, uint64 epoch, bytes32 root, bytes32 dataHash, uint32 leaves)",
  "function verify(bytes32 id, uint64 epoch, bytes32 accountTag, bytes32 payloadHash, bytes32[] proof) view returns (bool)",
  "function openBook(bytes32 salt, address reporter, bytes32 attestation, uint64 rotationDelay) returns (bytes32 id)",
  "function bookId(address admin, bytes32 salt) pure returns (bytes32)",
  "function queueRotation(bytes32 id, address reporter, bytes32 attestation)",
]);

export class Board {
  readonly client: PublicClient;
  constructor(readonly address: Hex, rpcOrClient: string | PublicClient) {
    this.client = typeof rpcOrClient === "string" ? createPublicClient({ transport: http(rpcOrClient), pollingInterval: 1000 }) : rpcOrClient;
  }
  private read<T>(functionName: string, args: unknown[]): Promise<T> {
    return this.client.readContract({ address: this.address, abi: RECEIPT_BOARD_ABI, functionName: functionName as never, args: args as never }) as Promise<T>;
  }
  async book(id: Hex) {
    const [admin, reporter, attestation, lastEpoch, rotationDelay] = await this.read<[Hex, Hex, Hex, bigint, bigint]>("books", [id]);
    return { admin, reporter, attestation, lastEpoch: Number(lastEpoch), rotationDelay: Number(rotationDelay) };
  }
  async pending(id: Hex) {
    const [reporter, attestation, eta] = await this.read<[Hex, Hex, bigint]>("pendingRotation", [id]);
    return { reporter, attestation, eta: Number(eta) };
  }
  async root(id: Hex, epoch: number) {
    const [root, dataHash, postedAt, leaves] = await this.read<[Hex, Hex, bigint, number]>("roots", [id, BigInt(epoch)]);
    return { root, dataHash, postedAt: Number(postedAt), leaves: Number(leaves) };
  }
  verify(id: Hex, epoch: number, tag: Hex, ph: Hex, proof: Hex[]): Promise<boolean> {
    return this.read<boolean>("verify", [id, BigInt(epoch), tag, ph, proof]);
  }
}

export class ReporterRoleError extends Error {}

/** ReceiptBoard.post(id, epoch, root, dataHash, leaves) signed by the reporter; resolves to the mined tx hash. */
export async function postEpoch(b: EpochBundle, reporter: ReporterSigner, board: Board): Promise<Hex> {
  if ((reporter as { role?: unknown })?.role !== "reporter" || typeof reporter.signTransaction !== "function") throw new ReporterRoleError("only the reporter signer posts statements");
  const c = board.client;
  const data = encodeFunctionData({ abi: RECEIPT_BOARD_ABI, functionName: "post", args: [b.bookId, BigInt(b.epoch), b.root, b.dataHash, b.count] });
  const [chainId, nonce, fees, gas] = await Promise.all([
    c.getChainId(), c.getTransactionCount({ address: reporter.address, blockTag: "pending" }), c.estimateFeesPerGas(),
    c.estimateGas({ account: reporter.address, to: board.address, data }),
  ]);
  const raw = await reporter.signTransaction({ type: "eip1559", chainId, nonce, to: board.address, data, value: 0n,
    gas: (gas * 12n) / 10n, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
  const hash = await c.sendRawTransaction({ serializedTransaction: raw });
  const r = await c.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (r.status !== "success") throw new Error(`post reverted for epoch ${b.epoch}`);
  return hash;
}
