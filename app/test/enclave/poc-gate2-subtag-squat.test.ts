// Regression for GATE2-M1 (release gate 2026-12-02, PoC docs/reports/pocs/gate2-m1-subtag-squat.test.ts). The
// subscription tag is public: the SubscriptionRouter's Paid event carries it as an indexed topic. On 6f325af6 the
// enclave sealed whatever tag a master named (agents ask / mandate body) with no proof that the caller knew the root
// the tag came from, so:
//  (a) a stranger named a paying Plus user's tag and got Plus custom mandates for free;
//  (b) strangers opened accounts under that tag and filled its sealed account set, so the paying user's next account
//      was refused plan_account_limit for good.
// The fix: the tag is a commitment. The device derives subSecret = keccak256("subscription-secret/v1" || root) and
// pays the router with tag = keccak256(subSecret); requests carry subSecret, the enclave computes the tag itself, and
// a bare subTag is refused. These tests assert the SAFE behaviour, so they FAIL on 6f325af6 and PASS after the fix.
import { describe, expect, test } from "bun:test";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { keccak256, toHex, type Hex } from "viem";
import { brand } from "../../../sdk/src/brands/active";
import { subscriptionSecret } from "../../../sdk/src/derive";
import { subscriptionTagOf, type Payment } from "../../../sdk/src/subscription";
import { chainClaimReader, planGate, sealedTagBook } from "../../src/enclave/subscription";
import { TEMPLATE_IDS } from "../../src/mandate/parse";
import { api, makeEnv, onboard, owned } from "./helpers";

const PAYER = "0x00000000000000000000000000000000000000a1"; // the victim's separate pay wallet (not a master)
const VICTIM_SECRET = subscriptionSecret(keccak256(toHex("victim root"))); // on the victim's device only
const VICTIM_TAG = subscriptionTagOf(VICTIM_SECRET); // public: read from the Paid(accountTag) topic
const SOLO_SECRET = subscriptionSecret(keccak256(toHex("stranger root"))); // a stranger who pays Solo for itself
const SOLO_TAG = subscriptionTagOf(SOLO_SECRET);
const until = Math.floor(Date.now() / 1000) + 400 * 86_400;
const plus: Payment = { planId: 2, paidUntil: until, payer: PAYER };
const solo: Payment = { planId: 1, paidUntil: until, payer: "0x00000000000000000000000000000000000000b2" };
const CUSTOM = { template: "custom", params: { rules: [{ template: "protect", params: { dropPct: 12, coverRatio: 0.4, stocks: ["TSLA"] } }] } };
const newUser = () => privateKeyToAccount(generatePrivateKey());
const randomSecret = (): Hex => generatePrivateKey();
const err = async (r: Response) => ((await r.clone().json()) as { error: string }).error;

async function setup() {
  const env = await makeEnv();
  const tags = sealedTagBook(env.sealer);
  const read = chainClaimReader(tags, async (tag) => (tag === VICTIM_TAG ? [plus] : tag === SOLO_TAG ? [solo] : []));
  const app = api(env, undefined, undefined, { plans: planGate(brand.plans, TEMPLATE_IDS, read, env.sealer), tags });
  return { env, app, tags };
}

describe("GATE2-M1: a public subscription tag grants nothing", () => {
  test("(a) a stranger who never paid cannot save a Plus custom mandate by naming the victim's public tag", async () => {
    const { env, app } = await setup();
    const stranger = newUser();
    const o = await onboard(app, env, stranger, "hl-tradexyz", undefined, { subTag: VICTIM_TAG });
    const r = await owned(app, stranger.address, "POST", `/v1/masters/${stranger.address}/mandate`, { ...CUSTOM, subTag: VICTIM_TAG });
    expect([o.active.status, r.status]).not.toEqual([200, 200]);
    expect(o.ask.status).toBe(400);
    expect(await err(o.ask)).toBe("sub_tag_refused");
  });

  test("(b) strangers cannot fill the victim's Plus account set; the victim opens all three of its accounts", async () => {
    const { env, app } = await setup();
    for (let i = 0; i < 3; i++) {
      const bare = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subTag: VICTIM_TAG });
      expect(bare.ask.status).toBe(400);
      const guess = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subSecret: randomSecret() });
      expect(guess.active.status).toBe(402);
    }
    for (let i = 0; i < 3; i++) {
      const v = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subSecret: VICTIM_SECRET });
      expect(v.active.status).toBe(200);
    }
    // the fourth is the plan's own limit, reached only by the payer
    const fourth = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subSecret: VICTIM_SECRET });
    expect(await err(fourth.active)).toBe("plan_account_limit");
  });

  test("a bare subTag is refused on both routes, even next to a valid secret", async () => {
    const { env, app } = await setup();
    const both = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subTag: VICTIM_TAG, subSecret: VICTIM_SECRET });
    expect(both.ask.status).toBe(400);
    const owner = newUser();
    expect((await onboard(app, env, owner, "hl-tradexyz", undefined, { subSecret: VICTIM_SECRET })).active.status).toBe(200);
    const m = await owned(app, owner.address, "POST", `/v1/masters/${owner.address}/mandate`, { ...CUSTOM, subTag: VICTIM_TAG });
    expect(m.status).toBe(400);
    expect(await err(m)).toBe("sub_tag_refused");
  });

  test("the public tag used as a secret is just a wrong secret: it hashes to a tag with no payment", async () => {
    const { env, app } = await setup();
    const r = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subSecret: VICTIM_TAG });
    expect(r.active.status).toBe(402);
    expect(await err(r.active)).toBe("no_plan");
  });

  test("wrong secret: no plan; right secret: the plan, and Plus custom mandates", async () => {
    const { env, app } = await setup();
    const wrong = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subSecret: randomSecret() });
    expect(await err(wrong.active)).toBe("no_plan");
    const u = newUser();
    expect((await onboard(app, env, u, "hl-tradexyz", undefined, { subSecret: VICTIM_SECRET })).active.status).toBe(200);
    const m = await owned(app, u.address, "POST", `/v1/masters/${u.address}/mandate`, { ...CUSTOM, subSecret: VICTIM_SECRET });
    expect(m.status).toBe(200);
  });

  test("fix skeptic: a seated Solo owner cannot switch to the victim's tag through the mandate route", async () => {
    const { env, app, tags } = await setup();
    const s = newUser();
    expect((await onboard(app, env, s, "hl-tradexyz", undefined, { subSecret: SOLO_SECRET })).active.status).toBe(200);
    const path = `/v1/masters/${s.address}/mandate`;
    expect((await owned(app, s.address, "POST", path, { ...CUSTOM, subTag: VICTIM_TAG })).status).toBe(400);
    const guess = await owned(app, s.address, "POST", path, { ...CUSTOM, subSecret: randomSecret() });
    expect(guess.status).toBe(402); // its own guess replaces its own tag: no plan, nothing gained
    expect((await tags.get(s.address))?.toLowerCase()).not.toBe(VICTIM_TAG.toLowerCase());
  });

  test("the secret is never sealed or logged; only the derived tag is kept", async () => {
    const { env, app, tags } = await setup();
    const u = newUser();
    expect((await onboard(app, env, u, "hl-tradexyz", undefined, { subSecret: VICTIM_SECRET })).active.status).toBe(200);
    expect((await tags.get(u.address))?.toLowerCase()).toBe(VICTIM_TAG.toLowerCase());
    const needle = VICTIM_SECRET.slice(2).toLowerCase();
    for (const name of await env.sealer.list("")) {
      const blob = Buffer.from(await env.sealer.unseal(name));
      expect(blob.toString("utf8").toLowerCase()).not.toContain(needle);
      expect(blob.toString("hex")).not.toContain(needle);
    }
    for (const l of env.logLines) expect(l.toLowerCase()).not.toContain(needle);
  });
});
