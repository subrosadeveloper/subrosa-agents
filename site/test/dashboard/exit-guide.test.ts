// Overview: "The exit is never gated." The app's Exit page links the no-website guide; it must be a static site page
// (served when the app is down), and every contract call it names must exist in the deployed contracts' source.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exitGuide, exitGuideLead, exitGuideQuotes } from "../../src/data/exit-guide";

const ROOT = path.resolve(__dirname, "../../..");
const sol = ["AgentVault.sol", "AgentVaultFactory.sol"].map((f) => readFileSync(path.join(ROOT, "contracts/src", f), "utf8")).join("\n");
const code = exitGuide.flatMap((s) => s.code ?? []);
const text = [exitGuideLead, ...exitGuide.flatMap((s) => [s.title, ...s.paragraphs, ...(s.code ?? [])]), ...exitGuideQuotes.map((q) => q.text)].join("\n");

describe("exit without the website", () => {
  it("the app's guide link is this static site page, outside the app rewrite and its noindex header", () => {
    const url = /EXIT_GUIDE_URL = "([^"]+)"/.exec(readFileSync(path.join(ROOT, "web/src/pages/Exit.tsx"), "utf8"))?.[1];
    expect(url).toBe("/exit-without-website/");
    expect(existsSync(path.join(ROOT, "site/src/app/exit-without-website/page.tsx"))).toBe(true);
    const vercel = JSON.parse(readFileSync(path.join(ROOT, "site/vercel.json"), "utf8")) as { rewrites: { source: string }[]; headers: { source: string }[] };
    for (const r of [...vercel.rewrites, ...vercel.headers]) expect(new RegExp(`^${r.source}$`).test(url!)).toBe(false);
  });
  it("every Solidity signature it shows matches the contracts' source", () => {
    const sigs = code.filter((c) => /^\w+\(.*\)( returns \(address\))?$/.test(c) && !/^[A-Z]/.test(c));
    expect(sigs.length).toBeGreaterThanOrEqual(6);
    for (const s of sigs) {
      const name = s.slice(0, s.indexOf("("));
      const params = s.slice(s.indexOf("(") + 1, s.indexOf(")")).split(",").map((p) => p.trim().split(" ")[0]).filter(Boolean);
      const m = new RegExp(`function ${name}\\s*\\(([^)]*)\\)`).exec(sol);
      expect(m, name).not.toBeNull();
      const types = m![1].split(",").map((p) => p.trim().split(/\s+/)[0]).filter(Boolean).map((t) => t.replace("calldata", ""));
      expect(types, name).toEqual(params);
    }
    for (const t of code.filter((c) => /^(Revoke|Withdraw)\(/.test(c))) expect(sol).toContain(`"${t}"`);
    expect(sol).toContain('EIP712("Agent Vaults", "1")');
  });
  it("names the Hyperliquid steps the exit signs, and uses no banned wording", () => {
    for (const a of ["usdClassTransfer", "sendAsset", "withdraw3", "approveAgent", "extraAgents"]) expect(text).toContain(a);
    expect(text).not.toMatch(/anonymous|invisible|unhackable|guarantee|risk[- ]free|\bfirst\b|—/i);
  });
});
