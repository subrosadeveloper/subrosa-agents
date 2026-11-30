// B:67 / B:71: the MCP prepares the owner's setVenueAccount and the live agent's fundVenue where it prepares the other
// vault calls, simulated as the right signer, and a refusal carries the vault's own error name (NoVenueAccount, NotVenue).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createWalletClient, http, pad, parseUnits, type Address, type Hex } from "viem";
import { art } from "../relayer/helpers";
import { actor, client, deployWorld, devConfig, send, sendPrepared, startChain, type World } from "./helpers";

let w: World, owner: Address, agent: Address, vault: Address, gw: Address, wallet: Address;
beforeAll(async () => {
  const ch = await startChain();
  w = await deployWorld(ch);
  owner = await actor(ch); agent = await actor(ch); wallet = await actor(ch);
  const g = art("DepositWalletGateway");
  const wc = createWalletClient({ transport: http(ch.rpc), account: ch.deployer, chain: null as any });
  const h = await wc.deployContract({ abi: g.abi, bytecode: g.bytecode, account: ch.deployer, chain: null, gas: 2_000_000n } as any);
  gw = (await ch.pub.waitForTransactionReceipt({ hash: h })).contractAddress as Address;
  const reg = art("AgentRegistry").abi;
  await send(ch, ch.deployer, w.dep.AgentRegistry, reg, "queueVenue", [gw]);
  await ch.rpcReq("evm_increaseTime", [Number(await ch.pub.readContract({ address: w.dep.AgentRegistry, abi: reg, functionName: "delay" })) + 1]);
  await ch.rpcReq("evm_mine");
  await send(ch, ch.deployer, w.dep.AgentRegistry, reg, "applyVenue", [gw]);
  const c = client(devConfig(ch.rpc, w.dep));
  const r = await c.call("sbr_prepare_open_vault", { owner, policy: { agent, days: 7, dayCapUsd: "100", maxTradeUsd: "25", maxSlippageBps: 50 } });
  expect((await sendPrepared(ch, r.transaction)).status).toBe("success");
  vault = r.vault;
  await send(ch, ch.deployer, w.token, art("MockERC20").abi, "mint", [vault, parseUnits("40", 6)]);
});
afterAll(() => w?.ch.kill());

test("fundVenue before the owner set an account: NoVenueAccount, prepared for the agent's key", async () => {
  const c = client(devConfig(w.ch.rpc, w.dep));
  const r = await c.call("sbr_prepare_fund_venue", { vault, venue: gw, token: w.token, amount: "10" });
  expect(r.error).toBe("NoVenueAccount");
});

test("owner sets the venue account, then the agent funds it: the deposit wallet receives exactly the amount", async () => {
  const c = client(devConfig(w.ch.rpc, w.dep));
  const account = pad(wallet, { size: 32 }).toLowerCase() as Hex;
  const s = await c.call("sbr_prepare_set_venue_account", { vault, venue: gw, account });
  expect(s.transaction.from).toBe(owner);
  expect(s.transaction.signer).toBe("the vault owner's wallet");
  expect(s.current).toBe(pad("0x00", { size: 32 }));
  expect((await sendPrepared(w.ch, s.transaction)).status).toBe("success");
  const f = await c.call("sbr_prepare_fund_venue", { vault, venue: gw, token: w.token, amount: "10" });
  expect(f.account).toBe(account);
  expect(f.transaction.from).toBe(agent);
  expect(f.transaction.signer).toBe("the vault's agent key");
  expect((await sendPrepared(w.ch, f.transaction)).status).toBe("success");
  const bal = (a: Address) => w.ch.pub.readContract({ address: w.token, abi: art("MockERC20").abi, functionName: "balanceOf", args: [a] });
  expect(await bal(wallet)).toBe(parseUnits("10", 6));
  expect(await bal(vault)).toBe(parseUnits("30", 6));
  // above the per-trade cap (25): the vault's own error name
  expect((await c.call("sbr_prepare_fund_venue", { vault, venue: gw, token: w.token, amount: "26" })).error).toBe("TradeTooLarge");
});

test("an unlisted venue: NotVenue; a bad account: BAD_INPUT", async () => {
  const c = client(devConfig(w.ch.rpc, w.dep));
  const other = await actor(w.ch);
  expect((await c.call("sbr_prepare_fund_venue", { vault, venue: other, token: w.token, amount: "1" })).error).toBe("NotVenue");
  expect((await c.call("sbr_prepare_set_venue_account", { vault, venue: gw, account: "0x1234" })).error).toBe("BAD_INPUT");
});
