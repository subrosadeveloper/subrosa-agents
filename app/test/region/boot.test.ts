import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { LIST_VERSION } from "../../../sdk/src/geofence";
test("R7 bun run region boots from the env file and answers closed with no header", async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const app = new URL("../..", import.meta.url).pathname;
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
  for (const l of readFileSync(app + "env/region.env.example", "utf8").split("\n")) {
    const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) env[m[1]] = m[2];
  }
  env.REGION_PORT = String(port);
  const p = Bun.spawn(["bun", "--env-file=" + app + "env/region.env.example", "run", "region"], { cwd: app, env, stdout: "pipe", stderr: "pipe" });
  try {
    let body = "";
    for (let i = 0; i < 50 && !body; i++) {
      try { body = await (await fetch(`http://127.0.0.1:${port}/v1/region`)).text(); } catch { await Bun.sleep(100); }
    }
    expect(JSON.parse(body).allowed).toBe(false);
    expect(JSON.parse(body).listVersion).toBe(LIST_VERSION);
  } finally { p.kill(); }
});
