// Review fix (Medium): on chain, CoreWriter nonces count per master (lastNonce[master]). The callback carries the
// master and the dedupe, its floor and the escrow totals key on (master, nonce): master B's nonce 1 is not a
// duplicate of master A's, and evicting A's old nonces never raises B's floor.
import { expect, test } from "bun:test";
import { CallbackDedupe, CoreWriterKeeper } from "../../src/venues/keeper";

test("regression (PoC nonce-collision): master B's first callback is handled after master A's", async () => {
  const got: string[] = [];
  const k = new CoreWriterKeeper((cb) => { got.push(`${cb.master}:${cb.nonce}`); });
  expect(await k.callback({ nonce: 1n, ok: true, paidWei: 250n, refundedWei: 750n, master: "A" })).toBe(true);
  expect(await k.callback({ nonce: 1n, ok: false, paidWei: 900n, refundedWei: 100n, master: "B" })).toBe(true);
  expect(got).toEqual(["A:1", "B:1"]);
  expect(k.escrow.paidWei).toBe(1150n);
  expect(k.escrowByMaster.get("a")).toEqual({ paidWei: 250n, refundedWei: 750n });
  expect(k.escrowByMaster.get("b")).toEqual({ paidWei: 900n, refundedWei: 100n });
});

test("control: one master, a true duplicate is refused once and totals count once; a rejected one is retried", async () => {
  const k = new CoreWriterKeeper(() => {});
  expect(await k.callback({ master: "A", nonce: 1n, ok: true, paidWei: 250n, refundedWei: 750n })).toBe(true);
  expect(await k.callback({ master: "a", nonce: 1n, ok: true, paidWei: 250n, refundedWei: 750n })).toBe(false); // same address, any case
  expect(await k.callback({ master: "A", nonce: 2n, ok: true, paidWei: 1n, refundedWei: 999n })).toBe(true);
  expect(k.escrow).toEqual({ paidWei: 251n, refundedWei: 1749n });
  await expect(k.callback({ master: "A", nonce: 3n, ok: true, paidWei: -1n })).rejects.toThrow("negative");
  expect(await k.callback({ master: "A", nonce: 3n, ok: true, paidWei: 5n })).toBe(true);
  await expect(k.callback({ master: "", nonce: 4n, ok: true })).rejects.toThrow("without master");
});

test("floor eviction is per master: A's old nonces leaving memory never drop B's lower nonces", async () => {
  const d = new CallbackDedupe(3);
  for (const n of [5n, 6n, 7n, 8n]) expect(await d.handle(n, () => {}, "A")).toBe(true); // evicts A:5 -> A's floor 5
  expect(await d.handle(5n, () => {}, "A")).toBe(false);
  expect(await d.handle(2n, () => {}, "B")).toBe(true); // B's nonce 2 is new
  expect(await d.handle(2n, () => {}, "B")).toBe(false);
});
