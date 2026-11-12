import { expect, test, spyOn } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { ask } from "./helpers";
function snap(dirs: string[]): string {
  const out: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { if (f === "node_modules" || f === ".git") continue; const p = d + "/" + f; const s = statSync(p); if (s.isDirectory()) walk(p); else out.push(`${p}:${s.size}:${s.mtimeMs}`); } };
  dirs.forEach(walk); return out.sort().join("\n");
}
test("R3 no logs, no cookie, nothing written over 1000 requests", async () => {
  const root = new URL("../..", import.meta.url).pathname;
  const before = snap([root + "src", root + "env"]);
  const logs: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => spyOn(console, k).mockImplementation((...a: any[]) => { logs.push(a.join(" ")); }));
  const w = spyOn(process.stdout, "write").mockImplementation(((s: any) => { logs.push(String(s)); return true; }) as any);
  try {
    for (let i = 0; i < 1000; i++) {
      const r = await ask({ "CF-IPCountry": i % 2 ? "US" : "DE", "user-agent": "UA-SECRET-" + i }, "10.1.2." + (i % 250));
      expect(r.headers.get("set-cookie")).toBeNull();
      const t = await r.text();
      expect(t).not.toMatch(/US|DE|10\.1\.2|UA-SECRET/);
    }
  } finally { spies.forEach((s) => s.mockRestore()); w.mockRestore(); }
  expect(logs.join("")).toBe("");
  expect(snap([root + "src", root + "env"])).toBe(before);
});
