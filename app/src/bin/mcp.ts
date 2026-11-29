// Subrosa MCP server, hosted public keyless mode. Refuses to start without MCP_PUBLIC=1 or with any key variable.
//   MCP_PUBLIC=1 bun src/bin/mcp.ts         (env template: app/env/mcp.env.example)
import { EXIT_CONFIG, processEnv } from "../config";
import { ConfigError, loadConfig } from "../mcp/config";
import { createHandler } from "../mcp/http";
import { makeTools } from "../mcp/tools";

const log = (s: string) => console.error(`[mcp] ${s}`);
let cfg;
try { cfg = loadConfig(processEnv()); } catch (e) {
  log(e instanceof ConfigError ? `refusing to start: ${e.message}` : "refusing to start: bad configuration");
  process.exit(EXIT_CONFIG);
}
const tools = makeTools({ cfg });
const handle = createHandler({ cfg, tools, log });
const server = Bun.serve({
  hostname: cfg.host, port: cfg.port, maxRequestBodySize: 1024 * 1024,
  fetch: (req, srv) => handle(req, srv.requestIP(req)?.address).catch(() => new Response('{"error":"internal"}', { status: 500, headers: { "content-type": "application/json" } })),
});
log(`public keyless mode: chain ${cfg.chainId}, ${tools.length} tools, ${cfg.deployment ? "contracts pinned" : "no contracts pinned (NOT_DEPLOYED)"}, listening on ${server.hostname}:${server.port}`);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { server.stop(); process.exit(0); });
