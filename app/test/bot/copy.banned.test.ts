import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as C from "../../src/bot/copy";
import { setup, TAG } from "./helpers";
import { statementReady, keyExpiring } from "../../src/bot/push";
// Same list as web/src/copy.ts BANNED, plus return-promise words.
const BANNED = [/anonymous/i, /invisible/i, /unhackable/i, /guarantee/i, /risk[- ]free/i, /\b\d+(\.\d+)?\s?% (APY|APR|returns?)/i, /\b(the )?first\b/i,
  /\bAPY\b/i, /\bAPR\b/i, /\breturns?\b/i, /\bprofits?\b/i, /\bearn/i, /\bgains?\b/i, /\bP&L\b/i, /\bPnL\b/i];
test("copy passes the banned list, in constants and in every command reply and push", async () => {
  const texts: string[] = Object.values(C).filter((v) => typeof v === "string") as string[];
  const s = setup(); s.enclave.issue("GOODcode01"); texts.push(C.LINKED(1), C.LINKED(3));
  for (const c of ["/start", "/help", "/status", "/link", "/link GOODcode01", "/status", "/mandate", "/pause", "/exit", "/nope", "/unlink"]) for (const m of await s.say(c)) texts.push(m.text);
  s.enclave.issue("GOODcode02"); await s.say(`/link GOODcode02 ${TAG}`);
  for (const m of await statementReady("2026-11-10", s.deps)) texts.push(m.text);
  for (const m of await keyExpiring(s.deps, new Set())) texts.push(m.text);
  expect(texts.length).toBeGreaterThan(14);
  for (const t of texts) for (const re of BANNED) expect([t.slice(0, 40), re.test(t)]).toEqual([t.slice(0, 40), false]);
});
