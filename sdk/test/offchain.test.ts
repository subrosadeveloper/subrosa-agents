import { describe, it, expect } from "bun:test";
import { regime, arcusOpen } from "../src/calendar";
import { dispose, maxLeverageForBuffer, type BookState, type Intent } from "../src/policy";
import { plan } from "../src/exec";
import { rng } from "../src/rng";
import { seal, open, newRecipientKey, buildTree, proof, verify, leaf, buildEpoch, type Statement } from "../src/receipts";
import { rootFromSignature, deriveMaster, receiptSecret } from "../src/derive";
import { surfaceAllowed } from "../src/geofence";
import { approveAgent, assertFreshAgent } from "../src/venues/hyperliquid";
import { pickKeyIndex, allowedKeyIndex } from "../src/venues/lighter";
import { arcusScope } from "../src/venues/arcus";
import type { PolicyConfig } from "../src/policy";
import type { SliceConfig } from "../src/exec";
import { privateKeyToAccount } from "viem/accounts";
import { recoverTypedDataAddress, keccak256, toHex, type Hex } from "viem";

const Z = (s: string) => Date.parse(s);

describe("session clock (America/New_York, DST-aware)", () => {
  it.each([
    ["2026-11-09T15:00:00Z", "rth"], ["2026-11-09T14:00:00Z", "pre"], ["2026-11-09T21:30:00Z", "post"],
    ["2026-11-10T02:00:00Z", "overnight"], ["2026-11-10T08:30:00Z", "overnight"],
    ["2026-11-14T00:30:00Z", "post"], ["2026-11-14T01:30:00Z", "weekend"], ["2026-11-14T15:00:00Z", "weekend"],
    ["2026-11-16T00:30:00Z", "weekend"], ["2026-11-16T01:30:00Z", "overnight"],
    ["2026-11-26T15:00:00Z", "holiday"], ["2026-11-27T18:30:00Z", "post"],
    ["2026-07-15T13:45:00Z", "rth"], ["2026-07-15T13:15:00Z", "pre"],
    ["2026-10-30T13:45:00Z", "rth"], ["2026-11-02T14:45:00Z", "rth"], ["2026-11-02T14:15:00Z", "pre"],
  ])("%s -> %s", (t, r) => expect<string>(regime(Z(t))).toBe(r));
  it("Arcus hours are 04:00-20:00 ET on trading days", () => {
    expect(arcusOpen(Z("2026-11-09T09:30:00Z"))).toBe(true); //  04:30 ET
    expect(arcusOpen(Z("2026-11-10T02:00:00Z"))).toBe(false); // 21:00 ET
    expect(arcusOpen(Z("2026-11-14T15:00:00Z"))).toBe(false); // Saturday
  });
});

// fixture limits (independent of any brand config)
const POLICY: PolicyConfig = {
  regimes: {
    rth: { maxLeverage: 5, sizeMult: 1, allowNewRisk: true }, pre: { maxLeverage: 3, sizeMult: 0.5, allowNewRisk: true },
    post: { maxLeverage: 3, sizeMult: 0.5, allowNewRisk: true }, overnight: { maxLeverage: 2, sizeMult: 0.25, allowNewRisk: true },
    weekend: { maxLeverage: 2, sizeMult: 0.25, allowNewRisk: true }, holiday: { maxLeverage: 2, sizeMult: 0.25, allowNewRisk: false },
  },
  venues: ["hl-tradexyz", "arcus", "rhc-spot", "lighter-rh"], markets: ["NVDA", "SPX"],
  minOrderUsd: 10, maxOrderUsd: 2_500, maxGrossUsd: 25_000, maxMarketUsd: 10_000, dayCapUsd: 10_000,
  minLiqBufferPct: 0.25, drawdownKillPct: 0.2, maxOpenPositions: 6,
};
const SLICE: Omit<SliceConfig, "seed" | "accounts"> = {
  slices: [6, 24], sizeJitter: 0.4, gapSec: [8, 120], minChildUsd: 250,
  venues: [{ id: "hl-tradexyz", weight: 0.55, maxUsd: 3_000_000 }, { id: "lighter-rh", weight: 0.3, maxUsd: 1_500_000 }, { id: "arcus", weight: 0.15, maxUsd: 750_000 }],
};

describe("policy: the agent proposes, code disposes", () => {
  const cfg = POLICY;
  const RTH = Z("2026-11-09T15:00:00Z"), SAT = Z("2026-11-14T15:00:00Z"), HOL = Z("2026-11-26T15:00:00Z");
  const book = (o: Partial<BookState> = {}): BookState => ({ equityUsd: 5_000, peakEquityUsd: 5_000, dayUsedUsd: 0, positions: {}, ...o });
  const intent = (o: Partial<Intent> = {}): Intent => ({ venue: "hl-tradexyz", market: "NVDA", side: "long", notionalUsd: 1_000, leverage: 3, reduceOnly: false, maintMarginFrac: 0.025, ...o });

  it("allows an in-policy order", () => {
    expect(dispose(intent(), book(), cfg, RTH)).toMatchObject({ action: "allow", notionalUsd: 1_000, leverage: 3, regime: "rth" });
  });
  it("is deterministic", () => {
    expect(dispose(intent({ notionalUsd: 9_999, leverage: 9 }), book(), cfg, SAT)).toEqual(dispose(intent({ notionalUsd: 9_999, leverage: 9 }), book(), cfg, SAT));
  });
  it("rejects venues and markets outside the mandate", () => {
    expect(dispose(intent({ market: "DOGE" }), book(), cfg, RTH).reasons).toContain("market_not_allowed");
    expect(dispose(intent({ venue: "lighter-rh" as any }), book(), { ...cfg, venues: ["hl-tradexyz"] }, RTH).action).toBe("reject");
  });
  it("shrinks size and leverage on weekends", () => {
    const d = dispose(intent({ notionalUsd: 2_500, leverage: 5 }), book(), cfg, SAT);
    expect(d).toMatchObject({ action: "clip", regime: "weekend", leverage: 2, notionalUsd: 625 });
  });
  it("blocks new risk on holidays but never blocks an exit", () => {
    expect(dispose(intent(), book(), cfg, HOL).reasons).toContain("no_new_risk_holiday");
    const exit = dispose(intent({ side: "short", reduceOnly: true, notionalUsd: 800 }), book({ positions: { NVDA: 500 } }), cfg, HOL);
    expect(exit).toMatchObject({ action: "clip", notionalUsd: 500 });
  });
  it("drawdown kill switch stops new risk, exits still pass", () => {
    const s = book({ equityUsd: 3_900, peakEquityUsd: 5_000, positions: { NVDA: 1_000 } });
    expect(dispose(intent(), s, cfg, RTH).reasons).toContain("drawdown_kill");
    expect(dispose(intent({ side: "short", reduceOnly: true }), s, cfg, RTH).action).toBe("allow");
  });
  it("keeps the liquidation buffer: leverage clipped to 1/(buffer+mm)", () => {
    expect(maxLeverageForBuffer(0.25, 0.05)).toBeCloseTo(3.333, 3);
    const d = dispose(intent({ leverage: 5, maintMarginFrac: 0.05 }), book(), cfg, RTH);
    expect(d.leverage).toBeCloseTo(3.33, 2);
    expect(d.reasons).toContain("leverage_clipped");
  });
  it("respects day cap, gross cap and available margin", () => {
    expect(dispose(intent({ notionalUsd: 2_000 }), book({ dayUsedUsd: 9_500 }), cfg, RTH).notionalUsd).toBe(500);
    expect(dispose(intent({ notionalUsd: 2_000, leverage: 1 }), book({ equityUsd: 300, peakEquityUsd: 300 }), cfg, RTH).notionalUsd).toBe(300);
    expect(dispose(intent(), book({ dayUsedUsd: 9_995 }), cfg, RTH).reasons).toContain("below_min_after_caps");
  });
  it("rejects a reduce-only on the wrong side", () => {
    expect(dispose(intent({ reduceOnly: true, side: "long" }), book({ positions: { NVDA: 500 } }), cfg, RTH).reasons).toContain("reduce_only_wrong_side");
  });
});

describe("execution slicer", () => {
  const cfg = { ...SLICE, seed: "sealed-seed", accounts: ["0xa1", "0xa2", "0xa3", "0xa4"] };
  it("conserves the parent to the cent and is reproducible", () => {
    const p = plan(123_456.78, cfg, 0);
    expect(Math.round(p.reduce((a, c) => a + c.usd, 0) * 100)).toBe(12_345_678);
    expect(plan(123_456.78, cfg, 0)).toEqual(p);
    expect(plan(123_456.78, { ...cfg, seed: "other" }, 0)).not.toEqual(p);
  });
  it("spreads across venues and accounts, never the same account twice in a row", () => {
    const p = plan(1_000_000, cfg, 0);
    expect(new Set(p.map((c) => c.venue)).size).toBeGreaterThan(1);
    for (let i = 1; i < p.length; i++) expect(p[i].account).not.toBe(p[i - 1].account);
    expect(p.every((c, i) => i === 0 || c.atMs >= p[i - 1].atMs)).toBe(true);
  });
  it("sizes are uneven (no fixed rhythm to fingerprint)", () => {
    const p = plan(500_000, cfg, 0);
    expect(new Set(p.map((c) => c.usd)).size).toBeGreaterThan(p.length / 2);
  });
  it("caps each account's share of a parent", () => {
    const p = plan(1_000_000, { ...cfg, maxAccountUsd: 300_000 }, 0);
    const by = new Map<string, number>();
    for (const c of p) by.set(c.account, (by.get(c.account) ?? 0) + c.usd);
    for (const v of by.values()) expect(v).toBeLessThanOrEqual(300_000);
    expect(Math.round([...by.values()].reduce((a, b) => a + b, 0))).toBe(1_000_000);
    expect(() => plan(1_300_000, { ...cfg, maxAccountUsd: 300_000 }, 0)).toThrow("account capacity");
  });
  it("honours venue capacity", () => {
    const p = plan(4_000_000, cfg, 0);
    const lr = p.filter((c) => c.venue === "lighter-rh").reduce((a, c) => a + c.usd, 0);
    expect(Math.round(lr * 100)).toBeLessThanOrEqual(150_000_000);
    expect(() => plan(6_000_000, cfg, 0)).toThrow("capacity");
  });
});

describe("private receipts", () => {
  const st = (n: number): Statement => ({ epoch: 1, account: `acct-${n}`, navUsd: 1000 + n, pnlUsd: n, positions: [{ venue: "hl-tradexyz", market: "NVDA", notionalUsd: 100 * n }], fills: [] });
  it("seals to the holder only and detects tampering", () => {
    const k = newRecipientKey(), other = newRecipientKey();
    const s = seal(st(1), k.publicKey);
    expect(open(s, k.privateKey)).toEqual(st(1));
    expect(() => open(s, other.privateKey)).toThrow();
    const bad = { ...s, ct: Buffer.from(Buffer.from(s.ct, "base64").map((b, i) => (i === 0 ? b ^ 1 : b))).toString("base64") };
    expect(() => open(bad, k.privateKey)).toThrow();
  });
  it("merkle proofs verify for every size 1..9, fail for others", () => {
    for (let n = 1; n <= 9; n++) {
      const L = Array.from({ length: n }, (_, i) => keccak256(toHex(`leaf${i}`)));
      const t = buildTree(L);
      L.forEach((l, i) => expect(verify(t.root, l, proof(t, i))).toBe(true));
      expect(verify(t.root, keccak256(toHex("x")), proof(t, 0))).toBe(false);
    }
  });
  it("one epoch: every holder decrypts and proves only their own entry", () => {
    const bookId = keccak256(toHex("book"));
    const holders = [0, 1, 2, 3, 4].map((i) => ({ key: newRecipientKey(), secret: keccak256(toHex(`s${i}`)) as Hex, statement: st(i) }));
    const ep = buildEpoch(bookId, 1, holders.map((h) => ({ secret: h.secret, recipientPublicKey: h.key.publicKey, statement: h.statement })), rng("shuffle"));
    expect(ep.count).toBe(5);
    for (const h of holders) {
      const mine = ep.items.find((x) => x.tag === keccak256(h.secret))!;
      expect(open(mine.sealed, h.key.privateKey)).toEqual(h.statement);
      expect(verify(ep.root, leaf(bookId, 1, mine.tag, mine.payloadHash), mine.proof)).toBe(true);
    }
  });
});

describe("fresh masters derived in the user's wallet", () => {
  it("deterministic, distinct, valid keys", async () => {
    const wallet = privateKeyToAccount(("0x" + "42".repeat(32)) as Hex);
    const sig = await wallet.signMessage({ message: "derive" });
    const root = rootFromSignature(sig);
    const m = [0, 1, 2, 3].map((i) => deriveMaster(root, i));
    expect(new Set(m.map((x) => x.address)).size).toBe(4);
    expect(deriveMaster(rootFromSignature(sig), 2)).toEqual(m[2]);
    expect(m.every((x) => x.address !== wallet.address)).toBe(true);
    expect(receiptSecret(root, 0)).not.toBe(receiptSecret(root, 1));
  });
});

describe("geofence", () => {
  it("closes restricted and unknown, opens others", () => {
    expect(surfaceAllowed("US")).toBe(false);
    expect(surfaceAllowed("ae")).toBe(false);
    expect(surfaceAllowed(undefined)).toBe(false);
    expect(surfaceAllowed("DE")).toBe(true);
  });
});

describe("venue key scoping", () => {
  it("Hyperliquid approveAgent: signed by master, expiry within 180 days", async () => {
    const master = privateKeyToAccount(("0x" + "11".repeat(32)) as Hex);
    const agent = privateKeyToAccount(("0x" + "22".repeat(32)) as Hex).address;
    const now = Z("2026-11-09T15:00:00Z");
    const { action, typedData } = approveAgent({ agentAddress: agent, agentName: "s1", validUntilMs: now + 30 * 86_400_000, nonce: now }, now);
    const sig = await master.signTypedData(typedData as any);
    expect(await recoverTypedDataAddress({ ...(typedData as any), signature: sig })).toBe(master.address);
    expect((action as { agentName?: string }).agentName).toBe(`s1 valid_until ${now + 30 * 86_400_000}`);
    expect(() => approveAgent({ agentAddress: agent, validUntilMs: now + 181 * 86_400_000, nonce: now }, now)).toThrow("180");
    const unnamed = approveAgent({ agentAddress: agent, nonce: now }, now);
    expect("agentName" in unnamed.action).toBe(false);
    expect(() => assertFreshAgent(agent, new Set([agent.toLowerCase()]))).toThrow();
  });
  it("Lighter RH: never a reserved key index", () => {
    expect(pickKeyIndex([])).toBe(4);
    expect(pickKeyIndex(Array.from({ length: 153 }, (_, i) => i + 4))).toBe(158);
    expect([0, 3, 157, 255].some(allowedKeyIndex)).toBe(false);
  });
  it("Arcus: one sub-account, bounded expiry", () => {
    expect(arcusScope(2, 30, 1_000)).toEqual({ subaccount: 2, validUntilSec: 1_000 + 30 * 86400 });
    expect(() => arcusScope(255, 30)).toThrow("never 255");
    expect(() => arcusScope(1, 90)).toThrow("within 30");
  });
});
