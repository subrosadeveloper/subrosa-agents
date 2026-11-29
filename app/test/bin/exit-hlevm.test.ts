// Row 79 (Backend B:220): the offline exit signer (app/scripts/exit/signer.ts, no Subrosa service running) signs the
// HyperCore -> master's HyperEVM address step with the master key, and the request cannot name another destination.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { keccak256, recoverTypedDataAddress, toBytes } from "viem";
import { hyperCoreToEvmTypedData, HL_USDC_SYSTEM_ADDRESS } from "../../../sdk/src/venues/hyperliquid";

const SIGNER = join(import.meta.dir, "../../scripts/exit/signer.ts");
const SIG = `${keccak256(toBytes("exit-test-a"))}${keccak256(toBytes("exit-test-b")).slice(2)}1b`;

async function ask(req: unknown): Promise<{ code: number; out: any }> {
  const p = Bun.spawn([process.execPath, SIGNER], { stdin: new Blob([`${SIG}\n${JSON.stringify(req)}\n`]), stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } });
  const text = await new Response(p.stdout).text();
  const code = await p.exited;
  return { code, out: text.trim() ? JSON.parse(text.trim().split("\n").pop()!) : null };
}

describe("exit signer: hlevm", () => {
  test("the master signs a sendAsset to the USDC system address; the signature recovers to the master", async () => {
    const master = (await ask({ op: "addr", indexes: [0] })).out.addresses[0] as `0x${string}`;
    const r = await ask({ op: "hlevm", index: 0, expect: master, params: { sourceDex: "xyz", amount: "3.25", time: "1764460000000", mainnet: true, destination: "0x000000000000000000000000000000000000dEaD" } });
    expect(r.code).toBe(0);
    expect(r.out.signer).toBe(master);
    expect(r.out.body.action).toMatchObject({ type: "sendAsset", destination: HL_USDC_SYSTEM_ADDRESS, sourceDex: "xyz", destinationDex: "spot", amount: "3.25" });
    const { typedData } = hyperCoreToEvmTypedData({ sourceDex: "xyz", amountUsd: "3.25", nonce: 1764460000000, mainnet: true });
    const s = r.out.body.signature;
    const sig = `${s.r}${s.s.slice(2)}${s.v.toString(16)}` as `0x${string}`;
    expect(await recoverTypedDataAddress({ ...(typedData as any), signature: sig })).toBe(master);
  });
  test("a wrong expected master is refused", async () => {
    const r = await ask({ op: "hlevm", index: 0, expect: "0x000000000000000000000000000000000000dEaD", params: { sourceDex: "", amount: "1", time: "1", mainnet: true } });
    expect(r.code).not.toBe(0);
  });
});
