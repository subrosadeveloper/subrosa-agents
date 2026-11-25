// Rescore 10, ADM-3 (fixed): the production confirmer counts an arcus approval as accepted only on the venue's
// positive createApiKey answer (shape recorded live on testnet: test/fixtures/arcus/key-cannot-withdraw.json).
// A fake fetch only; nothing talks to a venue.
import { expect, test } from "bun:test";
import { httpConfirmer } from "../../src/enclave/api";
import live from "../fixtures/arcus/key-cannot-withdraw.json";

const master = live.master as `0x${string}`, pub = live.apiKey, agent = "ab".repeat(32);
const ap = (accountIndex: number) => ({ body: { address: master, publicKey: pub, accountIndex }, signature: `0x${"11".repeat(65)}` as const, validUntilMs: 1 });
const answer = (body: string, status = 200, accountIndex = 1) =>
  httpConfirmer("testnet", { fetch: (async () => new Response(body, { status })) as unknown as typeof fetch }).confirm("arcus", master, agent, ap(accountIndex));
const good = live.createApiKey.body;

test("ADM-3: the recorded live answer confirms (200 and 202)", async () => {
  expect(await answer(JSON.stringify(good))).toEqual({ ok: true });
  expect(await answer(JSON.stringify(good), 202)).toEqual({ ok: true });
  expect(await answer(JSON.stringify({ ...good, address: master.toLowerCase(), apiKey: `0x${pub}` }))).toEqual({ ok: true });
  const all = { ...good, allSubaccounts: true } as Record<string, unknown>; delete all.accountIndex;
  expect(await answer(JSON.stringify(all), 200, 255)).toEqual({ ok: true });
});

test("ADM-3: an empty, non-JSON or unknown-shape 2xx is not a yes", async () => {
  for (const body of ["<html>maintenance</html>", "", "{}", "null", "[]", `{"message":"address not on access whitelist"}`, `{"success":true}`])
    expect(await answer(body)).toEqual({ ok: false, code: "venue_no_positive_answer" });
});

test("ADM-3: an answer for another key, owner or scope is not a yes", async () => {
  const bad = [
    { ...good, apiKey: "cd".repeat(32) },
    { ...good, address: "0x00000000000000000000000000000000000000bb" },
    { ...good, accountIndex: 2 },
    { ...good, allSubaccounts: true },
    { ...good, success: false },
    { ...good, error: "x" },
  ];
  for (const b of bad) expect((await answer(JSON.stringify(b))).ok).toBe(false);
  expect((await answer(JSON.stringify(good), 200, 255)).ok).toBe(false); // asked all, got one subaccount
  expect(await answer(JSON.stringify(good), 500)).toEqual({ ok: false, code: "http_500" });
});
