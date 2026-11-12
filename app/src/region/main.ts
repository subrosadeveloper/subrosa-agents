import { regionApp, type RegionConfig } from "./index";
import { loadDbip } from "./dbip";
import { parseCorsOrigins } from "../cors";

const mode = (process.env.REGION_MODE ?? "header") as "header" | "db";
const cfg: RegionConfig = {
  corsOrigins: parseCorsOrigins(process.env.REGION_CORS_ORIGINS), // todo 29 gap 6: throws on a bad list
  mode,
  trustedProxies: (process.env.REGION_TRUSTED_PROXIES ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  header: process.env.REGION_COUNTRY_HEADER || undefined,
  lookup: mode === "db" && process.env.REGION_DBIP_CSV ? loadDbip(process.env.REGION_DBIP_CSV) : undefined,
};
const app = regionApp(cfg);
const port = Number(process.env.REGION_PORT ?? 8789);
const server = Bun.serve({
  port,
  hostname: process.env.REGION_HOST ?? "127.0.0.1",
  fetch: (req, srv) => app.fetch(req, { requestIP: (r: Request) => srv.requestIP(r) }),
});
console.log(`region gate listening on :${server.port}`); // no requester data is ever logged
