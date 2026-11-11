import { describe, it, expect } from "bun:test";
import { plan } from "../src/exec";
import { brand } from "../src/brands/active";
import { rng } from "../src/rng";

describe("slicer exactness fuzz", () => {
  it("10,000 random parents: children sum to the parent to the cent and each is at least minChildUsd", () => {
    const r = rng("exec-fuzz");
    const accounts = ["a", "b", "c"];
    for (let i = 0; i < 10_000; i++) {
      const parent = Math.round((10 + r() * 24_990) * 100) / 100;
      const cfg = { ...brand.exec, seed: `s${i}`, accounts };
      const kids = plan(parent, cfg, Math.floor(r() * 1e12));
      const sum = kids.reduce((a, k) => a + Math.round(k.usd * 100), 0);
      expect(sum).toBe(Math.round(parent * 100));
      for (const k of kids) expect(Math.round(k.usd * 100)).toBeGreaterThanOrEqual(Math.round(cfg.minChildUsd * 100));
    }
  });
});
