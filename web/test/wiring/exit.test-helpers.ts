import { vi } from "vitest";
import type { Address, Hex } from "viem";
import type { ExitDeps, ExitStep } from "../../src/wiring/exit";
import { currentMasters, derive } from "../../src/wiring/session";
import { contractsFor, tokensFor } from "../../src/wiring/contracts";
import { setup } from "./helpers";

export const DEST = "0x00000000000000000000000000000000000dead1" as Address;
export async function world(chainId = 31337) {
  const f = setup(chainId);
  await derive();
  const ms = [...currentMasters()].slice(0, 2);
  const c = contractsFor(chainId === 1 ? 31337 : chainId);
  const tokens = tokensFor(chainId === 1 ? 31337 : chainId);
  const vaults: Record<string, Address[]> = Object.fromEntries(ms.map((m, i) => [m.address, [`0x${(i + 1).toString(16).padStart(40, "a")}` as Address]]));
  const log: string[] = [];
  const deps = (over: Partial<ExitDeps> & Record<string, unknown> = {}): Partial<ExitDeps> => ({
    vaultsOf: async (_c, o) => vaults[o] ?? [],
    balance: async (t) => (t === c.usdc ? 5_000_000n : 0n),
    nonce: async () => 0n,
    relay: vi.fn(async (kind) => { log.push(`relay:${kind}`); return { ok: true, id: "0x1", state: "mined" as const, txHash: ("0x" + "11".repeat(32)) as Hex }; }),
    track: async () => ({ ok: true }),
    selfSend: vi.fn(async (_c, kind) => { log.push(`self:${kind}`); return ("0x" + "22".repeat(32)) as Hex; }),
    receipt: async () => "success" as const,
    reduceOnly: async () => { log.push("reduce"); },
    seat: () => "unknown" as const,
    vaultAgent: async () => ({ agent: "0x00000000000000000000000000000000000a9e17" as Address, hlAccount: "0x0000000000000000000000000000000000000000" as Address }),
    hlState: async (_m, dex) => (dex ? { withdrawable: "0.0", accountValue: "0.0" } : { withdrawable: "12.5", accountValue: "12.5" }),
    hlSendAsset: async (_m, dex) => { log.push(`hlsend:${dex}`); },
    hlWithdraw: async () => { log.push("hl"); },
    hlDexes: async () => ["xyz", "mkts"],
    hlCollateral: async () => 0,
    hlSpot: async () => [],
    hlToPerp: async () => { log.push("hltoperp"); },
    hlAgents: async () => [],
    hlRevokeAgent: async () => { log.push("hlrevoke"); },
    vaultHype: async () => 0n,
    nowMs: () => 1_800_000_000_000,
    ...over,
  });
  return { f, ms, c, tokens, vaults, log, deps };
}
export async function collect(g: AsyncGenerator<ExitStep>): Promise<ExitStep[]> {
  const out: ExitStep[] = [];
  for await (const s of g) out.push(s);
  return out;
}
export const finals = (steps: ExitStep[]) => steps.filter((s) => s.status !== "running");
