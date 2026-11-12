// R11: end to end on anvil with the contracts from todo 06's 31337 deployment (Deploy.s.sol on a fresh anvil lands at
// the addresses in the generated contracts.json, which is where the relayer reads the factory). Open by sig, set
// venue account by sig, revoke by sig, withdraw by sig: each relayed over HTTP, mined, and the vault state checked.
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createWalletClient, getAddress, http, type Address, type Hex } from "viem";
import { factoryFor } from "../../src/relayer/env";
import { art, listToken, CONTRACTS, fund, newHotWallet, newOwner, policy, post, relayer, salt, settle, signOpen, signRevoke, signVenue, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet, usdg: Address, tmp: string;
const generated = JSON.parse(fs.readFileSync(new URL("../../src/generated/contracts.json", import.meta.url), "utf8"))["31337"].addresses;

beforeAll(async () => {
  ch = await startAnvil(31337);
  // Deploy.s.sol may only read and write under contracts/cache/deploy (foundry.toml fs_permissions), as deploy.sh stages
  fs.mkdirSync(path.join(CONTRACTS, "cache/deploy"), { recursive: true });
  tmp = fs.mkdtempSync(path.join(CONTRACTS, "cache/deploy/relayer-e2e-"));
  fs.writeFileSync(path.join(tmp, "prev.json"), "{}");
  fs.copyFileSync(path.join(CONTRACTS, "script/config/31337.json"), path.join(tmp, "config.json"));
  const run = spawnSync(`${os.homedir()}/.foundry/bin/forge`, ["script", "script/Deploy.s.sol:Deploy", "--rpc-url", ch.rpc, "--unlocked", "--sender", ch.deployer, "--broadcast", "--slow"], {
    cwd: CONTRACTS, encoding: "utf8",
    env: { ...process.env, SUBROSA_CONFIG: path.join(tmp, "config.json"), SUBROSA_PREV: path.join(tmp, "prev.json"), SUBROSA_OUT: path.join(tmp, "out.json"), SUBROSA_COMMIT: "e2e" },
  });
  if (run.status !== 0) throw new Error(`forge script failed: ${(run.stderr || run.stdout).slice(-800)}`);
  const out = JSON.parse(fs.readFileSync(path.join(tmp, "out.json"), "utf8"));
  const addrs = out.addresses ?? out;
  expect(getAddress(addrs.AgentVaultFactory)).toBe(getAddress(generated.AgentVaultFactory));
  s = { factory: factoryFor(31337), registry: getAddress(generated.AgentRegistry), token: getAddress(generated.MockUSDG), value: getAddress(generated.MockUSDG), vaultAbi: art("AgentVault").abi, tokenAbi: art("MockUSDG").abi };
  usdg = s.token;
  // The deploy lists no asset; the owner Safe lists USDG through the timelock. The relayer pays only for withdrawals
  // of listed tokens (r1-relayer-02), so list it here the same way (queue, wait out the delay, apply).
  if (!((await ch.pub.readContract({ address: s.registry, abi: art("AgentRegistry").abi, functionName: "asset", args: [usdg] })) as any).listed) {
    const owner = (await ch.pub.readContract({ address: s.registry, abi: art("AgentRegistry").abi, functionName: "owner" })) as Address;
    await ch.rpcReq("anvil_impersonateAccount", [owner]); await fund(ch, owner);
    // R2: plus a token to deposit at a vault's address before a relayed open (opens need a vault that holds value)
    const w = createWalletClient({ transport: http(ch.rpc), account: ch.deployer, chain: null as any });
    const hash = await w.deployContract({ abi: art("MockERC20").abi, bytecode: art("MockERC20").bytecode, args: ["Open Deposit", "ODEP", 6], gas: 8_000_000n, account: ch.deployer, chain: null } as any);
    s.value = (await ch.pub.waitForTransactionReceipt({ hash })).contractAddress!;
    await listToken({ ...ch, deployer: owner }, s, [usdg, s.value], 6);
    await ch.rpcReq("anvil_stopImpersonatingAccount", [owner]);
  }
  hw = newHotWallet(); await fund(ch, hw.account.address);
}, 120_000);
afterAll(() => { ch?.kill(); hw?.cleanup(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

const rd = (address: Address, abi: any, functionName: string, args: unknown[] = []) => ch.pub.readContract({ address, abi, functionName, args }) as Promise<any>;
const facAbi = art("AgentVaultFactory").abi;

test("R11 open -> venueAccount -> revoke -> withdraw, all by signature through the relayer", async () => {
  expect(s.factory).toBe(getAddress(generated.AgentVaultFactory)); // factory comes from the generated file
  const r = relayer(ch, s, { account: hw.account });
  const u = newOwner(), agent = newOwner(), dest = newOwner();
  const dl = BigInt((await ch.pub.getBlock()).timestamp) + 3600n;
  const SALT = salt("e2e");
  const flow = async (req: any) => {
    const res = await post(r, req);
    expect(res.status).toBe(202);
    await settle(r, [res.json.id]);
    const st = await (await r.app.fetch(new Request(`http://x/v1/relay/${res.json.id}`))).json();
    expect(st.state).toBe("mined"); expect(st.txHash).toMatch(/^0x[0-9a-f]{64}$/); expect(st.block).toBeGreaterThan(0);
    return st;
  };

  await flow(await signOpen(u, s, SALT, policy(agent.address), 0n, dl));
  const vault: Address = await rd(s.factory, facAbi, "vaultOf", [u.address, SALT]);
  expect(await rd(s.factory, facAbi, "ownerOf", [vault])).toBe(u.address);
  expect((await rd(vault, s.vaultAbi, "policy"))[0]).toBe(agent.address);

  const venue = getAddress(generated.ArcusGateway), acct = ("0x" + "5a".repeat(32)) as Hex;
  await flow(await signVenue(u, s, vault, venue, acct, 1n, dl));
  expect(await rd(vault, s.vaultAbi, "venueAccount", [venue])).toBe(acct);

  await flow(await signRevoke(u, s, vault, 2n, dl));
  expect((await rd(vault, s.vaultAbi, "policy"))[0]).toBe("0x0000000000000000000000000000000000000000");

  const w = (await import("viem")).createWalletClient({ transport: (await import("viem")).http(ch.rpc), account: ch.deployer, chain: null as any });
  await ch.pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: usdg, abi: s.tokenAbi, functionName: "mint", args: [vault, 1_234_567n], account: ch.deployer, chain: null } as any) });
  await flow(await signWithdraw(u, s, vault, usdg, dest.address, 2n ** 256n - 1n, 3n, dl)); // max = everything
  expect(await rd(usdg, s.tokenAbi, "balanceOf", [dest.address])).toBe(1_234_567n);
  expect(await rd(usdg, s.tokenAbi, "balanceOf", [vault])).toBe(0n);
  expect(await rd(s.factory, facAbi, "nonces", [u.address])).toBe(4n);
  // the owner address never held or spent gas
  expect(await ch.pub.getBalance({ address: u.address })).toBe(0n);
  expect(await ch.pub.getTransactionCount({ address: u.address })).toBe(0);
});
