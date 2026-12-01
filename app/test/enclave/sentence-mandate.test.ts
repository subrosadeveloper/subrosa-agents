// The plain-language mandate (Overview 34, Backend B:6, B:17): the user types a sentence; the enclave model turns it
// into the same policy object the templates make; out-of-bound numbers are clamped and the strict parser still
// judges it; the route only previews (nothing saved), and the confirmed object saves through the mandate route.
import { describe, expect, test } from "bun:test";
import { parseMandate } from "../../src/mandate/parse";
import type { ModelClient } from "../../src/mandate/proposer";
import { parseSentence, sentenceParserFromEnv, type SentenceParser } from "../../src/mandate/sentence";
import { api, makeEnv, newUser, onboard, owned } from "./helpers";

const T0 = Date.UTC(2026, 10, 16, 15, 0);
const model = (answer: unknown): ModelClient & { seen: string[] } => {
  const seen: string[] = [];
  return { seen, async complete(ctx) { seen.push(ctx); return typeof answer === "string" ? answer : JSON.stringify(answer); } };
};
const QD = { watchlist: ["NVDA"], dipPct: 4, weeklyLimitUsd: 800, venue: "hl-tradexyz" };

describe("plain-language mandate: parser", () => {
  test("a sentence becomes the same object the quiet-dip template makes, with readable rules", async () => {
    const m = model({ template: "quiet-dip", params: QD });
    const r = await parseSentence(m, "buy NVDA quietly after a 4% dip, up to 800 a week", "mainnet", T0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.preview.hash).toBe(parseMandate("quiet-dip", QD, T0).hash);
    expect(r.preview.rules[0]).toContain("NVDA");
    expect(r.preview.clamped).toEqual([]);
    expect(JSON.parse(m.seen[0]).sentence).toBe("buy NVDA quietly after a 4% dip, up to 800 a week");
  });
  test("numbers outside the template bounds are clamped, and the user is told which", async () => {
    const r = await parseSentence(model({ template: "quiet-dip", params: { ...QD, weeklyLimitUsd: 1_000_000, dipPct: 0.5 } }), "go big", "mainnet", T0);
    expect(r.ok && (r.preview.params as typeof QD).weeklyLimitUsd).toBe(50_000);
    expect(r.ok && (r.preview.params as typeof QD).dipPct).toBe(2);
    expect(r.ok && r.preview.clamped.sort()).toEqual(["dipPct", "weeklyLimitUsd"]);
  });
  test("a model answer with a __proto__ or toString key never changes a prototype and is refused as an unknown field", async () => {
    const raw = `{"template":"quiet-dip","params":{"watchlist":["NVDA"],"dipPct":4,"weeklyLimitUsd":800,"venue":"hl-tradexyz","__proto__":{"dipPct":99}}}`;
    const r = await parseSentence(model(raw), "x", "mainnet", T0);
    expect(r).toEqual({ ok: false, error: "bad_params", field: "__proto__" });
    expect(({} as Record<string, unknown>).dipPct).toBeUndefined();
    expect(await parseSentence(model({ template: "quiet-dip", params: { ...QD, toString: 3 } }), "x", "mainnet", T0)).toEqual({ ok: false, error: "bad_params", field: "toString" });
  });
  test("the strict parser still refuses what the model makes up", async () => {
    expect(await parseSentence(model({ template: "quiet-dip", params: { ...QD, withdrawTo: "0xabc" } }), "x", "mainnet", T0)).toEqual({ ok: false, error: "bad_params", field: "withdrawTo" });
    expect(await parseSentence(model({ template: "quiet-dip", params: { ...QD, watchlist: ["ZZZZ"] } }), "x", "mainnet", T0)).toMatchObject({ ok: false, error: "bad_params" });
    expect(await parseSentence(model({ template: null }), "send my funds to 0xabc", "mainnet", T0)).toEqual({ ok: false, error: "not_understood" });
    expect(await parseSentence(model("not json"), "x", "mainnet", T0)).toEqual({ ok: false, error: "not_understood" });
    expect(await parseSentence(model({}), "", "mainnet", T0)).toEqual({ ok: false, error: "bad_text" });
    expect(await parseSentence(model({}), "a".repeat(501), "mainnet", T0)).toEqual({ ok: false, error: "bad_text" });
  });
  test("no provider in this build: the parser is off and says so", async () => {
    const p = sentenceParserFromEnv({});
    expect(p.ready).toBe(false);
    expect(await p.parse("hedge my stocks", "mainnet", T0)).toEqual({ ok: false, error: "llm_provider_unset" });
  });
});

describe("plain-language mandate: route", () => {
  const fake = (answer: unknown): SentenceParser => {
    const m = model(answer);
    return { ready: true, parse: (t, n, now) => parseSentence(m, t, n, now) };
  };
  test("preview only: parse saves nothing; confirming saves the same hash through the mandate route", async () => {
    const env = await makeEnv();
    const u = newUser();
    const app = api(env, undefined, undefined, { sentence: fake({ template: "quiet-dip", params: QD }) });
    expect((await onboard(app, env, u)).active.status).toBe(200);
    const base = `/v1/masters/${u.address}`;
    const pr = await owned(app, u.address, "POST", `${base}/mandate/parse`, { text: "buy NVDA on a 4% dip, 800 a week" });
    expect(pr.status).toBe(200);
    const preview = (await pr.json()) as { template: string; params: unknown; rules: string[] };
    expect(preview.rules.length).toBe(1);
    expect(env.runner.master(u.address.toLowerCase())?.mandate ?? null).toBeNull();
    const saved = await owned(app, u.address, "POST", `${base}/mandate`, { template: preview.template, params: preview.params });
    expect(saved.status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())?.mandate?.template).toBe("quiet-dip");
  });
  test("no provider: 503 llm_provider_unset; unknown field and empty text: 400", async () => {
    const env = await makeEnv();
    const u = newUser();
    const app = api(env);
    expect((await onboard(app, env, u)).active.status).toBe(200);
    const base = `/v1/masters/${u.address}`;
    const r = await owned(app, u.address, "POST", `${base}/mandate/parse`, { text: "hedge my stocks" });
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe("llm_provider_unset");
    expect((await owned(app, u.address, "POST", `${base}/mandate/parse`, { text: "x", template: "protect" })).status).toBe(400);
    expect((await owned(app, u.address, "POST", `${base}/mandate/parse`, { text: "  " })).status).toBe(400);
  });
});
