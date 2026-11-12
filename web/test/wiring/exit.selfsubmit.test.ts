// RC23 (r1-web_exit-05): self-submit waits for each receipt, signs the next step with the nonce after it, and shows a
// reverted or unconfirmed step as failed, never as done.
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyTypedData, type Address, type Hex } from "viem";
import { revokeTypedData, withdrawTypedData } from "../../../sdk/src/vault";
import { clear } from "../../src/wiring/session";
import { exitAll } from "../../src/wiring/exit";
import { collect, DEST, finals, world } from "./exit.test-helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); });
type W = Awaited<ReturnType<typeof world>>;

/** A chain whose factory nonce moves only when a transaction is mined, and which checks every signature against it. */
function mockChain(w: W, o: { revertWithdraw?: boolean; noReceipt?: boolean } = {}) {
  const nonce = new Map<string, bigint>();
  const pending: { hash: Hex; kind: string; args: Record<string, any>; sig: Hex }[] = [];
  const result = new Map<Hex, "success" | "reverted">();
  const ownerOf = (vault: Address) => Object.entries(w.vaults).find(([, vs]) => vs.includes(vault))![0] as Address;
  const mine = async (upTo: Hex) => {
    while (pending.length) {
      const t = pending.shift()!, owner = ownerOf(t.args.vault), n = nonce.get(owner) ?? 0n;
      const td = t.kind === "revoke" ? revokeTypedData(w.c.factory, 31337, t.args.vault, n, t.args.deadline) : withdrawTypedData(w.c.factory, 31337, t.args.vault, t.args.token, t.args.to, t.args.amount, n, t.args.deadline);
      const good = await verifyTypedData({ address: owner, ...(td as any), signature: t.sig }) && !(t.kind === "withdraw" && o.revertWithdraw);
      if (good) nonce.set(owner, n + 1n);
      result.set(t.hash, good ? "success" : "reverted");
      if (t.hash === upTo) break;
    }
  };
  let i = 0;
  const deps = w.deps({
    nonce: async (_c: number, owner: Address) => nonce.get(owner) ?? 0n, // the mined state only
    selfSend: async (_c: number, kind: "withdraw" | "revoke", args: Record<string, unknown>, sig: Hex) => { const hash = `0x${(++i).toString(16).padStart(64, "0")}` as Hex; pending.push({ hash, kind, args, sig }); return hash; },
    receipt: async (_c: number, hash: Hex) => { if (o.noReceipt) throw new Error("timed out"); await mine(hash); return result.get(hash)!; },
  });
  return { deps, flush: () => mine("0x" as Hex), result };
}

describe("RC23 exit.self-submit-receipts", () => {
  it("every step shown as done really succeeded on chain, and every withdrawal goes through", async () => {
    const w = await world();
    const chain = mockChain(w);
    const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, selfSubmit: true, deps: chain.deps })));
    await chain.flush();
    const onChain = steps.filter((s) => s.id.startsWith("revoke") || s.id.startsWith("withdraw"));
    expect(onChain.length).toBe(4);
    for (const s of onChain) {
      expect(s.status).toBe("ok");
      expect(chain.result.get(s.txHash!)).toBe("success");
    }
  });
  it("a reverted withdrawal is shown as failed, not done", async () => {
    const w = await world();
    const chain = mockChain(w, { revertWithdraw: true });
    const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, selfSubmit: true, deps: chain.deps })));
    await chain.flush();
    const wd = steps.filter((s) => s.id.startsWith("withdraw"));
    expect(wd.length).toBe(2);
    for (const s of wd) { expect(s.status).toBe("failed"); expect(s.detail).toMatch(/rejected/); }
  });
  it("a transaction with no receipt is not shown as done", async () => {
    const w = await world();
    const chain = mockChain(w, { noReceipt: true });
    const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, selfSubmit: true, deps: chain.deps })));
    const onChain = steps.filter((s) => s.id.startsWith("revoke") || s.id.startsWith("withdraw"));
    expect(onChain.length).toBeGreaterThan(0);
    expect(onChain.some((s) => s.status === "ok")).toBe(false);
  });
});
