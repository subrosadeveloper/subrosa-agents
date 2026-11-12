// RC21 (r1-web_exit-03): vault discovery pages eth_getLogs from the factory deploy block in bounded chunks, with
// backoff, and never sends one 0..latest query. The public RPC refuses any address-filtered range over 10M blocks.
import { afterEach, describe, expect, it } from "vitest";
import type { Address, PublicClient } from "viem";
import * as factory from "../../src/wiring/factory";
const { _setClientForTests, vaultsOf } = factory;
import json from "../../src/generated/contracts.json";

const OWNER = "0x00000000000000000000000000000000000b0b01" as Address;
const VAULT = "0x00000000000000000000000000000000000a11ce" as Address;
const DEPLOY = BigInt((json as unknown as Record<string, { blocks: Record<string, number> }>)["31337"].blocks.AgentVaultFactory);

afterEach(() => { _setClientForTests(null); (factory as { _resetVaultScanForTests?: () => void })._resetVaultScanForTests?.(); });

/** A chain whose RPC refuses ranges above `cap` (like rpc.mainnet.chain.robinhood.com) and fails `flaky` calls with 429. */
function cappedRpc(o: { latest: bigint; cap: bigint; vaultAt: bigint; flaky?: number }) {
  const calls: { from: bigint; to: bigint }[] = [];
  let flaky = o.flaky ?? 0, latest = o.latest;
  const c = {
    getBlockNumber: async () => latest,
    getLogs: async (q: { fromBlock?: bigint; toBlock?: bigint | string; args?: { owner?: Address } }) => {
      const from = q.fromBlock ?? 0n, to = typeof q.toBlock === "bigint" ? q.toBlock : latest;
      calls.push({ from, to });
      if (flaky > 0) { flaky--; throw new Error("HTTP request failed. Status: 429"); }
      if (to - from + 1n > o.cap) throw new Error(`query spans ${to - from + 1n} blocks (${from} to ${to}), but only ${o.cap} are allowed for this request; narrow the block range`);
      return o.vaultAt >= from && o.vaultAt <= to && q.args?.owner === OWNER ? [{ args: { vault: VAULT, owner: OWNER } }] : [];
    },
  };
  return { client: c as unknown as PublicClient, calls, setLatest: (n: bigint) => { latest = n; } };
}

describe("RC21 vault-discovery.chunked", () => {
  it("finds a vault on a 112M-block chain whose RPC caps ranges at 10M", async () => {
    const r = cappedRpc({ latest: 112_226_275n, cap: 10_000_000n, vaultAt: 109_550_000n });
    _setClientForTests(r.client);
    expect(await vaultsOf(31337, OWNER)).toEqual([VAULT]);
    expect(r.calls.every((c) => c.to - c.from + 1n <= 10_000_000n)).toBe(true);
    expect(r.calls[0].from).toBe(DEPLOY); // starts at the factory's deploy block from the deployments file
    expect(r.calls.at(-1)!.to).toBe(112_226_275n);
  });
  it("narrows the window when the RPC cap is below the chunk size", async () => {
    const r = cappedRpc({ latest: 20_000_000n, cap: 1_000_000n, vaultAt: 19_999_999n });
    _setClientForTests(r.client);
    expect(await vaultsOf(31337, OWNER)).toEqual([VAULT]);
  });
  it("backs off and retries a rate-limited call", async () => {
    const r = cappedRpc({ latest: 3_000_000n, cap: 10_000_000n, vaultAt: 5n, flaky: 2 });
    _setClientForTests(r.client);
    expect(await vaultsOf(31337, OWNER)).toEqual([VAULT]);
  });
  it("a later lookup scans only the new blocks", async () => {
    const r = cappedRpc({ latest: 30_000_000n, cap: 10_000_000n, vaultAt: 7n });
    _setClientForTests(r.client);
    await vaultsOf(31337, OWNER);
    const first = r.calls.length;
    r.setLatest(30_000_100n);
    expect(await vaultsOf(31337, OWNER)).toEqual([VAULT]);
    expect(r.calls.slice(first)).toEqual([{ from: 30_000_001n, to: 30_000_100n }]);
  });
});
