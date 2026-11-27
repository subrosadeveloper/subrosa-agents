// R7: exits are never gated. No code path in the enclave can delay or refuse a user's withdraw or revoke (those go
// wallet -> relayer or chain directly); on revoke the enclave only stops using the key.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyTypedData, type Address } from "viem";
import { revokeTypedData, withdrawTypedData } from "../../../sdk/src/vault";
import { start } from "../../src/enclave/main";
import { addMaster, makeEnv, newUser, testDir, venueOf } from "./helpers";

const SRC = join(import.meta.dir, "../../src/enclave");
const T0 = Date.UTC(2026, 10, 17, 15, 0);
const FACTORY = "0x00000000000000000000000000000000000f4c70" as Address;
const VAULT = "0x0000000000000000000000000000000000000a11" as Address;
const USDC = "0x0000000000000000000000000000000000000d06" as Address;

/** Relayer mock: checks the owner's signature and "submits". It has no enclave dependency at all. */
async function relay(owner: Address, td: Parameters<typeof verifyTypedData>[0] extends infer P ? Omit<P & object, "address" | "signature"> : never, signature: `0x${string}`) {
  const ok = await verifyTypedData({ ...(td as object), address: owner, signature } as Parameters<typeof verifyTypedData>[0]);
  return ok ? { submitted: true } : { submitted: false };
}

describe("R7 exits are independent of the enclave", () => {
  test("no enclave source names a withdraw, transfer or revoke path, or imports the exit typed data", () => {
    for (const f of readdirSync(SRC)) {
      const src = readFileSync(join(SRC, f), "utf8");
      const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
      expect(code).not.toMatch(/["'`]\/v1\/[^"'`]*(withdraw|revoke|transfer)/i);
      expect(code).not.toMatch(/withdrawTypedData|revokeTypedData|withdrawBySig|revokeBySig|usdSend|withdraw3|spotSend/);
    }
  });

  test("enclave down: a vault withdraw and a revoke via the relayer mock still succeed", async () => {
    const dir = testDir("exit");
    const port = 20000 + Math.floor(Math.random() * 20000);
    const svc = await start({ NET: "testnet", ENCLAVE_PORT: String(port), ENCLAVE_DATA_DIR: dir, ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz,hl-kinetiq", ENCLAVE_JOBS: "api", REGION_CLOSED: "1" });
    expect((await fetch(`http://127.0.0.1:${port}/v1/health`)).status).toBe(200);
    svc.stop();
    await expect(fetch(`http://127.0.0.1:${port}/v1/health`)).rejects.toThrow();
    const user = newUser();
    const w = withdrawTypedData(FACTORY, 99801, VAULT, USDC, user.address, 1_000_000n, 0n, BigInt(Math.floor(T0 / 1000) + 600));
    const wsig = await user.signTypedData(w as Parameters<typeof user.signTypedData>[0]);
    expect(await relay(user.address, w as never, wsig)).toEqual({ submitted: true });
    const r = revokeTypedData(FACTORY, 99801, VAULT, 1n, BigInt(Math.floor(T0 / 1000) + 600));
    const rsig = await user.signTypedData(r as Parameters<typeof user.signTypedData>[0]);
    expect(await relay(user.address, r as never, rsig)).toEqual({ submitted: true });
  });

  test("on revoke the enclave only stops using the key; reads and other masters are unaffected", async () => {
    const env = await makeEnv();
    const a = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA", "TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    const b = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA", "TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: {} };
    await env.runner.tick(T0);
    // the enclave side of a revoke: the agent is no longer usable (an agent key is derived, there is no blob to forget)
    env.vault.seats.get(a)!.venues["hl-tradexyz"]!.validUntilMs = T0;
    const before = venueOf(env, a).attempts;
    env.feeds.snap = { prices: { NVDA: 90, TSLA: 90 }, highs20d: { NVDA: 100, TSLA: 100 }, stockExposureUsd: {} };
    for (let i = 1; i < 20; i++) await env.runner.tick(T0 + i * 60_000);
    expect(venueOf(env, a).attempts).toBe(before);
    expect(venueOf(env, b).orders.length).toBeGreaterThan(0);
  });
});
