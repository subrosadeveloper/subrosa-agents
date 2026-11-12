// R2: fresh key per (master, venue); an address once used is never re-issued, and the used set survives a restart.
import { describe, expect, test } from "bun:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { KeyVault } from "../../src/enclave/vault";
import { api, makeEnv, newUser, signed, testDir } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);

describe("R2 fresh agent per (master, venue)", () => {
  test("every issue is a new address, across masters, venues and re-issues", async () => {
    const env = await makeEnv();
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const master = privateKeyToAccount(generatePrivateKey()).address;
      for (const venue of ["hl-tradexyz", "rhc-spot"] as const) {
        for (let k = 0; k < 3; k++) {
          const { address } = await env.vault.newEvmAgent(master, venue, T0);
          expect(seen.has(address.toLowerCase())).toBe(false);
          expect(address.toLowerCase()).not.toBe(master.toLowerCase());
          seen.add(address.toLowerCase());
        }
      }
      const a = await env.vault.newEd25519Agent(master, "arcus", T0);
      expect(seen.has(a.publicKeyHex)).toBe(false);
      seen.add(a.publicKeyHex);
    }
  });

  test("the used set is persisted: a reopened vault still knows every issued address", async () => {
    const dir = testDir("fresh");
    const v1 = await KeyVault.open(new DevSealer(dir));
    const master = newUser().address;
    const { address } = await v1.newEvmAgent(master, "hl-tradexyz", T0);
    await v1.forget(master, "hl-tradexyz");
    const v2 = await KeyVault.open(new DevSealer(dir));
    expect(v2.isUsed(address)).toBe(true);
    expect(v2.isUsed(master)).toBe(true);
    expect(v2.record(master, "hl-tradexyz")).toBeUndefined();
  });

  test("re-issuing over the API replaces the key; the old one is gone from the sealed store", async () => {
    const env = await makeEnv();
    const app = api(env, () => T0);
    const u = newUser();
    const path = `/v1/masters/${u.address}/agents`;
    const a = await (await signed(app, u, "POST", path, { venue: "hl-tradexyz" }, { ts: T0 })).json();
    const b = await (await signed(app, u, "POST", path, { venue: "hl-tradexyz" }, { ts: T0 + 1 })).json();
    expect(a.agentAddress).not.toBe(b.agentAddress);
    expect(env.vault.record(u.address, "hl-tradexyz")!.address).toBe(b.agentAddress);
    expect(env.vault.isUsed(a.agentAddress)).toBe(true);
    // the typed data the user signs names the fresh agent
    expect(JSON.stringify(b.typedData).toLowerCase()).toContain(b.agentAddress.toLowerCase());
  });
});
