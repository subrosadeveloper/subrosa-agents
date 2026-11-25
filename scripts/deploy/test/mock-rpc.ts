// Test-only JSON-RPC proxy for the deploy script tests: forwards every request to an upstream anvil, except eth_call
// requests whose calldata starts with FAIL_SELECTOR, which get a rate-limit error (as the public RPC sends on 429).
//   bun mock-rpc.ts <port> <upstreamUrl> <failSelector>
const [port, upstream, failSel] = process.argv.slice(2);
const failing = (m: { method?: string; params?: { data?: string; input?: string }[] }) =>
  m.method === "eth_call" && String(m.params?.[0]?.data ?? m.params?.[0]?.input ?? "").toLowerCase().startsWith(failSel.toLowerCase());
Bun.serve({
  port: Number(port), hostname: "127.0.0.1",
  async fetch(req) {
    const body = await req.json();
    const one = async (m: any) => failing(m)
      ? { jsonrpc: "2.0", id: m.id, error: { code: 429, message: "Too Many Requests" } }
      : (await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(m) })).json();
    return Response.json(Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body));
  },
});
console.log(`mock-rpc on ${port}`);
