// DEV-TIPS "Do NOT": no Hyperliquid builder code, no referral tag, no client cloid prefix in the dashboard code or
// its wiring, and the brand config says builderCode false.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { brand } from "../../src/sdk";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(p) ? [p] : []; });
}

describe("no builder code, referral tag or cloid prefix", () => {
  it("brand config has builderCode false", () => expect(brand.fees.builderCode).toBe(false));
  it("the wiring and dashboard sources set none", () => {
    for (const f of [...files("src/wiring"), ...files("src/app/dashboard")]) {
      const s = readFileSync(f, "utf8");
      expect(s, f).not.toMatch(/["']?builder["']?\s*:/);
      expect(s, f).not.toMatch(/referral|refCode|setReferrer/i);
      expect(s, f).not.toMatch(/cloid\s*:\s*["'`]/);
    }
  });
});
