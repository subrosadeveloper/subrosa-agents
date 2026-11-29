// Refusal-code contract test (crypto-security-review#14; DR-1 and DR2-L4, delta reviews of 2026-11-28).
// 1. Every code the relayer can answer (read from its source) and every code this client makes up (timeout, lost
//    connection) has a class in RELAYER_CODE_CLASS. A new relayer code fails this test until someone classifies it.
// 2. Each class does what it says: a "step" or "own_step" refusal on the first vault never stalls the relayer for
//    the second vault; a "relayer" refusal does. In every case the refused step still offers "send it myself".
import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { exitAll, RELAYER_CODE_CLASS } from "../../src/wiring/exit";
import { clear } from "../../src/wiring/session";
import { describeCode } from "../../src/wiring/relayer";
import { DEST, collect, finals, world } from "./exit.test-helpers";

afterEach(() => { vi.restoreAllMocks(); clear(); });

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const all = (src: string, re: RegExp) => [...src.matchAll(re)].map((m) => m[1]);

function relayerCodes(): string[] {
  const svc = read("../../../app/src/relayer/service.ts");
  const union = /export type Code = ([^;]+);/.exec(svc)?.[1] ?? "";
  return [...new Set([
    ...all(union, /"([a-z_]+)"/g),
    ...all(svc, /failUnsent\(it, "([a-z_]+)"\)/g),
    ...all(svc, /it\.code = "([a-z_]+)"/g),
    ...all(svc, /c\.json\(\{ code: "([a-z_]+)"/g),
    ...all(svc, /return \{ code: "([a-z_]+)"/g),
  ])];
}
function clientCodes(): string[] {
  const src = read("../../src/wiring/relayer.ts") + read("../../src/wiring/exit.ts");
  return [...new Set([...all(src, /code: "([a-z_]+)"/g), ...all(src, /code \?\? "([a-z_]+)"/g)])];
}

describe("every relayer refusal code is classified", () => {
  it("the source scan finds the codes it must (guards the scan itself)", () => {
    const codes = relayerCodes();
    for (const c of ["busy", "dust", "no_value", "not_relayed", "too_costly", "rpc_down", "resign_needed", "rpc_error", "reverted", "runway_empty"]) expect(codes).toContain(c);
    expect(clientCodes()).toEqual(expect.arrayContaining(["timeout", "unreachable", "error"]));
  });
  it("no code is missing from RELAYER_CODE_CLASS", () => {
    const missing = [...relayerCodes(), ...clientCodes()].filter((c) => !(c in RELAYER_CODE_CLASS));
    expect(missing).toEqual([]);
  });
});

async function run(code: string, via: "relay" | "track") {
  const w = await world();
  const v1 = w.vaults[w.ms[0].address][0], v2 = w.vaults[w.ms[1].address][0];
  const relayed: string[] = [];
  const refuse = { ok: false, code, message: describeCode(code), selfSubmit: true } as any;
  const deps = w.deps({
    balance: async (t: Address) => (t !== w.c.usdc ? 0n : 5_000_000n),
    relay: vi.fn(async (kind: string, args: Record<string, unknown>) => {
      relayed.push(`${kind}:${String(args.vault)}`);
      if (kind === "withdraw" && args.vault === v1) return via === "relay" ? refuse : { ok: true, id: "0xbad", state: "queued" };
      return { ok: true, id: "0x1", state: "mined", txHash: ("0x" + "11".repeat(32)) as Hex };
    }),
    track: vi.fn(async (id: string) => (id === "0xbad" ? { ...refuse, id, state: "failed" } : { ok: true })),
  });
  const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps })));
  return { relayed, v2, s1: steps.find((s) => s.id.startsWith(`withdraw:${v1}`))!, s2: steps.find((s) => s.id.startsWith(`withdraw:${v2}`))! };
}

describe("each class does what it says", () => {
  for (const [code, cls] of Object.entries(RELAYER_CODE_CLASS)) {
    for (const via of ["relay", "track"] as const) {
      it(`${code} (${cls}) from ${via} on the first vault`, async () => {
        const r = await run(code, via);
        expect(r.s1.status).toBe("failed");
        expect(r.s1.canSelfSubmit).toBe(true);
        const v2Relayed = r.relayed.filter((x) => x === `withdraw:${r.v2}`).length;
        if (cls === "relayer") { expect(v2Relayed).toBe(0); expect(r.s2.canSelfSubmit).toBe(true); }
        else { expect(v2Relayed).toBe(1); expect(r.s2.status).toBe("ok"); }
      });
    }
  }
});
