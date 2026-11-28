import { regionApp, type RegionConfig } from "./index";
import { loadDbip } from "./dbip";
import { parseCorsOrigins } from "../cors";
import { regionConfig } from "../config";

const env = regionConfig();

const mode = env.REGION_MODE;
const cfg: RegionConfig = {
  corsOrigins: parseCorsOrigins(env.REGION_CORS_ORIGINS), // todo 29 gap 6: throws on a bad list
  mode,
  trustedProxies: env.REGION_TRUSTED_PROXIES,
  header: env.REGION_COUNTRY_HEADER,
  lookup: mode === "db" && env.REGION_DBIP_CSV ? loadDbip(env.REGION_DBIP_CSV) : undefined,
};
const app = regionApp(cfg);
const port = env.REGION_PORT;
const server = Bun.serve({
  port,
  hostname: env.REGION_HOST,
  fetch: (req, srv) => app.fetch(req, { requestIP: (r: Request) => srv.requestIP(r) }),
});
console.log(`region gate listening on :${server.port}`); // no requester data is ever logged
