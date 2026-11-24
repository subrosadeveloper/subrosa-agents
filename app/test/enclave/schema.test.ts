// schema.ts: every master-route body becomes a closed struct or a 400, and nothing else gets through.
import { describe, expect, test } from "bun:test";
import { parseBody, ROUTES, TICKET_MAX_CHARS, type Route, type SchemaCtx } from "../../src/enclave/schema";

const ctx: SchemaCtx = { nowMs: Date.UTC(2026, 10, 16, 15, 0), network: "testnet" };
const CAP = 8 * 1024;
const J = (v: unknown) => JSON.stringify(v);
const SIG = `0x${"ab".repeat(65)}`;
const KEY = `0x${"0f".repeat(32)}`; // not-a-key: a fixed test value
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const err = (route: Route, raw: string, c: SchemaCtx = ctx) => { const r = parseBody(route, raw, c); return r.ok ? "ok" : `${r.status} ${r.error}`; };
const val = (route: Route, raw: string, c: SchemaCtx = ctx) => { const r = parseBody(route, raw, c); if (!r.ok) throw new Error(r.error); return r.value as unknown; };

/** Junk values of about 8 KB each: what a body-sized field can look like. */
const wide = (() => { const a: unknown[] = []; while (J(a).length < CAP - 200) a.push({}); return a; })();
const deep = JSON.parse("[".repeat(3_900) + "]".repeat(3_900));
const deepObj = JSON.parse('{"a":'.repeat(1_500) + "1" + "}".repeat(1_500));
const long = "x".repeat(CAP - 200);
const bigNum = Number("9".repeat(300));
const JUNK: [string, unknown][] = [["wide array", wide], ["deep array", deep], ["deep object", deepObj], ["long string", long], ["huge number", bigNum],
  ["null", null], ["object", {}], ["array", [1]], ["true", true], ["float", 1.5], ["negative", -1], ["numeric string", "1"]];

describe("body shape", () => {
  test("a body that is not one JSON object is a 400 on every route that takes a body", () => {
    for (const route of ROUTES) for (const raw of ["[]", "null", "1", '"x"', "{", "{}x", J(wide), J(deep), "true"]) expect(err(route, raw)).toBe("400 bad_body");
    for (const route of ["agents", "agents/active", "mandate"] as const) expect(err(route, "")).toBe("400 bad_body");
  });
  test("an unknown field is a 400 on every route, including prototype names", () => {
    const base: Record<Route, object> = { agents: { venue: "arcus" }, "agents/active": { ticket: "t", signature: SIG, reqKey: KEY }, mandate: { template: "quiet-dip", params: QD }, "reduce-only": { on: true }, "tg-link": {}, status: {} };
    for (const route of ROUTES) {
      if (route === "status") continue;
      for (const k of ["x", "__proto__", "constructor", "toString", "Venue", "venue "]) {
        const raw = `${J(base[route]).slice(0, -1)}${J(base[route]) === "{}" ? "" : ","}${J(k)}:1}`;
        expect(err(route, raw)).toBe("400 unknown_field");
      }
      expect(err(route, J({ ...base[route], junk: wide }))).toBe("400 unknown_field");
    }
  });
  test("status takes no body at all", () => {
    expect(val("status", "")).toEqual({});
    expect(err("status", "{}")).toBe("400 bad_body");
  });
  test("an unknown route is refused", () => { expect(err("nope" as Route, "{}")).toBe("400 bad_route"); });
});

describe("agents", () => {
  test("accepted shapes", () => {
    expect(val("agents", J({ venue: "hl-tradexyz" }))).toEqual({ venue: "hl-tradexyz" });
    expect(val("agents", J({ venue: "rhc-spot" }))).toEqual({ venue: "rhc-spot" });
    expect(val("agents", J({ venue: "arcus" }))).toEqual({ venue: "arcus", accountIndex: 1 });
    for (const i of [0, 1, 9]) expect(val("agents", J({ venue: "arcus", accountIndex: i }))).toEqual({ venue: "arcus", accountIndex: i });
  });
  test("venue: enum, and in the allowed list", () => {
    for (const [, v] of JUNK) expect(err("agents", J({ venue: v }))).toBe("400 bad_venue");
    for (const v of ["", "HL-TRADEXYZ", "arcus ", "hyperliquid"]) expect(err("agents", J({ venue: v }))).toBe("400 bad_venue");
    expect(err("agents", "{}")).toBe("400 bad_venue");
    expect(err("agents", J({ venue: "rhc-spot" }), { ...ctx, allowedVenues: ["hl-tradexyz", "arcus"] })).toBe("400 bad_venue");
  });
  test("accountIndex: an integer 0 to 9, arcus only; 8 KB of junk is a 400", () => {
    for (const [name, v] of JUNK) expect(`${name}: ${err("agents", J({ venue: "arcus", accountIndex: v }))}`).toBe(`${name}: 400 bad_account_index`);
    for (const v of [10, 255, 1e21, -0.5]) expect(err("agents", J({ venue: "arcus", accountIndex: v }))).toBe("400 bad_account_index");
    expect(err("agents", J({ venue: "hl-tradexyz", accountIndex: 1 }))).toBe("400 bad_account_index");
    expect(J({ venue: "arcus", accountIndex: wide }).length).toBeGreaterThan(CAP - 300);
  });
});

describe("agents/active", () => {
  const ok = { ticket: "abc.DEF_-9", signature: SIG, reqKey: KEY };
  test("accepted shape; reqKey comes back lowercase", () => {
    expect(val("agents/active", J({ ...ok, reqKey: KEY.toUpperCase().replace("0X", "0x") }))).toEqual(ok);
    expect(val("agents/active", J({ ...ok, ticket: "a".repeat(TICKET_MAX_CHARS) }))).toBeTruthy();
  });
  test("ticket: a short token", () => {
    for (const [, v] of JUNK) if (v !== "1") expect(err("agents/active", J({ ...ok, ticket: v }))).toBe("400 bad_ticket"); // "1" has a ticket's shape; its HMAC is the next check
    for (const v of ["", "a".repeat(TICKET_MAX_CHARS + 1), "a b", "a\n", "é"]) expect(err("agents/active", J({ ...ok, ticket: v }))).toBe("400 bad_ticket");
    expect(err("agents/active", J({ signature: SIG, reqKey: KEY }))).toBe("400 bad_ticket");
  });
  test("signature: 0x + 130 hex", () => {
    for (const [, v] of JUNK) expect(err("agents/active", J({ ...ok, signature: v }))).toBe("400 bad_signature");
    for (const v of [SIG.slice(2), `${SIG}0`, SIG.slice(0, -1), `0x${"zz".repeat(65)}`, `${SIG}\n`]) expect(err("agents/active", J({ ...ok, signature: v }))).toBe("400 bad_signature");
  });
  test("reqKey: 0x + 64 hex, not zero, required", () => {
    for (const [, v] of JUNK) expect(err("agents/active", J({ ...ok, reqKey: v }))).toBe("400 bad_req_key");
    for (const v of [`0x${"00".repeat(32)}`, KEY.slice(2), `${KEY}0`, `${KEY}\n`]) expect(err("agents/active", J({ ...ok, reqKey: v }))).toBe("400 bad_req_key");
    expect(err("agents/active", J({ ticket: "t", signature: SIG }))).toBe("400 bad_req_key");
  });
});

describe("reduce-only, tg-link", () => {
  test("on: a boolean, true when absent", () => {
    expect(val("reduce-only", "")).toEqual({ on: true });
    expect(val("reduce-only", "{}")).toEqual({ on: true });
    expect(val("reduce-only", J({ on: true }))).toEqual({ on: true });
    expect(val("reduce-only", J({ on: false }))).toEqual({ on: false });
    for (const [name, v] of JUNK) if (v !== true) expect(`${name}: ${err("reduce-only", J({ on: v }))}`).toBe(`${name}: 400 bad_on`);
    for (const v of [0, 1, "false", "true", ""]) expect(err("reduce-only", J({ on: v }))).toBe("400 bad_on");
  });
  test("tg-link takes an empty object or nothing", () => {
    expect(val("tg-link", "")).toEqual({});
    expect(val("tg-link", "{}")).toEqual({});
    expect(err("tg-link", J({ a: 1 }))).toBe("400 unknown_field");
  });
});

describe("mandate", () => {
  test("a good mandate is parsed into the struct the runner takes", () => {
    const v = val("mandate", J({ template: "quiet-dip", params: QD })) as { template: string; mandate: { hash: string; createdMs: number; network: string } };
    expect(v.template).toBe("quiet-dip");
    expect(v.mandate.hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(v.mandate.createdMs).toBe(ctx.nowMs);
    expect(v.mandate.network).toBe("testnet");
  });
  test("template: enum", () => {
    for (const [, v] of JUNK) expect(err("mandate", J({ template: v, params: QD }))).toBe("400 bad_template");
    expect(err("mandate", J({ params: QD }))).toBe("400 bad_template");
    expect(err("mandate", J({ template: "toString", params: QD }))).toBe("400 bad_template");
  });
  test("params: whatever parseMandate refuses is a 400 with a fixed reason, never an echo", () => {
    for (const [name, v] of JUNK) expect(`${name}: ${err("mandate", J({ template: "quiet-dip", params: v }))}`).toBe(`${name}: 400 bad_params`);
    for (const [, v] of JUNK) expect(err("mandate", J({ template: "quiet-dip", params: { ...QD, watchlist: v } }))).toBe("400 bad_params");
    const r = parseBody("mandate", J({ template: "quiet-dip", params: { ...QD, [long.slice(0, 4000)]: 1 } }), ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(J(r).length).toBeLessThan(100);
    expect(err("mandate", J({ template: "quiet-dip" }))).toBe("400 bad_params");
  });
});

test("no result is ever larger than a small constant, whatever the body", () => {
  for (const route of ROUTES) for (const [, v] of JUNK) for (const k of ["venue", "accountIndex", "ticket", "signature", "reqKey", "on", "template", "params", "zz"]) {
    const r = parseBody(route, J({ [k]: v }), ctx);
    if (!r.ok) expect(J(r).length).toBeLessThan(100);
  }
});
