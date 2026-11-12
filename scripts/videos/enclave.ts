// Demo-only enclave: the app's real enclave API (app/src/enclave/main.ts, dev sealer, api job only, no runner) behind a
// network fence, so the demo videos can approve agent keys without any venue ever hearing about it.
//   bun scripts/videos/enclave.ts <port> <dataDir>
// The fence replaces fetch for this process: local addresses pass; the two venue approval endpoints (Hyperliquid
// /exchange, Arcus /v1/createApiKey) get a local {"status":"ok"} and are never sent; every other address is refused.
// Nothing here reads or writes a real key: the dev sealer keeps its data in <dataDir> (a fresh scratch folder per run).
const [portS, dataDir] = process.argv.slice(2);
if (!portS || !dataDir) { console.error("usage: enclave.ts <port> <dataDir>"); process.exit(1); }

const real = globalThis.fetch;
const local = (u: URL) => u.hostname === "127.0.0.1" || u.hostname === "localhost";
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (local(u)) return real(input, init);
  if (/hyperliquid/.test(u.hostname) && u.pathname === "/exchange") { console.log("fence: venue approval kept local (hyperliquid)"); return Response.json({ status: "ok", response: { type: "default" } }); }
  if (/arcus/.test(u.hostname) && u.pathname === "/v1/createApiKey") { console.log("fence: venue approval kept local (arcus)"); return Response.json({ success: true }); }
  console.log(`fence: refused ${u.hostname}`);
  throw new TypeError("network fenced by the demo harness");
}) as typeof fetch;

const { start } = await import("../../app/src/enclave/main");
await start({
  NET: "testnet", ENCLAVE_PORT: portS, ENCLAVE_HOST: "127.0.0.1", ENCLAVE_DATA_DIR: dataDir, ENCLAVE_SEALER: "dev",
  ENCLAVE_VENUES: "hl-tradexyz,arcus", ENCLAVE_JOBS: "api", ENCLAVE_HL_DEX: "xyz", ENCLAVE_CORS_ORIGINS: process.env.VIDEO_WEB_ORIGIN ?? "",
  REGION_MODE: "header", REGION_TRUSTED_PROXIES: "127.0.0.1,::1,::ffff:127.0.0.1", REGION_COUNTRY_HEADER: "CF-IPCountry",
});
