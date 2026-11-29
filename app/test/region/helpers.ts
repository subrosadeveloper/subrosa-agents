import { regionApp, type RegionConfig } from "../../src/region/index";
export const cfg: RegionConfig = { mode: "header", trustedProxies: ["10.0.0.0/8", "127.0.0.1"] };
export async function ask(headers: Record<string, string>, peer = "10.1.2.3", c: RegionConfig = cfg) {
  const app = regionApp(c);
  return app.fetch(new Request("http://x/v1/region", { headers }), { requestIP: () => ({ address: peer }) });
}
