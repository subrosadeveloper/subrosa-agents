// Claim 5 wiring: the statements service starts the Plus weekly attestation only when its own book is configured,
// and only holders whose plan in force is Plus are sealed in (fail closed on any read failure).
import { describe, expect, test } from "bun:test";
import { brand } from "../../../sdk/src/brands/active";
import { weeklyGate } from "../../src/enclave/subscription";
import { loadStatementsConfig, StatementsConfigError } from "../../src/statements/config";

const BASE = { STATEMENTS_RPC_URL: "http://127.0.0.1:8545", STATEMENTS_CHAIN_ID: "46630", STATEMENTS_BOOK_ID: `0x${"11".repeat(32)}`,
  STATEMENTS_BOOK_OPENED: "2026-11-01", STATEMENTS_DATA_DIR: "/tmp/x", STATEMENTS_SEALER: "dev", STATEMENTS_DATABASE_URL: "postgres://x" };
const WEEKLY = `0x${"22".repeat(32)}`;
const PAYER = "0x00000000000000000000000000000000000000aa";
const NOW = Date.UTC(2026, 11, 1);
const paid = (planId: number) => async () => ({ tag: "t", payments: [{ planId, paidUntil: Math.floor(NOW / 1000) + 86_400, payer: PAYER }] });

describe("claim 5: weekly attestation wiring", () => {
  test("config: weekly is off when unset, on with its own book id and opened day", () => {
    expect(loadStatementsConfig(BASE).STATEMENTS_WEEKLY_BOOK_ID).toBeUndefined();
    const c = loadStatementsConfig({ ...BASE, STATEMENTS_WEEKLY_BOOK_ID: WEEKLY, STATEMENTS_WEEKLY_BOOK_OPENED: "2026-11-30" });
    expect(c.STATEMENTS_WEEKLY_BOOK_ID).toBe(WEEKLY);
  });
  test("config: a weekly book id without its day, a bad id, or the daily book reused is refused", () => {
    expect(() => loadStatementsConfig({ ...BASE, STATEMENTS_WEEKLY_BOOK_ID: WEEKLY })).toThrow(StatementsConfigError);
    expect(() => loadStatementsConfig({ ...BASE, STATEMENTS_WEEKLY_BOOK_OPENED: "2026-11-30" })).toThrow(StatementsConfigError);
    expect(() => loadStatementsConfig({ ...BASE, STATEMENTS_WEEKLY_BOOK_ID: "0x12", STATEMENTS_WEEKLY_BOOK_OPENED: "2026-11-30" })).toThrow(StatementsConfigError);
    expect(() => loadStatementsConfig({ ...BASE, STATEMENTS_WEEKLY_BOOK_ID: BASE.STATEMENTS_BOOK_ID, STATEMENTS_WEEKLY_BOOK_OPENED: "2026-11-30" })).toThrow("its own book");
  });
  test("Plus check: Plus in force is in; Solo, no claim, an expired plan or a read failure is out", async () => {
    const m = "0x00000000000000000000000000000000000000bb";
    expect(await weeklyGate(brand.plans, paid(2))(m, NOW)).toBe(true);
    expect(await weeklyGate(brand.plans, paid(1))(m, NOW)).toBe(false);
    expect(await weeklyGate(brand.plans, async () => null)(m, NOW)).toBe(false);
    expect(await weeklyGate(brand.plans, paid(2))(m, NOW + 2 * 86_400_000)).toBe(false);
    expect(await weeklyGate(brand.plans, async () => { throw new Error("rpc down"); })(m, NOW)).toBe(false);
  });
  test("Plus check: a payment sent from the master itself does not count (Backend §9)", async () => {
    expect(await weeklyGate(brand.plans, paid(2))(PAYER, NOW)).toBe(false);
  });
});
