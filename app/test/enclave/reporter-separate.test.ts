// R8: the ReceiptBoard reporter key is derived under reporter/v1, type-tagged "reporter", never usable as a venue
// signer, and its address is never an agent address.
import { describe, expect, test } from "bun:test";
import { assertVenueSigner, KeyVault, REPORTER_PATH } from "../../src/enclave/vault";
import { MemorySealer } from "../../src/enclave/sealer";
import { privateKeyToAccount } from "viem/accounts";
import { addMaster, makeEnv, newUser, activateAgent, pendingAgent } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);

describe("R8 reporter key is separate", () => {
  test("derived from reporter/v1 and stable across reopen", async () => {
    const sealer = new MemorySealer();
    const v1 = await KeyVault.open(sealer), v2 = await KeyVault.open(sealer);
    const r1 = await v1.reporter(), r2 = await v2.reporter();
    expect(r1.address).toBe(r2.address);
    const seed = await sealer.deriveKey(REPORTER_PATH);
    expect(privateKeyToAccount(`0x${Buffer.from(seed).toString("hex")}`).address).toBe(r1.address);
    expect(REPORTER_PATH).toBe("reporter/v1");
  });

  test("type-tagged: assertVenueSigner refuses it; venue signers pass", async () => {
    const env = await makeEnv();
    const rep = await env.vault.reporter();
    expect(rep.role).toBe("reporter");
    expect(() => assertVenueSigner(rep)).toThrow(/not a venue signer/);
    const m = await addMaster(env, T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 500, venue: "hl-tradexyz" });
    const s = await env.vault.signer(m, "hl-tradexyz", T0);
    expect(() => assertVenueSigner(s, "hl-tradexyz")).not.toThrow();
    expect(() => assertVenueSigner(s, "hl-kinetiq")).toThrow(/another venue/);
  });

  test("never issued as an agent: agent keys are derived on a separate path", async () => {
    const env = await makeEnv();
    const rep = await env.vault.reporter();
    // agent keys come from another derivation path (agent-root/v1) than the reporter (reporter/v1)
    for (let i = 0; i < 20; i++) {
      const address = env.vault.seats.agentId(newUser().address.toLowerCase(), "hl-tradexyz", T0 + i);
      expect(address).not.toBe(rep.address.toLowerCase());
    }
  });

  test("the runner refuses an adapter built with a non-venue signer", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 500, venue: "hl-tradexyz" });
    const rep = await env.vault.reporter();
    // swap the vault's signer() for one that hands back the reporter: the runner must refuse it
    const orig = env.vault.signer.bind(env.vault);
    (env.vault as unknown as { signer: unknown }).signer = async () => rep;
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    await env.runner.tick(T0 + 60_000);
    expect(env.venues.size).toBe(0);
    (env.vault as unknown as { signer: unknown }).signer = orig;
    expect(m).toBeTruthy();
  });
});
