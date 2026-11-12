import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import axe from "axe-core";
import { cleanup, screen } from "@testing-library/react";
import { ROUTES, mocks, renderAt } from "./util";

describe("R8 accessibility", () => {
  for (const route of ROUTES) {
    it(`axe: ${route}`, async () => {
      const { container } = renderAt(route, mocks.connected);
      const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
      expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`)).toEqual([]);
      for (const b of screen.queryAllByRole("button")) expect((b.textContent ?? "").trim().length + (b.getAttribute("aria-label") ?? "").length).toBeGreaterThan(0);
      cleanup();
    });
  }
  it("colour tokens reach 4.5:1", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
    const v: Record<string, string> = {};
    for (const m of css.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)) v[m[1]] = m[2];
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const pairs: [string, string][] = [["fg", "bg"], ["fg", "card"], ["muted", "bg"], ["muted", "card"], ["accent", "bg"], ["accent", "card"],
      ["on-accent", "accent"], ["err", "bg"], ["err", "card"], ["warn-fg", "warn-bg"], ["closed-fg", "closed-bg"], ["on-exit", "exit-bg"]];
    for (const [a, b] of pairs) expect(ratio(v[a], v[b]), `${a} on ${b}`).toBeGreaterThanOrEqual(4.5);
  });
});
