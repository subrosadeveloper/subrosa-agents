// R10: `bun run relayer` with an env file boots, validates env (zod, unknown keys refused), reads the factory only from
// the generated contracts.json for CHAIN_ID, and refuses a chain id that does not match the RPC.
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP, freePort, newHotWallet, startAnvil, type Chain, type HotWallet } from "./helpers";

let a31337: Chain, a99901: Chain, hw: HotWallet, tmp: string;
const generated = JSON.parse(fs.readFileSync(new URL("../../src/generated/contracts.json", import.meta.url), "utf8"));
beforeAll(async () => {
  [a31337, a99901] = await Promise.all([startAnvil(31337), startAnvil(99901)]);
  hw = newHotWallet();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relayer-boot-"));
});
afterAll(() => { a31337?.kill(); a99901?.kill(); hw?.cleanup(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

function example(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const l of fs.readFileSync(APP + "env/relayer.env.example", "utf8").split("\n")) {
    const m = l.match(/^([A-Z_0-9]+)=(.*)$/); if (m) env[m[1]] = m[2];
  }
  return env;
}

async function boot(vars: Record<string, string>, waitFor?: string) {
  const file = path.join(tmp, `env-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(file, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
  const p = Bun.spawn([process.execPath, `--env-file=${file}`, "run", "relayer"], { cwd: APP, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }, stdout: "pipe", stderr: "pipe" });
  if (!waitFor) {
    const code = await p.exited;
    return { code, out: (await new Response(p.stdout).text()) + (await new Response(p.stderr).text()), kill: () => {} };
  }
  let body = "";
  for (let i = 0; i < 80 && !body.includes("relayer_runway_days"); i++) {
    try { body = await (await fetch(waitFor)).text(); } catch { await Bun.sleep(100); }
  }
  return { code: -1, out: body, proc: p, kill: () => p.kill() };
}

test("R10 boots from the env file with a keystore; metrics and health answer; factory is the generated one", async () => {
  const port = await freePort();
  const r = await boot({ ...example(), RELAYER_PORT: String(port), RELAYER_RPC_URL: a31337.rpc, RELAYER_KEYSTORE: hw.keystore, RELAYER_PASSWORD_FILE: hw.password }, `http://127.0.0.1:${port}/metrics`);
  try {
    expect(r.out).toContain("relayer_runway_days");
    expect(r.out).toContain("relayer_balance_wei 0");
    const h = await (await fetch(`http://127.0.0.1:${port}/v1/health`)).json();
    expect(h).toEqual({ ok: true, chainId: 31337, signer: true });
    r.kill();
    const log = await new Response(r.proc!.stdout).text();
    expect(log).toContain(`factory ${generated["31337"].addresses.AgentVaultFactory}`);
    expect(log + (await new Response(r.proc!.stderr).text())).not.toMatch(/0x[0-9a-fA-F]{64}/); // no key material
  } finally { r.kill(); }
});

test("R10 the example env file itself boots (no signer mounted) and serves the runway metric", async () => {
  const port = await freePort();
  const r = await boot({ ...example(), RELAYER_PORT: String(port), RELAYER_RPC_URL: a31337.rpc }, `http://127.0.0.1:${port}/metrics`);
  try { expect(r.out).toContain("relayer_runway_days 0"); } finally { r.kill(); }
});

test("R10 unknown keys are refused", async () => {
  const r = await boot({ ...example(), RELAYER_RPC_URL: a31337.rpc, RELAYER_MAX_FEE: "3" });
  expect(r.code).not.toBe(0); expect(r.out).toContain("unknown keys refused: RELAYER_MAX_FEE");
});

test("R10 invalid values are refused", async () => {
  const r = await boot({ ...example(), RELAYER_RPC_URL: a31337.rpc, MAX_FEE_GWEI: "lots" });
  expect(r.code).not.toBe(0); expect(r.out).toContain("MAX_FEE_GWEI");
});

test("R10 chain id mismatch with the RPC is refused", async () => {
  const r = await boot({ ...example(), RELAYER_RPC_URL: a99901.rpc, CHAIN_ID: "31337" });
  expect(r.code).not.toBe(0); expect(r.out).toContain("RPC chain id 99901 does not match CHAIN_ID 31337");
});

test("R10 a chain with no entry in contracts.json is refused", async () => {
  const r = await boot({ ...example(), RELAYER_RPC_URL: a99901.rpc, CHAIN_ID: "777" });
  expect(r.code).not.toBe(0); expect(r.out).toContain("contracts.json has no AgentVaultFactory for chain 777");
});

test("R10 a wrong keystore password is refused without printing key material", async () => {
  const bad = path.join(tmp, "badpw"); fs.writeFileSync(bad, "nope\n", { mode: 0o600 });
  const r = await boot({ ...example(), RELAYER_RPC_URL: a31337.rpc, RELAYER_KEYSTORE: hw.keystore, RELAYER_PASSWORD_FILE: bad });
  expect(r.code).not.toBe(0); expect(r.out).toContain("cannot open the hot-wallet keystore");
  expect(r.out).not.toMatch(/[0-9a-f]{64}/i);
});
