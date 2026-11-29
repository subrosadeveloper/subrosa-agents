// Every MCP tool against the Subrosa contracts on a local anvil: reads, prepared transactions sent from the owner
// (impersonated, local only) and checked on chain, NOT_DEPLOYED, DEPLOYMENT_MISMATCH, and contract error names.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getAddress, parseUnits, toHex, zeroAddress, type Address } from "viem";
import { art } from "../relayer/helpers";
import { actor, client, deployWorld, devConfig, send, sendPrepared, startChain, type World } from "./helpers";

let w: World;
let owner: Address, agent: Address;
beforeAll(async () => {
  const ch = await startChain();
  w = await deployWorld(ch);
  owner = await actor(ch); agent = await actor(ch);
});
afterAll(() => w?.ch.kill());

const policy = (o: Partial<Record<string, unknown>> = {}) => ({ agent, days: 7, dayCapUsd: "100", maxTradeUsd: "25", maxSlippageBps: 50, ...o });
const RPC_TEXT = /execution reverted|0x[0-9a-f]{8,}|at .*\.ts|stack|viem|Details:/i;

describe("tools on a local anvil", () => {
  let vault: Address;

  test("sbr_version and sbr_chain", async () => {
    const c = client(devConfig(w.ch.rpc, w.dep));
    expect(await c.call("sbr_version")).toEqual({ server: "subrosa-mcp", version: "0.1.0", sha: "abcdef1", chainId: 31337, mode: "public, keyless", deployed: true });
    const chain = await c.call("sbr_chain");
    expect(chain.rpcChainId).toBe(31337);
    expect(chain.block).toBeGreaterThan(0);
    expect(chain.contracts.AgentVaultFactory).toBe(w.dep.AgentVaultFactory);
  });

  test("open: prepared transaction opens the predicted vault with the policy", async () => {
    const c = client(devConfig(w.ch.rpc, w.dep));
    const r = await c.call("sbr_prepare_open_vault", { owner, policy: policy() });
    expect(r.transaction.from).toBe(owner);
    expect(r.transaction.to).toBe(w.dep.AgentVaultFactory);
    expect(r.transaction.chainId).toBe(31337);
    expect((await sendPrepared(w.ch, r.transaction)).status).toBe("success");
    vault = r.vault;
    expect(getAddress(await w.ch.pub.readContract({ address: w.dep.AgentVaultFactory, abi: art("AgentVaultFactory").abi, functionName: "ownerOf", args: [vault] }))).toBe(owner);
  });

  test("sbr_vault reads balances, policy and the remaining day cap from the contract views", async () => {
    await send(w.ch, w.ch.deployer, w.token, art("MockERC20").abi, "mint", [vault, parseUnits("40", 6)]);
    const c = client(devConfig(w.ch.rpc, w.dep));
    const v = await c.call("sbr_vault", { vault });
    expect(v.owner).toBe(owner);
    expect(v.policy).toMatchObject({ agent, dayCapUsd: "100", maxTradeUsd: "25", maxSlippageBps: 50 });
    expect(v.agentCanTradeNow).toBe(true);
    expect(v.dayCapRemainingUsd).toBe("100");
    expect(v.dayUsedUsd).toBe("0");
    expect(v.balances.find((b: any) => b.token === w.token)).toMatchObject({ amount: "40", symbol: "TUSD" });
  });

  test("set policy (binds a new agent), then revoke, each sent from the owner", async () => {
    const c = client(devConfig(w.ch.rpc, w.dep));
    const agent2 = await actor(w.ch);
    const s = await c.call("sbr_prepare_set_policy", { vault, policy: policy({ agent: agent2, dayCapUsd: "50", maxTradeUsd: "10" }) });
    expect(s.transaction.from).toBe(owner);
    expect((await sendPrepared(w.ch, s.transaction)).status).toBe("success");
    expect((await c.call("sbr_vault", { vault })).policy).toMatchObject({ agent: agent2, dayCapUsd: "50", maxTradeUsd: "10" });
    const r = await c.call("sbr_prepare_revoke_agent", { vault });
    expect((await sendPrepared(w.ch, r.transaction)).status).toBe("success");
    const v = await c.call("sbr_vault", { vault });
    expect(v.policy.agent).toBe(zeroAddress);
    expect(v.agentCanTradeNow).toBe(false);
  });

  test("withdraw: a part, then all, to the owner (the exit needs no agent)", async () => {
    const c = client(devConfig(w.ch.rpc, w.dep));
    const bal = async (a: Address) => (await w.ch.pub.readContract({ address: w.token, abi: art("MockERC20").abi, functionName: "balanceOf", args: [a] })) as bigint;
    const a = await c.call("sbr_prepare_withdraw", { vault, token: w.token, amount: "15" });
    expect(a.to).toBe(owner);
    expect((await sendPrepared(w.ch, a.transaction)).status).toBe("success");
    expect(await bal(owner)).toBe(parseUnits("15", 6));
    const b = await c.call("sbr_prepare_withdraw", { vault, token: w.token, amount: "all" });
    expect((await sendPrepared(w.ch, b.transaction)).status).toBe("success");
    expect(await bal(owner)).toBe(parseUnits("40", 6));
    expect(await bal(vault)).toBe(0n);
    await w.ch.rpcReq("anvil_setBalance", [vault, toHex(10n ** 18n)]);
    const n = await c.call("sbr_prepare_withdraw", { vault, token: "native", amount: "all" });
    expect((await sendPrepared(w.ch, n.transaction)).status).toBe("success");
    expect(await w.ch.pub.getBalance({ address: vault })).toBe(0n);
  });

  test("sbr_receipts reads the book and its root; the statements service is compared", async () => {
    const fake = (async () => new Response(JSON.stringify({ bookId: w.bookId, epoch: 1, root: w.root }))) as unknown as typeof fetch;
    const c = client(devConfig(w.ch.rpc, w.dep, { MCP_STATEMENTS_URL: "http://127.0.0.1:8790" }), { fetch: fake });
    const r = await c.call("sbr_receipts", {});
    expect(r).toMatchObject({ board: w.dep.ReceiptBoard, bookId: w.bookId, reporter: w.reporter, lastEpoch: 1, frozen: false, statementsServiceAgrees: true });
    expect(r.root).toMatchObject({ epoch: 1, root: w.root, leaves: 3 });
    expect((await c.call("sbr_receipts", { bookId: w.bookId, epoch: 1 })).root.root).toBe(w.root);
    expect((await c.call("sbr_receipts", { bookId: toHex(1n, { size: 32 }) })).error).toBe("NO_BOOK");
  });

  test("sbr_status: rpc ok, relayer and statements ok or unreachable, no error text", async () => {
    const fake = (async (u: string) => u.includes(":8788/") ? new Response(JSON.stringify({ ok: true, chainId: 31337 })) : Promise.reject(new Error("ECONNREFUSED secret text"))) as unknown as typeof fetch;
    const c = client(devConfig(w.ch.rpc, w.dep, { MCP_STATEMENTS_URL: "http://127.0.0.1:8790", MCP_RELAYER_URL: "http://127.0.0.1:8788" }), { fetch: fake });
    const s = await c.call("sbr_status");
    expect(s).toMatchObject({ deployed: true, rpc: { status: "ok", chainId: 31337 }, relayer: { status: "ok" }, statements: { status: "unreachable" } });
    expect(JSON.stringify(s)).not.toContain("ECONNREFUSED");
  });

  test("errors carry the contract's own name, never RPC text", async () => {
    const c = client(devConfig(w.ch.rpc, w.dep));
    const bad = await c.call("sbr_prepare_set_policy", { vault, policy: policy({ dayCapUsd: "10", maxTradeUsd: "20" }) });
    expect(bad.error).toBe("BadPolicy");
    const slip = await c.call("sbr_prepare_open_vault", { owner, policy: policy({ maxSlippageBps: 2001 }) });
    expect(slip.error).toBe("BadPolicy");
    const nv = await c.call("sbr_vault", { vault: w.dep.AgentRegistry });
    expect(nv.error).toBe("NotVault");
    const over = await c.call("sbr_prepare_withdraw", { vault, token: w.token, amount: "1" });
    expect(over.error).toBe("TransferFailed");
    for (const e of [bad, slip, nv, over]) expect(e.message).not.toMatch(RPC_TEXT);
    expect((await c.call("sbr_vault", { vault: "0x12" })).error).toBe("BAD_INPUT");
    expect((await c.call("sbr_vault", { vault, extra: 1 })).error).toBe("BAD_INPUT");
  });

  test("RPC down: RPC_UNAVAILABLE, no transport text", async () => {
    const c = client(devConfig("http://127.0.0.1:1", w.dep));
    const r = await c.call("sbr_vault", { vault });
    expect(r.error).toBe("RPC_UNAVAILABLE");
    expect(r.message).not.toMatch(/127\.0\.0\.1|ECONN|fetch/i);
  });

  test("NOT_DEPLOYED before the deploy: every deployment-using tool, while version answers", async () => {
    const c = client(devConfig(w.ch.rpc, null));
    expect((await c.call("sbr_version")).deployed).toBe(false);
    expect((await c.call("sbr_chain")).contracts).toBeNull();
    for (const [name, args] of [["sbr_vault", { vault }], ["sbr_receipts", { bookId: w.bookId }], ["sbr_prepare_open_vault", { owner, policy: policy() }],
      ["sbr_prepare_set_policy", { vault, policy: policy() }], ["sbr_prepare_revoke_agent", { vault }], ["sbr_prepare_withdraw", { vault, token: w.token, amount: "all" }]] as const)
      expect((await c.call(name, args)).error).toBe("NOT_DEPLOYED");
  });

  test("DEPLOYMENT_MISMATCH when the chain disagrees with the pin; nothing is prepared", async () => {
    for (const wrong of [{ AgentRegistry: w.dep.ReceiptBoard }, { AgentVaultImplementation: w.dep.AgentRegistry }, { AgentVaultFactory: w.token }] as Record<string, Address>[]) {
      const c = client(devConfig(w.ch.rpc, { ...w.dep, ...wrong }));
      const r = await c.call("sbr_prepare_withdraw", { vault, token: w.token, amount: "all" });
      expect(r.error).toBe("DEPLOYMENT_MISMATCH");
      expect(r.transaction).toBeUndefined();
      expect((await c.call("sbr_vault", { vault })).error).toBe("DEPLOYMENT_MISMATCH");
    }
  });

  test("WRONG_CHAIN when the RPC serves another chain than configured", async () => {
    const cfg = { ...devConfig(w.ch.rpc, w.dep), chainId: 99901 };
    expect((await client(cfg).call("sbr_vault", { vault })).error).toBe("WRONG_CHAIN");
  });
});
