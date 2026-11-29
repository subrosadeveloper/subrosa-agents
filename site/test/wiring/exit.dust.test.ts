// DR-1 (delta review 2026-11-28): a too-small withdrawal in one vault is refused by the relayer for that step only
// (code "dust"). It must never make the exit treat the relayer as down: every later vault's real withdrawal is
// still relayed, and the dust step itself is shown plainly with "send it myself".
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { exitAll } from "../../src/wiring/exit";
import { clear } from "../../src/wiring/session";
import { describeCode } from "../../src/wiring/relayer";
import { DEST, collect, finals, world } from "./exit.test-helpers";

afterEach(() => { vi.restoreAllMocks(); clear(); });

async function run(firstVaultUsdc: bigint) {
  const w = await world();
  const v1 = w.vaults[w.ms[0].address][0], v2 = w.vaults[w.ms[1].address][0];
  const relayed: string[] = [];
  const deps = w.deps({
    balance: async (t: Address, v: Address) => (t !== w.c.usdc ? 0n : v === v1 ? firstVaultUsdc : 5_000_000n),
    relay: vi.fn(async (kind: string, args: Record<string, unknown>) => {
      relayed.push(`${kind}:${String(args.vault)}`);
      if (kind === "withdraw" && (args.amount as bigint) * 100n < 10n ** 6n) // the relayer's ER-2 dust rule
        return { ok: false, code: "dust", message: describeCode("dust"), selfSubmit: true };
      return { ok: true, id: "0x1", state: "mined", txHash: ("0x" + "11".repeat(32)) as Hex };
    }),
  });
  const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps })));
  return { relayed, s1: steps.find((s) => s.id.startsWith(`withdraw:${v1}`)), s2: steps.find((s) => s.id.startsWith(`withdraw:${v2}`))!, v2 };
}

describe("dust in an earlier vault never changes how later vaults are handled", () => {
  it("control: first vault empty, the second vault's withdraw is relayed", async () => {
    const r = await run(0n);
    expect(r.relayed.filter((x) => x === `withdraw:${r.v2}`)).toHaveLength(1);
    expect(r.s2.status).toBe("ok");
  });
  it("0.001 USDC dust in the first vault: the second vault's withdraw is still relayed", async () => {
    const r = await run(1_000n);
    expect(r.relayed.filter((x) => x === `withdraw:${r.v2}`)).toHaveLength(1);
    expect(r.s2.status).toBe("ok");
    // the dust step is shown plainly and can still be sent by the user
    expect(r.s1).toBeDefined();
    expect(r.s1!.status).toBe("failed");
    expect(r.s1!.canSelfSubmit).toBe(true);
    expect(r.s1!.detail).toMatch(/too small/i);
  });
});
