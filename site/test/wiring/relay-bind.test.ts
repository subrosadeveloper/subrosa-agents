// D47: the HyperCore binding goes to the relayer as kind "bind" (bindHyperCoreAccountBySig); the retired venueAccount
// kind is never sent.
import { afterEach, describe, expect, it, vi } from "vitest";
import { relayBind } from "../../src/wiring/relayer";
import { setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("relay kind bind", () => {
  it("posts kind bind with { vault, hlAccount, registrar, deadline } and the owner's signature", async () => {
    setup();
    const posted: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_u, init) => {
      posted.push(String((init as RequestInit).body));
      return new Response(JSON.stringify({ id: "r1", state: "queued" }), { status: 200 });
    });
    const a = { vault: "0x00000000000000000000000000000000000a11ce", hlAccount: "0x00000000000000000000000000000000000c0de1", registrar: "0x00000000000000000000000000000000000c0de2", deadline: 1_900_000_000n } as const;
    const r = await relayBind(a, "0x1234");
    expect(r).toMatchObject({ ok: true, id: "r1" });
    const body = JSON.parse(posted[0]);
    expect(body).toEqual({ kind: "bind", args: { vault: a.vault, hlAccount: a.hlAccount, registrar: a.registrar, deadline: "1900000000" }, sig: "0x1234" });
    expect(posted[0]).not.toMatch(/venueAccount/);
  });
});

describe("D51 Agents copy names exactly what the agent key signs", () => {
  it("place and cancel orders and set leverage; no order changes or isolated margin", async () => {
    const src = (await import("node:fs")).readFileSync("../web/src/pages/Agents.tsx", "utf8");
    expect(src).toContain("Place and cancel orders on Hyperliquid perps and HIP-3 markets, and set leverage");
    expect(src).not.toMatch(/change and cancel|isolated margin|change orders/i);
    expect(src).toContain("Withdraw or send funds out of your account");
  });
});
