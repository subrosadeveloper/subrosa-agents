// Spec B§3: revoking the vault also revokes the Hyperliquid agent approval. Hyperliquid deregisters a named agent when
// the account approves a new address under the same name, so the exit signs (as the master) an approveAgent of a
// throwaway address under each named agent's name. It runs after the withdrawals and never blocks them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { recoverTypedDataAddress, type Address } from "viem";
import { approveAgent } from "../../../sdk/src/venues/hyperliquid";
import { clear } from "../../src/wiring/session";
import { exitAll } from "../../src/wiring/exit";
import { agentBaseName, parseExtraAgents, throwawayAddress } from "../../src/wiring/exit-hl";
import { collect, DEST, finals, world } from "./exit.test-helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); });
const opts = (extra = {}) => ({ destination: DEST, confirmedDestination: DEST, ...extra });
const AGENT = "0x00000000000000000000000000000000000a9e17";

describe("B§3 exit revokes the Hyperliquid agent", () => {
  it("signs approveAgent with the master under the same name, to a mocked exchange, after the withdrawals", async () => {
    const w = await world();
    vi.stubEnv("VITE_HL_API", "http://hl.test");
    const m = w.ms[0];
    const posts: { url: string; body: { action: Record<string, unknown>; nonce: number; signature: { r: string; s: string; v: number } } }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      const b = JSON.parse(String((init as RequestInit).body));
      if (b.type === "extraAgents") return new Response(JSON.stringify(b.user === m.address ? [{ name: "k7Qm2xZp", address: AGENT, validUntil: 1_900_000_000_000 }] : []));
      posts.push({ url: String(u), body: b });
      return new Response(JSON.stringify({ status: "ok", response: { type: "default" } }));
    });
    const deps = { ...w.deps() } as Record<string, unknown>;
    delete deps.hlAgents; delete deps.hlRevokeAgent;
    const all = await collect(exitAll(w.ms, opts({ deps })));
    const steps = finals(all);
    expect(posts).toHaveLength(1);
    const { url, body } = posts[0];
    expect(url).toBe("http://hl.test/exchange");
    expect(body.action.type).toBe("approveAgent");
    expect(agentBaseName(String(body.action.agentName))).toBe("k7Qm2xZp");
    expect(String(body.action.agentAddress).toLowerCase()).not.toBe(AGENT);
    const { typedData } = approveAgent({ agentAddress: body.action.agentAddress as Address, agentName: "k7Qm2xZp", validUntilMs: Number(/valid_until (\d+)/.exec(String(body.action.agentName))![1]), nonce: body.nonce, mainnet: true }, body.nonce);
    const sig = `${body.signature.r}${body.signature.s.slice(2)}${body.signature.v.toString(16)}` as `0x${string}`;
    expect((await recoverTypedDataAddress({ ...(typedData as never), signature: sig })).toLowerCase()).toBe(m.address.toLowerCase());
    const ids = steps.map((s) => s.id);
    const revokeAt = ids.findIndex((i) => i.startsWith("agentrevoke:k7Qm2xZp"));
    expect(steps[revokeAt]).toMatchObject({ status: "ok", group: "revoke" });
    expect(revokeAt).toBeGreaterThan(Math.max(...ids.map((i, n) => (i.startsWith("withdraw:") || i.startsWith("hl:") ? n : -1))));
    expect(steps.find((s) => s.id === `agentrevoke:${w.ms[1].address}`)?.status).toBe("skipped");
  });

  it("a refused or unreadable removal leaves every withdrawal done and says so plainly", async () => {
    const w = await world();
    const deps = w.deps({
      hlAgents: async (a: Address) => { if (a === w.ms[1].address) throw new Error("venue unreachable"); return [{ name: "abc", address: AGENT as Address, validUntil: 1_800_000_000_000 + 86_400_000 }]; },
      hlRevokeAgent: async () => { throw new Error("Hyperliquid refused the removal"); },
    });
    const steps = finals(await collect(exitAll(w.ms, opts({ deps }))));
    expect(steps.filter((s) => s.id.startsWith("withdraw:")).every((s) => s.status === "ok")).toBe(true);
    expect(steps.filter((s) => s.id.startsWith("hl:")).every((s) => s.status === "ok")).toBe(true);
    const bad = steps.filter((s) => s.id.startsWith("agentrevoke"));
    expect(bad).toHaveLength(2);
    for (const s of bad) {
      expect(s.status).toBe("failed");
      expect(s.detail).toMatch(/cannot withdraw funds/);
      expect(s.detail).toMatch(/Your withdrawal did not wait for this/);
    }
    expect(bad[0].detail).toMatch(/2027-01-1\d/);
  });

  it("parses extraAgents and strips a valid_until suffix; throwaway addresses differ", () => {
    expect(parseExtraAgents([{ name: "ab valid_until 1900000000000", address: AGENT, validUntil: 1 }])).toEqual([{ name: "ab", address: AGENT, validUntil: 1 }]);
    expect(() => parseExtraAgents({ status: "ok" })).toThrow();
    expect(throwawayAddress()).not.toBe(throwawayAddress());
    expect(throwawayAddress()).toMatch(/^0x[0-9a-f]{40}$/);
  });
});
