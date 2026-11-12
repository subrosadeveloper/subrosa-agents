import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseBotEnv } from "../../src/bot/config";
const app = new URL("../..", import.meta.url).pathname;
const run = (env: Record<string, string>, args: string[] = []) =>
  Bun.spawnSync(["bun", "--env-file=" + app + "env/bot.env.example", "run", "bot", "--", ...args], { cwd: app, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } });
test("R8 an unknown BOT_ key is refused", () => {
  expect(() => parseBotEnv({ BOT_WEB_ORIGIN: "https://a.org", BOT_GUIDE_URL: "https://a.org/g", BOT_DRY_RUN: "1", BOT_TYPO: "1" })).toThrow(/unknown keys refused: BOT_TYPO/);
  const p = run({ BOT_DRY_RUN: "1", BOT_TYPO: "1" });
  expect(p.exitCode).not.toBe(0); expect(p.stderr.toString()).toContain("BOT_TYPO");
});
test("R8 live mode needs token and enclave settings; web origin must be https", () => {
  expect(() => parseBotEnv({ BOT_WEB_ORIGIN: "https://a.org", BOT_GUIDE_URL: "https://a.org/g" })).toThrow(/BOT_TOKEN/);
  expect(() => parseBotEnv({ BOT_WEB_ORIGIN: "http://a.org", BOT_GUIDE_URL: "https://a.org/g", BOT_DRY_RUN: "1" })).toThrow(/https/);
});
test("R8 BOT_DRY_RUN=1 replays a recorded session end to end", () => {
  const p = run({ BOT_DRY_RUN: "1" }, ["--updates", app + "test/bot/fixtures/session.json"]);
  expect(p.exitCode).toBe(0);
  const out = p.stdout.toString().trim().split("\n").map((l) => JSON.parse(l));
  const texts = out.filter((o) => o.text).map((o) => o.text as string);
  expect(texts[0]).toContain("cannot trade");
  expect(texts.some((t) => t.includes("Linked"))).toBe(true);
  expect(texts.some((t) => t.includes("Open positions: 1-3"))).toBe(true); // r2-enclave-05: a bucket, not a count
  expect(texts.some((t) => t.includes("did not work"))).toBe(true);
  expect(texts.some((t) => t.includes("unlinked"))).toBe(true);
  expect(texts.some((t) => t.includes("No account is linked"))).toBe(true);
  expect(out.every((o) => o.chatId !== -100)).toBe(true);
  expect(out.at(-1)).toEqual({ dryRun: "done", updates: 10 });
  expect(readFileSync(app + "env/bot.env.example", "utf8")).not.toMatch(/^BOT_TOKEN=\S/m);
});
