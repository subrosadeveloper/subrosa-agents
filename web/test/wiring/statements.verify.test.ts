// R4
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildEpoch } from "../../../sdk/src/receipts";
import { statementKeyPair, statementScalar as sdkScalar } from "../../../sdk/src/statementkey";
import { receiptSecret, rootFromSignature } from "../../../sdk/src/derive";
import { clear, derive, currentMasters, withRoot, receiptSecretFor } from "../../src/wiring/session";
import { loadStatements, statementScalar, type Bundle } from "../../src/wiring/statements";
import { _setClientForTests } from "../../src/wiring/factory";
import { contractsFor } from "../../src/wiring/contracts";
import { setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _setClientForTests(null); });
const BOOK = ("0x" + "b0".repeat(32)) as `0x${string}`;

async function world() {
  const f = setup();
  await derive();
  const root = rootFromSignature(f.lastSig()!);
  const m = currentMasters()[1];
  const others = [2, 3].map((i) => ({ secret: receiptSecret(root, i), recipientPublicKey: statementKeyPair(root, i).publicKey }));
  const mine = { secret: receiptSecret(root, 1), recipientPublicKey: statementKeyPair(root, 1).publicKey };
  const stmt = { day: "2026-11-10", note: "hello" } as never;
  const e = buildEpoch(BOOK, 7, [mine, ...others].map((x) => ({ ...x, statement: stmt })), () => 0.3);
  const bundle = { bookId: BOOK, epoch: 7, day: "2026-11-10", root: e.root, dataHash: "0x" + "00".repeat(32), count: 3, items: e.items } as unknown as Bundle;
  return { m, root, bundle, e };
}
const chainReturning = (root: string) => _setClientForTests({ readContract: async () => [root, "0x" + "00".repeat(32), 1n, 3] } as never);

describe("R4 statements", () => {
  it("the browser derivation of the statement key matches the sdk", async () => {
    const { root } = await world();
    expect(statementScalar(root, 1)).toBe(sdkScalar(root, 1));
    expect(withRoot((r) => statementScalar(r, 4))).toBe(sdkScalar(root, 4));
    expect(receiptSecretFor(currentMasters()[1])).toBe(receiptSecret(root, 1));
  });
  it("decrypts in the browser and the proof is checked against the root on chain", async () => {
    const { m, bundle, e } = await world();
    chainReturning(e.root);
    const r = await loadStatements(m, 7, { chainId: 31337, bundle });
    expect(r.proofOk).toBe(true);
    expect(r.statement).toEqual({ day: "2026-11-10", note: "hello" });
  });
  it("a server bundle with its own root does not pass when the chain root differs", async () => {
    const { m, bundle } = await world();
    chainReturning("0x" + "ee".repeat(32));
    const r = await loadStatements(m, 7, { chainId: 31337, bundle });
    expect(r.proofOk).toBe(false);
  });
  it("no root on chain means no proof", async () => {
    const { m, bundle } = await world();
    chainReturning("0x" + "00".repeat(32));
    expect((await loadStatements(m, 7, { chainId: 31337, bundle })).proofOk).toBe(false);
  });
  it("a tampered sealed payload fails the proof", async () => {
    const { m, bundle, e } = await world();
    chainReturning(e.root);
    // flip the IV's last character to a different one (replacing it with a fixed "A" was a no-op when it already was "A")
    const items = bundle.items.map((i) => ({ ...i, sealed: { ...i.sealed, iv: i.sealed.iv.replace(/.$/, (c: string) => (c === "A" ? "B" : "A")) } }));
    const r = await loadStatements(m, 7, { chainId: 31337, bundle: { ...bundle, items } });
    expect(r).toMatchObject({ statement: null, proofOk: false, day: "2026-11-10" }); expect(r.file.statement).toBeNull();
  });
  it("contracts are read for the board address", () => { expect(contractsFor(31337).board).toMatch(/^0x/); });
});
