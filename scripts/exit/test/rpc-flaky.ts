// Local JSON-RPC proxy for the exit tests only: forwards everything to UPSTREAM, except that every eth_getCode and
// eth_call aimed at one of FAIL_TO (comma-separated addresses) answers a JSON-RPC error, as a public RPC under load
// does (rate limit, timeout, upstream error). Used to prove an unreadable token is never reported as "not a token".
//   UPSTREAM=http://127.0.0.1:8545 FAIL_TO=0xabc...,0xdef... bun rpc-flaky.ts <port>
const port = Number(process.argv[2]);
const upstream = process.env.UPSTREAM!;
const failTo = new Set((process.env.FAIL_TO ?? "").toLowerCase().split(",").filter(Boolean));
// FAIL_SEL: comma-separated 4-byte selectors; every eth_call whose data starts with one answers an error
const failSel = new Set((process.env.FAIL_SEL ?? "").toLowerCase().split(",").filter(Boolean));
const selOf = (r: Req): string => r.method === "eth_call" ? String((r.params?.[0] as { data?: string; input?: string } | undefined)?.data ?? (r.params?.[0] as { input?: string } | undefined)?.input ?? "").slice(0, 10).toLowerCase() : "";
let failed = 0;

type Req = { id?: unknown; method?: string; params?: unknown[] };
const target = (r: Req): string => {
  const p = r.params ?? [];
  if (r.method === "eth_getCode") return String(p[0] ?? "").toLowerCase();
  if (r.method === "eth_call") return String((p[0] as { to?: string } | undefined)?.to ?? "").toLowerCase();
  return "";
};

async function one(r: Req): Promise<unknown> {
  if (failTo.has(target(r)) || failSel.has(selOf(r))) { failed++; return { jsonrpc: "2.0", id: r.id, error: { code: -32603, message: "internal error: upstream timed out" } }; }
  const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(r) });
  return res.json();
}

Bun.serve({ port, hostname: "127.0.0.1", async fetch(req) {
  if (new URL(req.url).pathname === "/failed") return Response.json({ failed });
  const body = (await req.json()) as Req | Req[];
  const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
  return Response.json(out);
} });
